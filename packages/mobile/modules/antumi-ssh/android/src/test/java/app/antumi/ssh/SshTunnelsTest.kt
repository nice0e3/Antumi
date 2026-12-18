package app.antumi.ssh

import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.file.Files
import java.util.concurrent.Executors
import org.apache.sshd.server.Environment
import org.apache.sshd.server.ExitCallback
import org.apache.sshd.server.SshServer
import org.apache.sshd.server.channel.ChannelSession
import org.apache.sshd.server.command.Command
import org.apache.sshd.server.command.CommandFactory
import org.apache.sshd.server.forward.AcceptAllForwardingFilter
import org.apache.sshd.server.auth.password.PasswordAuthenticator
import org.apache.sshd.server.keyprovider.SimpleGeneratorHostKeyProvider
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class SshTunnelsTest {
    private lateinit var echo: EchoServer
    private lateinit var hostKeys: SshHostKeys
    private lateinit var tunnels: SshTunnels
    private val servers = mutableListOf<SshServer>()

    @Before
    fun setUp() {
        echo = EchoServer()
        hostKeys = SshHostKeys(MemoryStore())
        tunnels = SshTunnels(
            SshKeyStore(InMemorySecretBox(), MemoryStore()),
            hostKeys,
            SshPasswords(InMemorySecretBox(), MemoryStore())
        ) { }
    }

    @After
    fun tearDown() {
        tunnels.closeAll()
        servers.forEach { runCatching { it.stop(true) } }
        echo.close()
    }

    @Test
    fun pinsTheHostKeyThenForwardsTheGatewayPort() {
        val server = startServer()
        val failure = failure { tunnels.open(config(server.port)) }
        assertEquals("host-key", failure.layer)
        assertEquals("ERR_HOST_KEY_UNKNOWN", failure.code)
        trust(failure)

        val opened = tunnels.open(config(server.port))
        val localPort = opened["localPort"] as Int
        Socket("127.0.0.1", localPort).use { socket ->
            socket.soTimeout = 5000
            socket.outputStream.write("hello".toByteArray())
            socket.outputStream.flush()
            assertEquals("hello", String(socket.inputStream.readNBytes(5)))
        }
        tunnels.close(opened["id"] as String)
    }

    @Test
    fun reportsAnAuthenticationFailure() {
        val server = startServer()
        trust(failure { tunnels.open(config(server.port)) })
        val failure = failure { tunnels.open(config(server.port, password = "wrong")) }
        assertEquals("auth", failure.layer)
        assertEquals("ERR_SSH_AUTH", failure.code)
    }

    @Test
    fun refusesAChangedHostKey() {
        val server = startServer()
        failure { hostKeys.verify("127.0.0.1", server.port, "ssh-ed25519", "SHA256:old") }
        hostKeys.trust("127.0.0.1", server.port, "SHA256:old")
        val failure = failure { tunnels.open(config(server.port)) }
        assertEquals("host-key", failure.layer)
        assertEquals("ERR_HOST_KEY_CHANGED", failure.code)
        assertEquals("SHA256:old", failure.hostKey?.get("oldFingerprint"))
    }

    @Test
    fun probesWhetherTheGatewayIsListening() {
        val server = startServer()
        trust(failure { tunnels.open(config(server.port)) })
        val opened = tunnels.open(config(server.port))
        assertTrue(tunnels.probeGateway(opened["localPort"] as Int))

        val closed = closedPort()
        val noGateway = tunnels.open(config(server.port, remotePort = closed))
        assertFalse(tunnels.probeGateway(noGateway["localPort"] as Int))
    }

    @Test
    fun runsThePhoneHelperOverTheTunnel() {
        val commands = mutableListOf<String>()
        val server = startServer(commands = commands)
        trust(failure { tunnels.open(config(server.port)) })
        val opened = tunnels.open(config(server.port))
        val id = opened["id"] as String

        val status = tunnels.runHelper(id, "status", null, 5000)
        assertEquals(0, status["code"])
        assertTrue((status["stdout"] as String).contains("\"event\":\"status\""))

        tunnels.runHelper(id, "pair", "view", 5000)
        assertTrue(commands.first().contains("antumi-phone"))
        assertTrue(commands.last().contains("pair --access view"))

        try {
            tunnels.runHelper(id, "shell", null, 5000)
            throw AssertionError("expected a failure")
        } catch (failure: SshFailure) {
            assertEquals("ERR_HELPER_COMMAND", failure.code)
        }
    }

    @Test
    fun reachesTheTargetThroughOneJumpHost() {
        val jump = startServer()
        val target = startServer()
        val jumpConfig = mapOf(
            "host" to "127.0.0.1",
            "port" to jump.port,
            "username" to "phone",
            "auth" to mapOf("kind" to "password", "password" to "secret")
        )

        val jumpFailure = failure { tunnels.open(config(target.port, jump = jumpConfig)) }
        assertEquals(jump.port, jumpFailure.hostKey?.get("port"))
        trust(jumpFailure)

        val targetFailure = failure { tunnels.open(config(target.port, jump = jumpConfig)) }
        assertEquals(target.port, targetFailure.hostKey?.get("port"))
        trust(targetFailure)

        val opened = tunnels.open(config(target.port, jump = jumpConfig))
        Socket("127.0.0.1", opened["localPort"] as Int).use { socket ->
            socket.soTimeout = 5000
            socket.outputStream.write("jump".toByteArray())
            socket.outputStream.flush()
            assertEquals("jump", String(socket.inputStream.readNBytes(4)))
        }
    }

    @Test
    fun givesUpOnATargetThatNeverAnswersThroughTheJumpHost() {
        val quick = SshTunnels(
            SshKeyStore(InMemorySecretBox(), MemoryStore()),
            hostKeys,
            SshPasswords(InMemorySecretBox(), MemoryStore()),
            connectTimeoutMs = 1_000
        ) { }
        val jump = startServer()
        val jumpConfig = mapOf(
            "host" to "127.0.0.1",
            "port" to jump.port,
            "username" to "phone",
            "auth" to mapOf("kind" to "password", "password" to "secret")
        )
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { silent ->
            // Accepts the connection and never sends an SSH banner.
            trust(failure { quick.open(config(silent.localPort, jump = jumpConfig)) })
            val started = System.nanoTime()
            val failure = failure { quick.open(config(silent.localPort, jump = jumpConfig)) }
            assertEquals("connect", failure.layer)
            assertEquals("ERR_SSH_TIMEOUT", failure.code)
            assertTrue((System.nanoTime() - started) / 1_000_000 < 10_000)
        }
    }

    private fun config(port: Int, remotePort: Int = echo.port, jump: Map<String, Any?>? = null, password: String = "secret") = mapOf(
        "endpoint" to mapOf(
            "host" to "127.0.0.1",
            "port" to port,
            "username" to "phone",
            "auth" to mapOf("kind" to "password", "password" to password)
        ),
        "jump" to jump,
        "remoteHost" to "127.0.0.1",
        "remotePort" to remotePort
    )

    private fun trust(failure: SshFailure) {
        val hostKey = failure.hostKey ?: throw AssertionError("no host key in ${failure.code}")
        hostKeys.trust(hostKey["host"] as String, hostKey["port"] as Int, hostKey["fingerprint"] as String)
    }

    private fun failure(block: () -> Unit): SshFailure = try {
        block()
        throw AssertionError("expected a failure")
    } catch (failure: SshFailure) {
        failure
    }

    private fun startServer(password: String = "secret", commands: MutableList<String>? = null): SshServer {
        val server = SshServer.setUpDefaultServer()
        server.host = "127.0.0.1"
        server.port = 0
        server.keyPairProvider = SimpleGeneratorHostKeyProvider(Files.createTempFile("antumi-hostkey-", ".key"))
        server.passwordAuthenticator = PasswordAuthenticator { user, pass, _ -> user == "phone" && pass == password }
        server.forwardingFilter = AcceptAllForwardingFilter.INSTANCE
        if (commands != null) server.commandFactory = helperCommands(commands)
        server.start()
        servers += server
        return server
    }

    private fun helperCommands(commands: MutableList<String>) = CommandFactory { _, command ->
        commands += command
        object : Command {
            private var out: OutputStream? = null
            private var callback: ExitCallback? = null

            override fun setInputStream(input: InputStream?) {}
            override fun setOutputStream(output: OutputStream) { out = output }
            override fun setErrorStream(err: OutputStream) {}
            override fun setExitCallback(callback: ExitCallback) { this.callback = callback }

            override fun start(channel: ChannelSession, env: Environment?) {
                out?.write("{\"event\":\"status\",\"running\":true}\n".toByteArray())
                out?.flush()
                callback?.onExit(0)
            }

            override fun destroy(channel: ChannelSession?) {}
        }
    }

    private fun closedPort(): Int =
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { it.localPort }

    private class EchoServer : AutoCloseable {
        private val socket = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
        private val pool = Executors.newCachedThreadPool()
        val port: Int = socket.localPort

        init {
            pool.execute {
                while (!socket.isClosed) {
                    val client = try {
                        socket.accept()
                    } catch (_: Exception) {
                        break
                    }
                    pool.execute { client.use(::echo) }
                }
            }
        }

        private fun echo(client: Socket) {
            val buffer = ByteArray(1024)
            while (true) {
                val read = client.inputStream.read(buffer)
                if (read < 0) return
                client.outputStream.write(buffer, 0, read)
                client.outputStream.flush()
            }
        }

        override fun close() {
            runCatching { socket.close() }
            pool.shutdownNow()
        }
    }
}
