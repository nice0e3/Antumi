package app.antumi.ssh

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SshPasswordsTest {
    @Test
    fun savesReadsAndForgetsAPassword() {
        val store = MemoryStore()
        val passwords = SshPasswords(InMemorySecretBox(), store)
        passwords.save("login01", 22, "kdy", "hunter2")
        assertEquals("hunter2", passwords.get("login01", 22, "kdy"))
        assertEquals("hunter2", SshPasswords(InMemorySecretBox(), store).get("login01", 22, "kdy"))
        assertNull(passwords.get("login01", 22, "other"))
        passwords.forget("login01", 22, "kdy")
        assertNull(passwords.get("login01", 22, "kdy"))
    }
}
