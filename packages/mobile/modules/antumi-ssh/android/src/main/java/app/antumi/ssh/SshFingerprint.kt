package app.antumi.ssh

import java.security.MessageDigest
import org.bouncycastle.util.encoders.Base64

// The OpenSSH SHA256 fingerprint of a public-key blob, and the algorithm name its first string holds.
object SshFingerprint {
    fun of(blob: ByteArray): String =
        "SHA256:" + Base64.toBase64String(MessageDigest.getInstance("SHA-256").digest(blob)).trimEnd('=')

    fun algorithm(blob: ByteArray): String {
        if (blob.size < 4) return "unknown"
        val length = ((blob[0].toInt() and 0xff) shl 24) or
            ((blob[1].toInt() and 0xff) shl 16) or
            ((blob[2].toInt() and 0xff) shl 8) or
            (blob[3].toInt() and 0xff)
        if (length < 1 || length > blob.size - 4) return "unknown"
        return String(blob, 4, length, Charsets.US_ASCII)
    }
}
