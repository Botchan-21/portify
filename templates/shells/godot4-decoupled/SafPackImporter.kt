package id.portify.godot4.template

import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.StatFs
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.zip.ZipInputStream

/**
 * Atomic SAF ZIP/PCK importer (v2.2.0) with:
 * - StatFs free-disk-space preflight (>= 2.1x archive size before staging/swap)
 * - Strict zip-slip containment (canonical path + File.separator) & backslash normalization
 * - Per-file SHA-256 verification against `cooked-manifest.json` + `shell_type` & `game_abi_version` check
 * - Empty/non-ZIP rejection BEFORE touching existing game data
 * - Recursive non-clobbering preservation of user save directories (including nested `www/save`) & standalone save files
 * - Cross-filesystem atomic swap fallback + rollback safety
 */
object SafPackImporter {
    data class ImportResult(
        val sha256: String,
        val fileCount: Int,
        val preservedSaves: Int,
        val manifestVerified: Boolean,
        val targetDir: File
    )

    private val PRESERVED_SAVE_DIRS = listOf("saves", "save", "www/save", "www/saves", "userdata", "user")
    private val STANDALONE_SAVE_FILE_REGEX = Regex(
        "^(save\\d+\\.(rvdata2|rvdata|rxdata|sav|lsd)|config\\.(rvdata2|ini|cfg)|.*\\.(rpgsave|rmmzsave|save))$",
        RegexOption.IGNORE_CASE
    )

