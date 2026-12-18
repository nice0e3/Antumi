package app.antumi.ssh

import com.jcraft.jsch.JSch
import com.jcraft.jsch.KeyPair
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SshKeyStoreTest {
    private val store = MemoryStore()
    private val keys = SshKeyStore(InMemorySecretBox(), store)

    @Test
    fun generatesAnEd25519KeyJschCanLoad() {
        val key = keys.generate()
        assertEquals("ssh-ed25519", key.algorithm)
        assertTrue(key.publicKey.startsWith("ssh-ed25519 "))
        assertTrue(key.fingerprint.startsWith("SHA256:"))
        assertTrue(!key.fingerprint.endsWith("="))

        val material = keys.material(key.id)
        assertNull(material.passphrase)
        val pair = KeyPair.load(JSch(), material.privateContent, material.publicKey.toByteArray())
        assertNotNull(pair.publicKeyBlob)
    }

    @Test
    fun importsAnUnencryptedOpenSshKey() {
        val key = keys.import(TestKeys.OPENSSH_ED25519, null)
        assertEquals("ssh-ed25519", key.algorithm)
        assertTrue(key.publicKey.startsWith("ssh-ed25519 "))
        val pair = KeyPair.load(JSch(), keys.material(key.id).privateContent, key.publicKey.toByteArray())
        assertNotNull(pair.publicKeyBlob)
    }

    @Test
    fun importsAnEncryptedOpenSshKeyWithItsPassphrase() {
        val key = keys.import(TestKeys.OPENSSH_ED25519_ENCRYPTED, TestKeys.PASSPHRASE)
        assertEquals("ssh-ed25519", key.algorithm)
        val material = keys.material(key.id)
        assertEquals(TestKeys.PASSPHRASE, String(material.passphrase!!))
        val pair = KeyPair.load(JSch(), material.privateContent, material.publicKey.toByteArray())
        assertTrue(pair.isEncrypted())
        assertTrue(pair.decrypt(material.passphrase))
    }

    @Test
    fun rejectsAWrongPassphrase() {
        try {
            keys.import(TestKeys.OPENSSH_ED25519_ENCRYPTED, "wrong")
            throw AssertionError("expected a failure")
        } catch (failure: SshFailure) {
            assertEquals("ERR_KEY_PASSPHRASE", failure.code)
        }
    }

    @Test
    fun reloadsAndDeletesKeys() {
        val key = keys.generate()
        val reloaded = SshKeyStore(InMemorySecretBox(), store)
        assertEquals(key.fingerprint, reloaded.list().single().fingerprint)
        reloaded.delete(key.id)
        assertTrue(reloaded.list().isEmpty())
        assertTrue(SshKeyStore(InMemorySecretBox(), store).list().isEmpty())
    }

    @Test
    fun aReloadedKeyIsStillThePrivateKeyJschCanUse() {
        val key = keys.generate()
        val material = SshKeyStore(InMemorySecretBox(), store).material(key.id)
        val pair = KeyPair.load(JSch(), material.privateContent, material.publicKey.toByteArray())
        assertNotNull(pair.publicKeyBlob)
    }

    @Test
    fun aReloadedEncryptedKeyKeepsItsPassphrase() {
        val key = keys.import(TestKeys.OPENSSH_ED25519_ENCRYPTED, TestKeys.PASSPHRASE)
        val material = SshKeyStore(InMemorySecretBox(), store).material(key.id)
        assertEquals(TestKeys.PASSPHRASE, String(material.passphrase!!))
        val pair = KeyPair.load(JSch(), material.privateContent, material.publicKey.toByteArray())
        assertTrue(pair.decrypt(material.passphrase))
    }

    @Test
    fun anUnreadableRecordIsSkippedInsteadOfFailingEveryKey() {
        keys.generate()
        val reloaded = SshKeyStore(object : SecretBox {
            override fun seal(plain: ByteArray): ByteArray = plain
            override fun open(sealed: ByteArray): ByteArray = throw IllegalStateException("keystore key is gone")
        }, store)
        assertTrue(reloaded.list().isEmpty())
        // A later write keeps only what this install can read.
        reloaded.import(TestKeys.OPENSSH_ED25519, null)
        assertEquals(1, SshKeyStore(InMemorySecretBox(), store).list().size)
    }
}
