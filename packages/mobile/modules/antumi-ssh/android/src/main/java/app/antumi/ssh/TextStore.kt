package app.antumi.ssh

import java.io.File

// The module's private files, behind an interface so the stores can be tested without Android.
interface TextStore {
    fun read(): String?
    fun write(text: String)
}

class FileTextStore(private val file: File) : TextStore {
    override fun read(): String? = if (file.exists()) file.readText() else null

    override fun write(text: String) {
        file.parentFile?.mkdirs()
        val temp = File(file.parentFile, file.name + ".tmp")
        temp.writeText(text)
        if (!temp.renameTo(file)) {
            file.writeText(text)
            temp.delete()
        }
    }
}
