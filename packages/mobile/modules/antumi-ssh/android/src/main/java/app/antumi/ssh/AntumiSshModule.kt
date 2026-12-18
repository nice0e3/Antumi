package app.antumi.ssh

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

class AntumiSshModule : Module() {
    private val box by lazy { KeystoreSecretBox() }
    private val keys by lazy { SshKeyStore(box, file("ssh-keys")) }
    private val hostKeys by lazy { SshHostKeys(file("known_hosts")) }
    private val passwords by lazy { SshPasswords(box, file("ssh-passwords")) }
    private val tunnelsLazy = lazy {
        SshTunnels(keys, hostKeys, passwords) { event -> sendEvent("tunnelState", event) }
    }
    private val tunnels by tunnelsLazy

    private fun file(name: String): TextStore {
        val context = requireNotNull(appContext.reactContext)
        // noBackupFilesDir is excluded from the system backup, so no key leaves this install.
        return FileTextStore(File(context.noBackupFilesDir, name))
    }

    private fun info(key: SshKeyInfo) = mapOf(
        "id" to key.id,
        "algorithm" to key.algorithm,
        "fingerprint" to key.fingerprint,
        "publicKey" to key.publicKey
    )

    private fun info(key: SshHostKeyInfo) = mapOf(
        "host" to key.host,
        "port" to key.port,
        "algorithm" to key.algorithm,
        "fingerprint" to key.fingerprint
    )

    private fun <T> result(block: () -> T): Map<String, Any?> = try {
        mapOf("ok" to true, "value" to block())
    } catch (failure: SshFailure) {
        mapOf(
            "ok" to false,
            "error" to mapOf(
                "layer" to failure.layer,
                "code" to failure.code,
                "message" to failure.message,
                "hostKey" to failure.hostKey
            )
        )
    } catch (error: Exception) {
        mapOf(
            "ok" to false,
            "error" to mapOf(
                "layer" to "internal",
                "code" to "ERR_SSH",
                "message" to (error.message ?: "SSH error")
            )
        )
    }

    override fun definition() = ModuleDefinition {
        Name("AntumiSsh")
        Events("tunnelState")

        AsyncFunction("generateKey") { kind: String ->
            result {
                if (kind != "ed25519") throw SshFailure("internal", "ERR_KEY_KIND", "Only Ed25519 keys can be generated")
                info(keys.generate())
            }
        }

        AsyncFunction("importKey") { content: String, passphrase: String? ->
            result { info(keys.import(content, passphrase)) }
        }

        AsyncFunction("listKeys") { result { keys.list().map { info(it) } } }

        AsyncFunction("deleteKey") { id: String ->
            result { keys.delete(id); null }
        }

        AsyncFunction("savePassword") { host: String, port: Int, username: String, password: String ->
            result { passwords.save(host, port, username, password); null }
        }

        AsyncFunction("forgetPassword") { host: String, port: Int, username: String ->
            result { passwords.forget(host, port, username); null }
        }

        AsyncFunction("trustHostKey") { host: String, port: Int, fingerprint: String ->
            result { info(hostKeys.trust(host, port, fingerprint)) }
        }

        AsyncFunction("forgetHostKey") { host: String, port: Int ->
            result { hostKeys.forget(host, port); null }
        }

        AsyncFunction("openTunnel") { config: Map<String, Any?> ->
            result { tunnels.open(config) }
        }

        AsyncFunction("closeTunnel") { id: String ->
            result { tunnels.close(id); null }
        }

        AsyncFunction("probeGateway") { localPort: Int ->
            result { tunnels.probeGateway(localPort) }
        }

        AsyncFunction("runHelper") { id: String, command: String, access: String?, timeoutMs: Int ->
            result { tunnels.runHelper(id, command, access, timeoutMs) }
        }

        OnDestroy {
            // A JS reload drops the session's tunnel ids; close what the module still owns.
            if (tunnelsLazy.isInitialized()) tunnels.closeAll()
        }
    }
}
