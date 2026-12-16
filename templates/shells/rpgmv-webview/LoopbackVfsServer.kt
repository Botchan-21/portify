package id.portify.rpgmv.template

import android.net.Uri
import java.io.BufferedReader
import java.io.File
import java.io.IOException
import java.io.InputStreamReader
import java.io.RandomAccessFile
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.Executors

/**
 * Minimal loopback VFS HTTP server for RPG Maker MV/MZ Android WebView shells.
 * - Uses RFC 3986 Uri.decode (preserves '+' in plugin filenames like QM+CollisionMap.js).
 * - Implements HTTP 206 Partial Content byte ranges for <video> .mp4 cutscenes.
 * - Swallows IOException / ConnectionResetException on worker threads when Chromium aborts streams.
 * - Enforces canonical path containment (blocks ../ traversal) and case-insensitive lookup.
 */
class LoopbackVfsServer(private val gameRoot: File) {
    private val pool = Executors.newCachedThreadPool()
    private val canonicalRoot = gameRoot.canonicalFile
    private val lowercaseIndex = HashMap<String, File>()
    private var serverSocket: ServerSocket? = null
    @Volatile private var running = false

    val port: Int get() = serverSocket?.localPort ?: 0

    fun start() {
        buildLowercaseIndex(canonicalRoot, "")
        serverSocket = ServerSocket(0, 32, InetAddress.getByName("127.0.0.1"))
        running = true
        pool.execute {
            while (running) {
                try {
                    val client = serverSocket?.accept() ?: break
                    pool.execute { handleClient(client) }
                } catch (_: IOException) {
                    if (!running) break
                }
            }
        }
    }

    fun stop() {
        running = false
        try { serverSocket?.close() } catch (_: IOException) {}
        pool.shutdownNow()
    }

    private fun buildLowercaseIndex(dir: File, prefix: String) {
        dir.listFiles()?.forEach { child ->
            val rel = if (prefix.isEmpty()) child.name else "$prefix/${child.name}"
            if (child.isDirectory) buildLowercaseIndex(child, rel)
            else lowercaseIndex[rel.lowercase()] = child
        }
    }

    private fun resolveFile(rawPath: String): File? {
        val cleanPath = Uri.decode(rawPath.substringBefore('?')).trimStart('/').replace('\\', '/')
        if (cleanPath.contains("..")) return null
        val direct = File(canonicalRoot, cleanPath.ifEmpty { "index.html" }).canonicalFile
        if (!direct.path.startsWith(canonicalRoot.path)) return null
        if (direct.isFile) return direct
        return lowercaseIndex[cleanPath.lowercase()]
    }

    private fun handleClient(socket: Socket) {
        socket.use { s ->
            try {
                val reader = BufferedReader(InputStreamReader(s.getInputStream()))
                val requestLine = reader.readLine() ?: return
                val parts = requestLine.split(" ")
                if (parts.size < 2) return
                val rawPath = parts[1]

                var rangeHeader: String? = null
                while (true) {
                    val line = reader.readLine() ?: break
                    if (line.isEmpty()) break
                    if (line.startsWith("Range:", ignoreCase = true)) {
                        rangeHeader = line.substringAfter(":").trim()
                    }
                }

                val target = resolveFile(rawPath)
                val out = s.getOutputStream()
                if (target == null || !target.isFile) {
                    out.write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n".toByteArray())
                    out.flush()
                    return
                }

                val totalLen = target.length()
                val mime = guessMime(target.name)
                if (rangeHeader != null && rangeHeader.startsWith("bytes=")) {
                    val rangeSpec = rangeHeader.removePrefix("bytes=").substringBefore(",")
                    val bounds = rangeSpec.split("-")
                    val start = bounds[0].toLongOrNull() ?: 0L
                    val end = (bounds.getOrNull(1)?.toLongOrNull() ?: (totalLen - 1)).coerceAtMost(totalLen - 1)
                    val chunkLen = (end - start + 1).coerceAtLeast(0L)
                    val headers = "HTTP/1.1 206 Partial Content\r\n" +
                        "Content-Type: $mime\r\n" +
                        "Accept-Ranges: bytes\r\n" +
                        "Content-Range: bytes $start-$end/$totalLen\r\n" +
                        "Content-Length: $chunkLen\r\n\r\n"
                    out.write(headers.toByteArray())
                    streamFileRange(target, start, chunkLen, out)
                } else {
                    val headers = "HTTP/1.1 200 OK\r\n" +
                        "Content-Type: $mime\r\n" +
                        "Accept-Ranges: bytes\r\n" +
                        "Content-Length: $totalLen\r\n\r\n"
                    out.write(headers.toByteArray())
                    streamFileRange(target, 0L, totalLen, out)
                }
                out.flush()
            } catch (_: IOException) {
                // Swallow ConnectionResetException / broken pipe when Chromium seeks or cancels media
            }
        }
    }

    private fun streamFileRange(file: File, offset: Long, length: Long, out: java.io.OutputStream) {
        RandomAccessFile(file, "r").use { raf ->
            raf.seek(offset)
            val buf = ByteArray(16384)
            var remaining = length
            while (remaining > 0) {
                val read = raf.read(buf, 0, minOf(buf.size.toLong(), remaining).toInt())
                if (read <= 0) break
                out.write(buf, 0, read)
                remaining -= read
            }
        }
    }

    private fun guessMime(name: String): String = when (name.substringAfterLast('.', "").lowercase()) {
        "html" -> "text/html; charset=utf-8"
        "js" -> "application/javascript; charset=utf-8"
        "json" -> "application/json; charset=utf-8"
        "css" -> "text/css; charset=utf-8"
        "png" -> "image/png"
        "jpg", "jpeg" -> "image/jpeg"
        "ogg", "rpgmvo" -> "audio/ogg"
        "m4a" -> "audio/mp4"
        "mp4" -> "video/mp4"
        "webm" -> "video/webm"
        "woff", "woff2", "ttf" -> "application/octet-stream"
        else -> "application/octet-stream"
    }
}
