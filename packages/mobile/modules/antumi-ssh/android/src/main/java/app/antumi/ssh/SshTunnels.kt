package app.antumi.ssh

import com.jcraft.jsch.ChannelDirectTCPIP
import com.jcraft.jsch.ChannelExec
import com.jcraft.jsch.HostKey
import com.jcraft.jsch.HostKeyRepository
import com.jcraft.jsch.JSch
import com.jcraft.jsch.JSchException
import com.jcraft.jsch.Session
import com.jcraft.jsch.SocketFactory
import com.jcraft.jsch.UserInfo
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketAddress
import java.net.SocketTimeoutException
import java.util.UUID
import java.util.Timer
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.timerTask

// One SSH session (or a jump plus a target session) with a loopback port forward to the gateway.
// Authentication, host-key trust and forwarding errors keep their layer so the UI can say what to fix.
class SshTunnels(
    private val keys: SshKeyStore,
    private val hostKeys: SshHostKeys,
    private val passwords: SshPasswords,
    private val connectTimeoutMs: Int = CONNECT_TIMEOUT_MS,
    private val events: (Map<String, Any?>) -> Unit
) {
    private data class Endpoint(val host: String, val port: Int, val username: String, val auth: Map<*, *>)
    private data class Opened(val session: Session, val jump: Session?, val localPort: Int, val lock: Any = Any())

    private val opened = ConcurrentHashMap<String, Opened>()

    fun open(config: Map<String, Any?>): Map<String, Any?> {
        val target = endpoint(config["endpoint"])
        val jump = config["jump"]?.let { endpoint(it) }
        val remoteHost = config["remoteHost"] as? String ?: "127.0.0.1"
        val remotePort = (config["remotePort"] as? Number)?.toInt()
            ?: throw SshFailure("internal", "ERR_SSH_CONFIG", "The gateway port is missing")
        var jumpSession: Session? = null
        var jumpChannel: JumpChannel? = null
        try {
            val session = if (jump != null) {
                val jumpConnection = connectSession(JSch(), jump, jump.host, jump.port)
                jumpSession = jumpConnection
                val channel = directChannel(jumpConnection, target)
                jumpChannel = channel
                // The second session runs over the jump host's direct-tcpip channel, so no port is
                // opened on the phone that another app could borrow.
                connectThroughJump(target, channel)
            } else {
                connectSession(JSch(), target, target.host, target.port)
            }
            val localPort = try {
                session.setPortForwardingL("127.0.0.1", 0, remoteHost, remotePort)
            } catch (error: JSchException) {
                session.disconnect()
                throw SshFailure("forwarding", "ERR_SSH_FORWARDING", "The server did not allow port forwarding")
            }
            val id = UUID.randomUUID().toString()
            opened[id] = Opened(session, jumpSession, localPort)
            events(mapOf("id" to id, "state" to "open"))
            return mapOf("id" to id, "localPort" to localPort)
        } catch (error: Exception) {
            jumpChannel?.let { runCatching { it.channel.disconnect() } }
            jumpSession?.disconnect()
            throw error
        }
    }

    // JSch bounds a handshake with the socket's read timeout, which a channel does not have: a target
    // that accepts but never answers would hold the attempt forever, so the channel is closed instead.
    private fun connectThroughJump(target: Endpoint, channel: JumpChannel): Session {
        val timedOut = AtomicBoolean(false)
        val watchdog = Timer("antumi-ssh-jump", true)
        watchdog.schedule(timerTask {
            timedOut.set(true)
            runCatching { channel.channel.disconnect() }
        }, connectTimeoutMs.toLong())
        try {
            return connectSession(JSch(), target, target.host, target.port, channelSocketFactory(channel))
        } catch (error: SshFailure) {
            if (timedOut.get()) throw SshFailure("connect", "ERR_SSH_TIMEOUT", "${target.host}:${target.port} did not answer through the jump host")
            throw error
        } finally {
            watchdog.cancel()
        }
    }

    // A direct-tcpip channel on the jump host: the second session's socket is this channel, not a
    // loopback port on the phone.
    private data class JumpChannel(val channel: ChannelDirectTCPIP, val input: InputStream, val output: OutputStream)

    private fun directChannel(jump: Session, target: Endpoint): JumpChannel = try {
        val channel = jump.openChannel("direct-tcpip") as ChannelDirectTCPIP
        channel.setHost(target.host)
        channel.setPort(target.port)
        channel.setOrgIPAddress("127.0.0.1")
        channel.setOrgPort(0)
        // The channel's pipes must exist before it opens: the target's SSH banner can arrive before
        // the first read, and a pipe made afterwards would miss it.
        val input = channel.inputStream
        val output = channel.outputStream
        channel.connect(connectTimeoutMs)
        JumpChannel(channel, input, output)
    } catch (error: Exception) {
        throw SshFailure("forwarding", "ERR_SSH_FORWARDING", "The jump host did not allow port forwarding")
    }

    private fun channelSocketFactory(jump: JumpChannel) = object : SocketFactory {
        override fun createSocket(host: String, port: Int): Socket = ChannelSocket(jump)
        override fun getInputStream(socket: Socket): InputStream = socket.getInputStream()
        override fun getOutputStream(socket: Socket): OutputStream = socket.getOutputStream()
    }

    private class ChannelSocket(private val jump: JumpChannel) : Socket() {
        override fun getInputStream(): InputStream = jump.input
        override fun getOutputStream(): OutputStream = jump.output
        override fun close() { runCatching { jump.channel.disconnect() } }
        override fun isConnected(): Boolean = jump.channel.isConnected
        override fun isClosed(): Boolean = !jump.channel.isConnected
        override fun setTcpNoDelay(on: Boolean) {}
        // Bounded by connectThroughJump instead.
        override fun setSoTimeout(timeout: Int) {}
        override fun connect(endpoint: SocketAddress?) {}
        override fun connect(endpoint: SocketAddress?, timeout: Int) {}
        override fun shutdownInput() {}
        override fun shutdownOutput() {}
    }

    fun close(id: String) {
        val tunnel = opened.remove(id) ?: return
        runCatching { tunnel.session.disconnect() }
        runCatching { tunnel.jump?.disconnect() }
        events(mapOf("id" to id, "state" to "closed"))
    }

    fun closeAll() {
        opened.keys.toList().forEach(::close)
    }

    fun runHelper(id: String, command: String, access: String?, timeoutMs: Int): Map<String, Any?> {
        val tunnel = opened[id] ?: throw SshFailure("internal", "ERR_TUNNEL_GONE", "The SSH tunnel is closed")
        val commandLine = when (command) {
            "status" -> "$HELPER status"
            "start" -> "$HELPER start"
            "pair" -> when (access) {
                "operate", "view" -> "$HELPER pair --access $access"
                else -> throw SshFailure("internal", "ERR_HELPER_COMMAND", "The phone permission is missing")
            }
            else -> throw SshFailure("internal", "ERR_HELPER_COMMAND", "Unknown phone helper command")
        }
        return synchronized(tunnel.lock) { exec(tunnel.session, commandLine, timeoutMs) }
    }

    private fun exec(session: Session, command: String, timeoutMs: Int): Map<String, Any?> {
        val channel = session.openChannel("exec") as ChannelExec
        val out = ByteArrayOutputStream()
        val err = ByteArrayOutputStream()
        try {
            channel.setCommand(command)
            channel.setInputStream(null)
            channel.setOutputStream(out)
            channel.setErrStream(err)
            channel.connect(timeoutMs)
            val until = System.currentTimeMillis() + timeoutMs
            while (!channel.isClosed && System.currentTimeMillis() < until) Thread.sleep(50)
            if (!channel.isClosed) throw SshFailure("internal", "ERR_HELPER_TIMEOUT", "The phone helper did not finish in time")
            return mapOf(
                "stdout" to out.toString("UTF-8"),
                "stderr" to err.toString("UTF-8"),
                "code" to channel.exitStatus
            )
        } catch (error: JSchException) {
            throw SshFailure("internal", "ERR_HELPER", error.message ?: "The phone helper could not run")
        } finally {
            channel.disconnect()
        }
    }

    // Local forwarding accepts before the remote channel opens, so connect alone proves nothing.
    // A gateway waits for the WebSocket request and times out; a closed remote port closes the socket.
    fun probeGateway(localPort: Int): Boolean = try {
        Socket().use { socket ->
            socket.connect(InetSocketAddress("127.0.0.1", localPort), PROBE_TIMEOUT_MS)
            socket.soTimeout = PROBE_TIMEOUT_MS
            socket.inputStream.read() >= 0
        }
    } catch (_: SocketTimeoutException) {
        true
    } catch (_: Exception) {
        false
    }

    private fun connectSession(jsch: JSch, endpoint: Endpoint, host: String, port: Int, socketFactory: SocketFactory? = null): Session {
        val session = jsch.getSession(endpoint.username, host, port)
        if (socketFactory != null) session.setSocketFactory(socketFactory)
        val repository = Repository(endpoint.host, endpoint.port, hostKeys)
        session.setConfig("StrictHostKeyChecking", "yes")
        session.setConfig("server_host_key", HOST_KEY_ALGORITHMS)
        session.setConfig("PubkeyAcceptedAlgorithms", HOST_KEY_ALGORITHMS)
        session.setServerAliveInterval(ALIVE_MS)
        session.setServerAliveCountMax(3)
        session.setHostKeyRepository(repository)

        when (val kind = endpoint.auth["kind"]) {
            "key" -> {
                val keyId = endpoint.auth["keyId"] as? String
                    ?: throw SshFailure("internal", "ERR_SSH_CONFIG", "The key to use is missing")
                val material = keys.material(keyId)
                jsch.addIdentity("antumi-ssh", material.privateContent, material.publicKey.toByteArray(), material.passphrase)
                session.setConfig("PreferredAuthentications", "publickey")
            }
            "password" -> {
                val password = (endpoint.auth["password"] as? String)
                    ?: passwords.get(endpoint.host, endpoint.port, endpoint.username)
                    ?: throw SshFailure("auth", "ERR_PASSWORD_MISSING", "Enter the SSH password for ${endpoint.username}@${endpoint.host}")
                session.setPassword(password)
                session.setUserInfo(passwordUserInfo(password))
                session.setConfig("PreferredAuthentications", "password,keyboard-interactive")
            }
            else -> throw SshFailure("internal", "ERR_SSH_CONFIG", "Unknown SSH authentication kind: $kind")
        }

        try {
            session.connect(connectTimeoutMs)
        } catch (error: JSchException) {
            session.disconnect()
            throw repository.lastFailure ?: classify(error, endpoint)
        }
        return session
    }

    private fun classify(error: JSchException, endpoint: Endpoint): SshFailure {
        val message = error.message ?: "SSH connection failed"
        val lower = message.lowercase()
        return when {
            lower.contains("auth") || lower.contains("userauth") ->
                SshFailure("auth", "ERR_SSH_AUTH", "Authentication failed for ${endpoint.username}@${endpoint.host}:${endpoint.port}")
            lower.contains("hostkey") || lower.contains("host key") ->
                SshFailure("host-key", "ERR_SSH_HOST_KEY", message)
            lower.contains("forward") ->
                SshFailure("forwarding", "ERR_SSH_FORWARDING", "The server did not allow port forwarding")
            else -> SshFailure("connect", "ERR_SSH_CONNECT", message)
        }
    }

    private fun endpoint(raw: Any?): Endpoint {
        val map = raw as? Map<*, *> ?: throw SshFailure("internal", "ERR_SSH_CONFIG", "The SSH endpoint is missing")
        val host = (map["host"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
            ?: throw SshFailure("internal", "ERR_SSH_CONFIG", "The SSH host is missing")
        val username = (map["username"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
            ?: throw SshFailure("internal", "ERR_SSH_CONFIG", "The SSH username is missing")
        val auth = map["auth"] as? Map<*, *> ?: throw SshFailure("internal", "ERR_SSH_CONFIG", "The SSH authentication is missing")
        return Endpoint(host, (map["port"] as? Number)?.toInt() ?: 22, username, auth)
    }

    private fun passwordUserInfo(password: String) = object : UserInfo {
        override fun getPassphrase(): String? = null
        override fun getPassword(): String = password
        override fun promptPassword(message: String?): Boolean = true
        override fun promptPassphrase(message: String?): Boolean = false
        override fun promptYesNo(message: String?): Boolean = false
        override fun showMessage(message: String?) {}
    }

    private class Repository(
        private val host: String,
        private val port: Int,
        private val hostKeys: SshHostKeys
    ) : HostKeyRepository {
        @Volatile
        var lastFailure: SshFailure? = null

        override fun check(host: String, key: ByteArray): Int {
            val algorithm = SshFingerprint.algorithm(key)
            val fingerprint = SshFingerprint.of(key)
            return try {
                hostKeys.verify(this.host, this.port, algorithm, fingerprint)
                HostKeyRepository.OK
            } catch (failure: SshFailure) {
                lastFailure = failure
                if (failure.code == "ERR_HOST_KEY_UNKNOWN") HostKeyRepository.NOT_INCLUDED else HostKeyRepository.CHANGED
            }
        }

        override fun add(hostkey: HostKey?, ui: UserInfo?) {}

        override fun remove(host: String?, type: String?) {}

        override fun remove(host: String?, type: String?, key: ByteArray?) {}

        override fun getKnownHostsRepositoryID(): String = "antumi"

        override fun getHostKey(): Array<HostKey> = emptyArray()

        override fun getHostKey(host: String?, type: String?): Array<HostKey> = emptyArray()
    }

    private companion object {
        const val CONNECT_TIMEOUT_MS = 15_000
        const val PROBE_TIMEOUT_MS = 2_000
        const val ALIVE_MS = 30_000
        const val HELPER = "\"\$HOME/.antumi/bin/antumi-phone\""
        // Old servers may only offer ssh-rsa; it is listed last, after the modern algorithms.
        const val HOST_KEY_ALGORITHMS =
            "ssh-ed25519,ecdsa-sha2-nistp256,ecdsa-sha2-nistp384,ecdsa-sha2-nistp521,rsa-sha2-512,rsa-sha2-256,ssh-rsa"
    }
}
