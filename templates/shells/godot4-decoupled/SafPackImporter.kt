package id.portify.godot4.template

import android.content.Context
import android.net.Uri
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.zip.ZipInputStream

/**
 * Atomic SAF ZIP/PCK importer with:
 * - Strict zip-slip containment (canonical path + File.separator)
 * - PowerShell backslash normalization
 * - Empty/non-ZIP rejection BEFORE touching existing game data
 * - Automatic preservation of user save directories (saves/ and save/)
 * - SHA-256 verification
 */
object SafPackImporter {
    data class ImportResult(val sha256: String, val fileCount: Int, val targetDir: File)

    private val PRESERVED_SAVE_DIRS = listOf("saves", "save")

    fun importZipAtomic(context: Context, uri: Uri, destDir: File): ImportResult {
        val staging = File(destDir.parentFile, "${destDir.name}.staging")
        if (staging.exists()) staging.deleteRecursively()
        staging.mkdirs()

        val canonicalStaging = staging.canonicalFile
        val canonicalPrefix = canonicalStaging.path + File.separator
        val digest = MessageDigest.getInstance("SHA-256")
        var count = 0

        try {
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
                        if (!outFile.path.startsWith(canonicalPrefix)) {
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

            // CRITICAL: Reject non-ZIP / empty archives BEFORE touching existing destDir or saves!
            if (count == 0) {
                throw IllegalArgumentException("Selected file is not a valid ZIP archive or contains 0 files; existing data and saves were not modified.")
            }

            // Preserve existing user save directories if stored inside destDir
            for (saveName in PRESERVED_SAVE_DIRS) {
                val existingSaves = File(destDir, saveName)
                val stagedSaves = File(staging, saveName)
                if (existingSaves.exists() && existingSaves.isDirectory && !stagedSaves.exists()) {
                    existingSaves.copyRecursively(stagedSaves, overwrite = false)
                }
            }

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
        } catch (t: Throwable) {
            if (staging.exists()) staging.deleteRecursively()
            throw t
        }
    }
}
