package app.antumi.ssh

class InMemorySecretBox : SecretBox {
    override fun seal(plain: ByteArray): ByteArray = byteArrayOf(9) + plain
    override fun open(sealed: ByteArray): ByteArray = sealed.copyOfRange(1, sealed.size)
}

class MemoryStore(var text: String? = null) : TextStore {
    override fun read(): String? = text
    override fun write(text: String) {
        this.text = text
    }
}

object TestKeys {
    val OPENSSH_ED25519 = """
        -----BEGIN OPENSSH PRIVATE KEY-----
        b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW
        QyNTUxOQAAACB8O/rn576gQPhmd8PevvdFj+tW+Pok4gx44c7R69RN2gAAAJBr9Ax2a/QM
        dgAAAAtzc2gtZWQyNTUxOQAAACB8O/rn576gQPhmd8PevvdFj+tW+Pok4gx44c7R69RN2g
        AAAED91yVn0wVXrkecMT7IUtaWPsuJNizyInHpIHGp/TMyNnw7+ufnvqBA+GZ3w96+90WP
        61b4+iTiDHjhztHr1E3aAAAAC2FudHVtaS10ZXN0AQI=
        -----END OPENSSH PRIVATE KEY-----
    """.trimIndent()

    val OPENSSH_ED25519_ENCRYPTED = """
        -----BEGIN OPENSSH PRIVATE KEY-----
        b3BlbnNzaC1rZXktdjEAAAAACmFlczI1Ni1jdHIAAAAGYmNyeXB0AAAAGAAAABCDvMVe1x
        6FrDKtpKXwUIdGAAAAGAAAAAEAAAAzAAAAC3NzaC1lZDI1NTE5AAAAIEWPELcOo0BDpqWe
        WIc+d7Y73RmBR4Ka7Cak+UeH5wDDAAAAoPhwToZh9N+6oBaHuEqxcrtpt2KjzBAoAKg4uI
        Zmib/ZfTxqY1bjmJ4slySeANTvJ3i8ZxZFLmm5fm6AJNln4eBGgX9FuMrdQYHJdIg8S49O
        RBu15QYDw+iT6NdNiDlxk/o6jqtdCtxPsakw5BNFp5Kkq64MKuWWUKrOnCt8iMofOPqV+8
        3zpfkP62GFCjbd4f04wnx31z43wDR0p2k8J+Q=
        -----END OPENSSH PRIVATE KEY-----
    """.trimIndent()

    const val PASSPHRASE = "secret"
}
