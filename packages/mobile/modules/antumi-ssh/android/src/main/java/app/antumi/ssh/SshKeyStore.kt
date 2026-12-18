package app.antumi.ssh

import com.jcraft.jsch.JSch
import com.jcraft.jsch.JSchException
import com.jcraft.jsch.KeyPair
import java.security.SecureRandom
import java.security.Security
import java.util.UUID
import org.bouncycastle.crypto.generators.Ed25519KeyPairGenerator
import org.bouncycastle.crypto.params.Ed25519KeyGenerationParameters
import org.bouncycastle.crypto.util.OpenSSHPrivateKeyUtil
import org.bouncycastle.crypto.util.OpenSSHPublicKeyUtil
import org.bouncycastle.jce.provider.BouncyCastleProvider
import org.bouncycastle.util.encoders.Base64

data class SshKeyInfo(val id: String, val algorithm: String, val fingerprint: String, val publicKey: String)
data class SshKeyMaterial(
    val algorithm: String,
    val fingerprint: String,
    val privateContent: ByteArray,
    val publicKey: String,
    val passphrase: ByteArray?
)

// Keys stay native: the JS side gets an id, the public key and the fingerprint, never the private
// part. The private bytes and an import passphrase are sealed by the Keystore before hitting disk.
class SshKeyStore(private val box: SecretBox, private val store: TextStore) {
    private data class Record(val info: SshKeyInfo, val privateContent: ByteArray, val passphrase: ByteArray?)

    private val records = linkedMapOf<String, Record>()

    init {
        load()
    }

    @Synchronized
    fun generate(): SshKeyInfo {
        // The lightweight API, not JCA's "BC": Android ships its own cut-down provider under that
        // name, which has no Ed25519, and the full one would never be picked.
        val generator = Ed25519KeyPairGenerator()
        generator.init(Ed25519KeyGenerationParameters(SecureRandom()))
        val pair = generator.generateKeyPair()
        val blob = OpenSSHPublicKeyUtil.encodePublicKey(pair.public)
        // JSch writes Ed25519 private keys in this format and reads it back, unlike PKCS#8.
        val privateBlob = OpenSSHPrivateKeyUtil.encodePrivateKey(pair.private)
        return add(pem("OPENSSH PRIVATE KEY", privateBlob), null, "ssh-ed25519", blob)
    }

    @Synchronized
    fun import(content: String, passphrase: String?): SshKeyInfo {
        val bytes = content.toByteArray()
        val pair = try {
            KeyPair.load(JSch(), bytes, null)
        } catch (error: JSchException) {
            throw SshFailure("auth", "ERR_KEY_FORMAT", "This file is not a private key Antumi can read")
        }
        var secret: ByteArray? = null
        if (pair.isEncrypted()) {
            val candidate = passphrase?.toByteArray()
            if (candidate == null || !pair.decrypt(candidate)) {
                throw SshFailure("auth", "ERR_KEY_PASSPHRASE", "The passphrase does not open this key")
            }
            secret = candidate
        }
        val blob = pair.publicKeyBlob ?: throw SshFailure("auth", "ERR_KEY_FORMAT", "The key has no public part")
        return add(bytes, secret, pair.keyTypeString ?: "ssh-ed25519", blob)
    }

    @Synchronized
    fun list(): List<SshKeyInfo> = records.values.map { it.info }

    @Synchronized
    fun material(id: String): SshKeyMaterial {
        val record = records[id] ?: throw SshFailure("auth", "ERR_KEY_MISSING", "That SSH key is no longer saved")
        return SshKeyMaterial(record.info.algorithm, record.info.fingerprint, record.privateContent, record.info.publicKey, record.passphrase)
    }

    @Synchronized
    fun delete(id: String) {
        if (records.remove(id) != null) persist()
    }

    private fun add(privateContent: ByteArray, passphrase: ByteArray?, algorithm: String, blob: ByteArray): SshKeyInfo {
        val info = SshKeyInfo(
            id = UUID.randomUUID().toString(),
            algorithm = algorithm,
            fingerprint = SshFingerprint.of(blob),
            publicKey = "$algorithm ${Base64.toBase64String(blob)}"
        )
        records[info.id] = Record(info, privateContent, passphrase)
        persist()
        return info
    }

    private fun load() {
        store.read()?.lineSequence()?.filter { it.isNotBlank() }?.forEach { line ->
            val parts = line.split('\t')
            if (parts.size < 6) return@forEach
            // The file holds what persist() sealed; a Keystore key that is gone (the app was
            // reinstalled, or the screen lock changed) leaves the record unreadable, so skip it
            // rather than letting every later SSH call fail on the ciphertext.
            val privateContent = try {
                box.open(Base64.decode(parts[3]))
            } catch (_: Exception) {
                return@forEach
            }
            val passphrase = try {
                if (parts[4] == "-") null else box.open(Base64.decode(parts[4]))
            } catch (_: Exception) {
                return@forEach
            }
            val info = SshKeyInfo(parts[0], parts[1], parts[2], parts[5])
            records[info.id] = Record(info, privateContent, passphrase)
        }
    }

    private fun persist() {
        store.write(records.values.joinToString("\n") { record ->
            listOf(
                record.info.id,
                record.info.algorithm,
                record.info.fingerprint,
                Base64.toBase64String(box.seal(record.privateContent)),
                record.passphrase?.let { Base64.toBase64String(box.seal(it)) } ?: "-",
                record.info.publicKey
            ).joinToString("\t")
        })
    }

    private companion object {
        init {
            if (Security.getProvider("BC") == null) Security.addProvider(BouncyCastleProvider())
        }

        fun pem(label: String, der: ByteArray): ByteArray {
            val body = Base64.toBase64String(der).chunked(64).joinToString("\n")
            return "-----BEGIN $label-----\n$body\n-----END $label-----\n".toByteArray()
        }
    }
}