    fun importZipAtomic(
        context: Context,
        uri: Uri,
        destDir: File,
        expectedShellType: String? = null,
        expectedAbiVersion: Int? = null
    ): ImportResult {
        val parent = destDir.parentFile ?: throw IllegalArgumentException("destDir must have a parent directory")
        if (!parent.exists()) parent.mkdirs()

        // Disk-space preflight: atomic staging + backup requires ~2.1x archive payload
        context.contentResolver.openAssetFileDescriptor(uri, "r")?.use { afd ->
            val archiveBytes = afd.length
            if (archiveBytes > 0L) {
                val availBytes = StatFs(parent.path).availableBytes
                val requiredBytes = (archiveBytes * 21L) / 10L
                if (availBytes < requiredBytes) {
                    val needMb = (requiredBytes / (1024L * 1024L)) + 1L
                    val haveMb = availBytes / (1024L * 1024L)
                    throw IllegalStateException(
                        "Insufficient storage for safe atomic import: need ~${needMb} MB free, only ${haveMb} MB available."
                    )
                }
            }
        }

        val staging = File(parent, "${destDir.name}.staging")
        if (staging.exists()) staging.deleteRecursively()
        staging.mkdirs()

        val canonicalStaging = staging.canonicalFile
        val canonicalPrefix = canonicalStaging.path + File.separator
        val overallDigest = MessageDigest.getInstance("SHA-256")
        val extractedHashes = HashMap<String, String>()
        var count = 0

        try {
            context.contentResolver.openInputStream(uri)?.use { rawIn ->
                val zis = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                    ZipInputStream(rawIn, StandardCharsets.UTF_8)
                } else {
                    ZipInputStream(rawIn)
                }
                zis.use { stream ->
                    val buf = ByteArray(16384)
                    while (true) {
                        val entry = stream.nextEntry ?: break
                        val normalized = entry.name.replace('\\', '/').trimStart('/')
                        if (normalized.isEmpty() || normalized.split('/').any { it == ".." }) {
                            throw SecurityException("Unsafe ZIP entry rejected: ${entry.name}")
                        }
                        val outFile = File(canonicalStaging, normalized).canonicalFile
                        if (!outFile.path.startsWith(canonicalPrefix) && outFile != canonicalStaging) {
                            throw SecurityException("Zip-slip attempt rejected: ${entry.name}")
                        }
                        if (entry.isDirectory) {
                            outFile.mkdirs()
                        } else {
                            outFile.parentFile?.mkdirs()
                            val entryDigest = MessageDigest.getInstance("SHA-256")
                            FileOutputStream(outFile).use { fos ->
                                while (true) {
                                    val n = stream.read(buf)
                                    if (n <= 0) break
                                    overallDigest.update(buf, 0, n)
                                    entryDigest.update(buf, 0, n)
                                    fos.write(buf, 0, n)
                                }
                                fos.fd.sync()
                            }
                            extractedHashes[normalized] = entryDigest.digest().joinToString("") { "%02x".format(it) }
                            count++
                        }
                        stream.closeEntry()
                    }
                }
            } ?: throw IllegalStateException("Cannot open SAF URI: $uri")

            // CRITICAL: Reject non-ZIP / empty archives BEFORE touching existing destDir or saves!
            if (count == 0) {
                throw IllegalArgumentException("Selected file is not a valid ZIP archive or contains 0 files; existing data and saves were not modified.")
            }

            // Verify cooked-manifest.json (emitted by portify cook / portify-pack) when present
            var manifestVerified = false
            val manifestFile = File(canonicalStaging, "cooked-manifest.json")
            if (manifestFile.isFile) {
                val mf = JSONObject(manifestFile.readText(StandardCharsets.UTF_8))
                val packShell = mf.optString("shell_type", "")
                if (!expectedShellType.isNullOrBlank() && packShell.isNotBlank() && packShell != expectedShellType) {
                    throw IllegalArgumentException(
                        "Incompatible Game Pack: pack is for shell '$packShell', but this app expects '$expectedShellType'."
                    )
                }
                if (expectedAbiVersion != null && !mf.isNull("game_abi_version")) {
                    val packAbi = mf.optInt("game_abi_version", -1)
                    if (packAbi != expectedAbiVersion) {
                        throw IllegalArgumentException(
                            "ABI version mismatch: pack has game_abi_version=$packAbi, shell requires $expectedAbiVersion."
                        )
                    }
                }
                val entriesObj = mf.optJSONObject("entries")
                if (entriesObj != null) {
                    val keys = entriesObj.keys()
                    while (keys.hasNext()) {
                        val rel = keys.next()
                        val entryObj = entriesObj.optJSONObject(rel)
                        val outputHash = entryObj?.optString("output_hash", "") ?: ""
                        val expectedHash = if (outputHash.length == 64) {
                            outputHash
                        } else {
                            entryObj?.optString("source_hash", "") ?: ""
                        }
                        if (expectedHash.length == 64) {
                            val actualHash = extractedHashes[rel]
                                ?: throw IllegalStateException("Corrupt Game Pack: missing manifest entry '$rel'")
                            if (!actualHash.equals(expectedHash, ignoreCase = true)) {
                                throw IllegalStateException("SHA-256 mismatch for '$rel' (corrupted or truncated download)")
                            }
                        }
                    }
                    manifestVerified = true
                }
            }

            // Overlay existing user save directories & standalone save files onto staging.
            var preservedSaves = 0
            if (destDir.exists() && destDir.isDirectory) {
                for (saveDirName in PRESERVED_SAVE_DIRS) {
                    val existingSaves = File(destDir, saveDirName)
                    if (existingSaves.exists() && existingSaves.isDirectory) {
                        val stagedSaves = File(staging, saveDirName)
                        preservedSaves += overlayUserFiles(existingSaves, stagedSaves)
                    }
                }
                destDir.listFiles()?.forEach { rootChild ->
                    if (rootChild.isFile && STANDALONE_SAVE_FILE_REGEX.matches(rootChild.name)) {
                        copyFileFsync(rootChild, File(staging, rootChild.name))
                        preservedSaves++
                    }
                }
            }

            val backup = File(parent, "${destDir.name}.old")
            if (backup.exists()) backup.deleteRecursively()
            if (destDir.exists()) {
                moveDirOrFallback(destDir, backup)
            }
            try {
                moveDirOrFallback(staging, destDir)
            } catch (swapErr: Throwable) {
                if (!destDir.exists() && backup.exists()) {
                    try { moveDirOrFallback(backup, destDir) } catch (_: Throwable) {}
                }
                throw IllegalStateException("Failed to commit staged import", swapErr)
            }
            if (backup.exists()) backup.deleteRecursively()

            val hex = overallDigest.digest().joinToString("") { "%02x".format(it) }
            return ImportResult(hex, count, preservedSaves, manifestVerified, destDir)
        } catch (t: Throwable) {
            if (staging.exists()) staging.deleteRecursively()
            throw t
        }
    }

    private fun overlayUserFiles(srcDir: File, dstDir: File): Int {
        var copied = 0
        if (!dstDir.exists()) dstDir.mkdirs()
        srcDir.listFiles()?.forEach { child ->
            val target = File(dstDir, child.name)
            if (child.isDirectory) {
                copied += overlayUserFiles(child, target)
            } else if (child.isFile) {
                copyFileFsync(child, target)
                copied++
            }
        }
        return copied
    }

    private fun copyFileFsync(src: File, dst: File) {
        dst.parentFile?.mkdirs()
        FileInputStream(src).use { fis ->
            FileOutputStream(dst).use { fos ->
                val buf = ByteArray(16384)
                while (true) {
                    val n = fis.read(buf)
                    if (n <= 0) break
                    fos.write(buf, 0, n)
                }
                fos.fd.sync()
            }
        }
    }

    private fun moveDirOrFallback(src: File, dst: File) {
        if (src.renameTo(dst)) return
        src.copyRecursively(dst, overwrite = true)
        if (!src.deleteRecursively()) {
            throw IllegalStateException("Failed to clean up source directory after cross-mount copy: ${src.path}")
        }
    }
}
