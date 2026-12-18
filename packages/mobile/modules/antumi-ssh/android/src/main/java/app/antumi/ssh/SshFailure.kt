package app.antumi.ssh

// An error the JS side can show by layer, without ever carrying a secret.
class SshFailure(
    val layer: String,
    val code: String,
    override val message: String,
    val hostKey: Map<String, Any?>? = null
) : Exception(message)
