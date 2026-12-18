package app.antumi.ssh

import org.bouncycastle.util.encoders.Base64

// Passwords the user chose to keep, keyed by their login, sealed by the Keystore at rest.
class SshPasswords(private val box: SecretBox, private val store: TextStore) {
    private val records = mutableMapOf<String, String>()

    init {
        load()
    }

    @Synchronized
    fun save(host: String, port: Int, username: String, password: String) {
        records[key(host, port, username)] = Base64.toBase64String(box.seal(password.toByteArray(Charsets.UTF_8)))
        persist()
    }

    @Synchronized
    fun get(host: String, port: Int, username: String): String? =
        records[key(host, port, username)]?.let { String(box.open(Base64.decode(it)), Charsets.UTF_8) }

    @Synchronized
    fun forget(host: String, port: Int, username: String) {
        if (records.remove(key(host, port, username)) != null) persist()
    }

    private fun load() {
        store.read()?.lineSequence()?.filter { it.isNotBlank() }?.forEach { line ->
            val parts = line.split('\t')
            if (parts.size != 4) return@forEach
            val port = parts[1].toIntOrNull() ?: return@forEach
            records[key(parts[0], port, parts[2])] = parts[3]
        }
    }

    private fun persist() {
        store.write(records.entries.joinToString("\n") { (key, sealed) -> "$key\t$sealed" })
    }

    private fun key(host: String, port: Int, username: String) = "$host\t$port\t$username"
}
