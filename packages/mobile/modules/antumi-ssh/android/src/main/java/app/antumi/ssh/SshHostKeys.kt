package app.antumi.ssh

data class SshHostKeyInfo(val host: String, val port: Int, val algorithm: String, val fingerprint: String)

// Trust on first use, per host:port. A changed key is refused until the user confirms the new
// fingerprint; the old one stays known until then, so the error can show both.
class SshHostKeys(private val store: TextStore) {
    private val known = mutableMapOf<String, SshHostKeyInfo>()
    private val seen = mutableMapOf<String, SshHostKeyInfo>()

    init {
        load()
    }

    @Synchronized
    fun trusted(host: String, port: Int): SshHostKeyInfo? = known[key(host, port)]
    @Synchronized
    fun observed(host: String, port: Int): SshHostKeyInfo? = seen[key(host, port)]

    @Synchronized
    fun verify(host: String, port: Int, algorithm: String, fingerprint: String) {
        val presented = SshHostKeyInfo(host, port, algorithm, fingerprint)
        val knownKey = known[key(host, port)]
        if (knownKey == null) {
            observe(presented)
            throw SshFailure("host-key", "ERR_HOST_KEY_UNKNOWN", "The host key for $host:$port is not known yet", map(presented))
        }
        if (knownKey.fingerprint != fingerprint) {
            observe(presented)
            throw SshFailure(
                "host-key",
                "ERR_HOST_KEY_CHANGED",
                "The host key for $host:$port has changed",
                map(presented) + ("oldFingerprint" to knownKey.fingerprint)
            )
        }
    }

    @Synchronized
    fun trust(host: String, port: Int, fingerprint: String): SshHostKeyInfo {
        val presented = seen[key(host, port)] ?: known[key(host, port)]
            ?: throw SshFailure("internal", "ERR_HOST_KEY_MISSING", "There is no host key to trust for $host:$port")
        if (presented.fingerprint != fingerprint) {
            throw SshFailure("internal", "ERR_HOST_KEY_MISMATCH", "That fingerprint is not the one the host presented")
        }
        known[key(host, port)] = presented
        persist()
        return presented
    }

    @Synchronized
    fun forget(host: String, port: Int) {
        known.remove(key(host, port))
        seen.remove(key(host, port))
        persist()
    }

    private fun observe(info: SshHostKeyInfo) {
        seen[key(info.host, info.port)] = info
        persist()
    }

    private fun load() {
        store.read()?.lineSequence()?.filter { it.isNotBlank() }?.forEach { line ->
            val parts = line.split('\t')
            if (parts.size < 5) return@forEach
            val info = SshHostKeyInfo(parts[1], parts[2].toIntOrNull() ?: return@forEach, parts[3], parts[4])
            when (parts[0]) {
                "known" -> known[key(info.host, info.port)] = info
                "seen" -> seen[key(info.host, info.port)] = info
            }
        }
    }

    private fun persist() {
        val lines = known.values.map { line("known", it) } + seen.values.map { line("seen", it) }
        store.write(lines.joinToString("\n"))
    }

    private fun line(kind: String, info: SshHostKeyInfo) =
        listOf(kind, info.host, info.port.toString(), info.algorithm, info.fingerprint).joinToString("\t")

    private fun map(info: SshHostKeyInfo) = mapOf(
        "host" to info.host,
        "port" to info.port,
        "algorithm" to info.algorithm,
        "fingerprint" to info.fingerprint
    )

    private fun key(host: String, port: Int) = "$host:$port"
}
