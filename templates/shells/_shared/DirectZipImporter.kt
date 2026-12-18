package id.portify.shell

import android.content.Context
import android.net.Uri
import android.os.StatFs
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.util.zip.ZipInputStream

/**
 * Standardized Direct-Import-by-Default + Cooker-On-Demand SAF ZIP Importer for Android shells.
 *
 * Guarantees:
 * 1. Streaming 64 KB ZipInputStream (safe for 2.5 GB+ archives on 4 GB RAM devices; zero browser OOM).
 * 2. Case-insensitive content-marker discovery (e.g. `resources/app/dist/`, `www/`, `gamedata/`, `game/`)
 *    anywhere inside the ZIP path instead of hardcoding versioned root folders (like `V0.11b/`).
 * 3. Optional `portify-pack-manifest.json` / `cooked-manifest.json` support when importing cooked packs.
 * 4. Zip Slip canonical-path guard + `__MACOSX/` skip + `StatFs` disk space check.
 * 5. `stagingDir` + atomic rename + save-directory preservation (`www/save`, `saves/`, `save/`).
 */
object DirectZipImporter {

    private const val BUFFER_SIZE = 64 * 1024
    private val DEFAULT_MARKERS = listOf(
        "resources/app/dist/",
        "www/",
        "gamedata/",
        "game/",
    )

    data class ImportResult(
        val importedFiles: Int,
        val bytesWritten: Long,
        val strippedPrefix: String,
        val manifestType: String?,
        val targetDir: File
    )

    fun importFrom(
        context: Context,
        zipUri: Uri,
        targetDir: File,
        contentMarkers: List<String> = DEFAULT_MARKERS,
        estimatedRequiredBytes: Long = 0L,
        onProgress: ((files: Int, bytes: Long) -> Unit)? = null
    ): ImportResult {
        if (estimatedRequiredBytes > 0L) {
            val parent = targetDir.parentFile ?: context.filesDir
            val stat = StatFs(parent.absolutePath)
            if (stat.availableBytes < estimatedRequiredBytes) {
                throw IllegalStateException(
                    "Insufficient storage: need ${estimatedRequiredBytes / (1024 * 1024)} MB, " +
                    "available ${stat.availableBytes / (1024 * 1024)} MB"
                )
            }
        }

        val stagingDir = File(targetDir.parentFile ?: context.filesDir, "${targetDir.name}.staging-${System.currentTimeMillis()}")
        val backupDir = File(targetDir.parentFile ?: context.filesDir, "${targetDir.name}.bak-${System.currentTimeMillis()}")
        stagingDir.mkdirs()

        var importedFiles = 0
        var bytesWritten = 0L
        var detectedPrefix = ""
        var manifestType: String? = null
        val buf = ByteArray(BUFFER_SIZE)

        try {
            val rawStream = context.contentResolver.openInputStream(zipUri)
                ?: throw IllegalStateException("Cannot open SAF URI: $zipUri")
            ZipInputStream(BufferedInputStream(rawStream, BUFFER_SIZE)).use { zis ->
                val stagingCanon = stagingDir.canonicalPath + File.separator
                while (true) {
                    val entry = zis.nextEntry ?: break
                    val rawName = entry.name.replace('\\', '/')
                    if (entry.isDirectory || rawName.startsWith("__MACOSX/") || rawName.contains("/__MACOSX/")) {
                        zis.closeEntry()
                        continue
                    }

                    val baseName = rawName.substringAfterLast('/')
                    if (baseName.equals("portify-pack-manifest.json", ignoreCase = true) ||
                        baseName.equals("cooked-manifest.json", ignoreCase = true)
                    ) {
                        val manifestText = zis.readBytes().toString(Charsets.UTF_8)
                        val json = JSONObject(manifestText)
                        manifestType = if (baseName.contains("cooked", ignoreCase = true)) "cooked-manifest" else "portify-pack-manifest"
                        File(stagingDir, baseName).writeText(json.toString(2))
                        zis.closeEntry()
                        continue
                    }

                    val relPath = stripToMarker(rawName, contentMarkers).also { stripped ->
                        if (detectedPrefix.isEmpty() && stripped.length < rawName.length) {
                            detectedPrefix = rawName.removeSuffix(stripped)
                        }
                    }
                    if (relPath.isEmpty()) {
                        zis.closeEntry()
                        continue
                    }

                    val outFile = File(stagingDir, relPath)
                    if (!outFile.canonicalPath.startsWith(stagingCanon)) {
                        throw SecurityException("Blocked Zip Slip entry: $rawName")
                    }
                    outFile.parentFile?.mkdirs()

                    FileOutputStream(outFile).use { fos ->
                        while (true) {
                            val read = zis.read(buf)
                            if (read <= 0) break
                            fos.write(buf, 0, read)
                            bytesWritten += read
                        }
                    }
                    importedFiles++
                    onProgress?.invoke(importedFiles, bytesWritten)
                    zis.closeEntry()
                }
            }

            if (importedFiles == 0) {
                throw IllegalStateException("Archive contained 0 importable game files")
            }

            // Preserve existing save folders before atomic swap
            preserveSaveDirs(targetDir, stagingDir)

            if (targetDir.exists()) {
                if (!targetDir.renameTo(backupDir)) {
                    targetDir.deleteRecursively()
                }
            }
            if (!stagingDir.renameTo(targetDir)) {
                if (backupDir.exists()) backupDir.renameTo(targetDir)
                throw IllegalStateException("Atomic rename from stagingDir to ${targetDir.absolutePath} failed")
            }
            if (backupDir.exists()) backupDir.deleteRecursively()

            return ImportResult(importedFiles, bytesWritten, detectedPrefix, manifestType, targetDir)
        } catch (t: Throwable) {
            stagingDir.deleteRecursively()
            throw t
        }
    }

    /**
     * Find the first matching content marker anywhere in the ZIP path (case-insensitive)
     * and return the relative path from that marker onward (or the original path if none match).
     */
    internal fun stripToMarker(entryPath: String, markers: List<String>): String {
        val clean = entryPath.trimStart('/')
        val lower = clean.lowercase()
        for (marker in markers) {
            val m = marker.lowercase().trimStart('/')
            if (lower.startsWith(m)) {
                return clean.substring(m.length)
            }
            val idx = lower.indexOf("/$m")
            if (idx >= 0) {
                return clean.substring(idx + 1 + m.length)
            }
        }
        return clean
    }

    private fun preserveSaveDirs(existingTarget: File, stagingDir: File) {
        if (!existingTarget.exists()) return
        for (rel in listOf("www/save", "saves", "save")) {
            val oldSave = File(existingTarget, rel)
            if (oldSave.exists() && oldSave.isDirectory) {
                val destSave = File(stagingDir, rel)
                if (!destSave.exists()) {
                    oldSave.copyRecursively(destSave, overwrite = false)
                }
            }
        }
    }
}
