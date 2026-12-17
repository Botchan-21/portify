package id.portify.byor

import android.content.ContentResolver
import android.net.Uri
import android.provider.OpenableColumns
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.nio.channels.FileChannel

/**
 * SAF / zero-copy OBB importer.
 *
 * Reads the user-selected URI directly into the app-internal files dir with a
 * bounded buffer, or streams it in place (iso-direct) so a 10-30 GB container is
 * never duplicated. Never uses the FUSE / scoped-storage path for random reads.
 */
object SafObbImporter {
    const val CHUNK = 8 * 1024 * 1024

    fun displayName(resolver: ContentResolver, uri: Uri): String {
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) return c.getString(0)
        }
        return "imported.bin"
    }

    /**
     * Copy [uri] into [destDir] under its display name.
     * Returns the destination file, or throws if there is no space.
     */
    fun importToInternal(resolver: ContentResolver, uri: Uri, destDir: File): File {
        destDir.mkdirs()
        val name = displayName(resolver, uri)
        val dst = File(destDir, name)
        if (dst.exists()) return dst

        resolver.openInputStream(uri)?.use { input ->
            FileOutputStream(dst).use { output ->
                val buf = ByteArray(CHUNK)
                while (true) {
                    val n = input.read(buf)
                    if (n <= 0) break
                    output.write(buf, 0, n)
                }
            }
        } ?: error("Cannot open input stream for $uri")
        return dst
    }

    /**
     * Stream in place for iso-direct/Saf-stream mode: open the descriptor and
     * hand the native side a read-only descriptor, no copy.
     */
    fun openStreaming(resolver: ContentResolver, uri: Uri): FileChannel? =
        resolver.openFileDescriptor(uri, "r")?.use { pfd ->
            FileInputStream(pfd.fileDescriptor).channel
        }
}
