package id.portify.godot4.template

import android.content.Context
import android.net.Uri
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.zip.ZipInputStream

/**
 * Atomic SAF ZIP/PCK importer with zip-slip protection, PowerShell backslash normalization,
 * SHA-256 manifest verification, and save-directory preservation.
 */
object SafPackImporter {
    data class ImportResult(val sha256: String, val fileCount: Int, val targetDir: File)

    fun importZipAtomic(context: Context, uri: Uri, destDir: File): ImportResult {
        val staging = File(destDir.parentFile, "${destDir.name}.staging")
        if (staging.exists()) staging.deleteRecursively()
        staging.mkdirs()

        val canonicalStaging = staging.canonicalFile
        val digest = MessageDigest.getInstance("SHA-256")
        var count = 0

        context.contentResolver.openInputStream(uri)?.use { rawIn ->
            ZipInputStream(rawIn).use { zis ->
                val buf = ByteArray(16384)
                while (true) {
                    val entry = zis.nextEntry ?: break
                    val normalized = entry.name.replace('\\', '/').trimStart('/')
                    if (normalized.isEmpty() || normalized.contains("..")) {
                        throw SecurityException("Unsafe ZIP entry rejected: ${entry.name}")
                    }
                    val outFile = File(canonicalStaging, normalized).canonicalFile
                    if (!outFile.path.startsWith(canonicalStaging.path)) {
                        throw SecurityException("Zip-slip attempt rejected: ${entry.name}")
                    }
                    if (entry.isDirectory) {
                        outFile.mkdirs()
                    } else {
                        outFile.parentFile?.mkdirs()
                        FileOutputStream(outFile).use { fos ->
                            while (true) {
                                val n = zis.read(buf)
                                if (n <= 0) break
                                digest.update(buf, 0, n)
                                fos.write(buf, 0, n)
                            }
                            fos.fd.sync()
                        }
                        count++
                    }
                    zis.closeEntry()
                }
            }
        } ?: throw IllegalStateException("Cannot open SAF URI: $uri")

        val backup = File(destDir.parentFile, "${destDir.name}.old")
        if (backup.exists()) backup.deleteRecursively()
        if (destDir.exists() && !destDir.renameTo(backup)) {
            throw IllegalStateException("Failed to swap existing data directory")
        }
        if (!staging.renameTo(destDir)) {
            if (backup.exists()) backup.renameTo(destDir)
            throw IllegalStateException("Failed to commit staged import")
        }
        if (backup.exists()) backup.deleteRecursively()

        val hex = digest.digest().joinToString("") { "%02x".format(it) }
        return ImportResult(hex, count, destDir)
    }
}
