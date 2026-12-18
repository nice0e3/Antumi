package app.antumi.ssh

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SshHostKeysTest {
    @Test
    fun remembersAndForgetsATrustedHostKey() {
        val store = MemoryStore()
        val keys = SshHostKeys(store)
        assertEquals("ERR_HOST_KEY_UNKNOWN", failure { keys.verify("login01", 22, "ssh-ed25519", "SHA256:abc") }.code)
        assertEquals("SHA256:abc", keys.observed("login01", 22)?.fingerprint)
        assertNull(keys.trusted("login01", 22))
        keys.trust("login01", 22, "SHA256:abc")
        keys.verify("login01", 22, "ssh-ed25519", "SHA256:abc")
        assertEquals("SHA256:abc", SshHostKeys(store).trusted("login01", 22)?.fingerprint)
        keys.forget("login01", 22)
        assertNull(SshHostKeys(store).trusted("login01", 22))
    }

    @Test
    fun refusesAChangedKeyUntilTheNewFingerprintIsTrusted() {
        val keys = SshHostKeys(MemoryStore())
        failure { keys.verify("login01", 22, "ssh-ed25519", "SHA256:old") }
        keys.trust("login01", 22, "SHA256:old")
        try {
            keys.verify("login01", 22, "ssh-ed25519", "SHA256:new")
            throw AssertionError("expected a failure")
        } catch (failure: SshFailure) {
            assertEquals("ERR_HOST_KEY_CHANGED", failure.code)
            assertEquals("SHA256:new", failure.hostKey?.get("fingerprint"))
            assertEquals("SHA256:old", failure.hostKey?.get("oldFingerprint"))
        }
        keys.trust("login01", 22, "SHA256:new")
        keys.verify("login01", 22, "ssh-ed25519", "SHA256:new")
    }

    private fun failure(block: () -> Unit): SshFailure = try {
        block()
        throw AssertionError("expected a failure")
    } catch (failure: SshFailure) {
        failure
    }

    @Test
    fun doesNotTrustAFingerprintTheHostNeverPresented() {
        val keys = SshHostKeys(MemoryStore())
        failure { keys.verify("login01", 22, "ssh-ed25519", "SHA256:abc") }
        try {
            keys.trust("login01", 22, "SHA256:other")
            throw AssertionError("expected a failure")
        } catch (failure: SshFailure) {
            assertEquals("ERR_HOST_KEY_MISMATCH", failure.code)
            assertTrue(keys.trusted("login01", 22) == null)
        }
    }
}
