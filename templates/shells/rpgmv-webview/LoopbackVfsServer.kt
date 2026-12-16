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
import java.security.SecureRandom
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/**
 * Opt-in TCP loopback VFS HTTP server fallback for RPG Maker MV/MZ shells.
 *
 * IMPORTANT ANDROID KERNEL RULE:
 * - Prefer `VirtualHttpsVfsIntercept.kt` (`shouldInterceptRequest` on `https://appassets.portify.local/`)
 *   when `android.permission.INTERNET` is stripped! Android's kernel (`CONFIG_ANDROID_PARANOID_NETWORK`)
 *   denies `AF_INET` `ServerSocket("127.0.0.1")` with `EACCES` unless the app holds `INTERNET` (`AID_INET` GID 3003).
 * - Only use `LoopbackVfsServer` when an external native media surface requires an `http://127.0.0.1` URI,
 *   and retain `<uses-permission android:name="android.permission.INTERNET" />` + `usesCleartextTraffic="true"` in that mode.
 *
 * Hardening guarantees:
 * - Per-launch 128-bit `SecureRandom` path token (`/<authToken>/...`) blocking cross-app localhost reads (`403 Forbidden`).
 * - Bounded worker pool + socket read timeout (prevents thread-exhaustion OOM during 200+ asset boot bursts).
 * - RFC 3986 `Uri.decode` (preserves `+` in plugin filenames like `QM+CollisionMap.js`).
 * - Full RFC 9110 HTTP `206 Partial Content` & `416 Range Not Satisfiable` (including suffix `bytes=-N` MP4 `moov` probes & 0-byte files).
 */
class LoopbackVfsServer(private val gameRoot: File) {
    private val pool = ThreadPoolExecutor(
        2,
        16,
        30L,
        TimeUnit.SECONDS,
        LinkedBlockingQueue(256),
        ThreadPoolExecutor.CallerRunsPolicy()
    )
    private val canonicalRoot = run {
        val base = gameRoot.canonicalFile
        val www = File(base, "www")
        if (!File(base, "index.html").isFile && File(www, "index.html").isFile) www.canonicalFile else base
    }
    private val canonicalPrefix = canonicalRoot.path + File.separator
    private val lowercaseIndex = HashMap<String, File>()
    private var serverSocket: ServerSocket? = null
    @Volatile private var running = false

    val authToken: String = ByteArray(16).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
    val port: Int get() = serverSocket?.localPort ?: 0
    val baseUrl: String get() = "http://127.0.0.1:$port/$authToken/"

    fun start() {
        lowercaseIndex.clear()
        buildLowercaseIndex(canonicalRoot, "")
        serverSocket = ServerSocket(0, 64, InetAddress.getByName("127.0.0.1"))
        running = true
        Thread({
            while (running) {
                try {
                    val client = serverSocket?.accept() ?: break
                    pool.execute { handleClient(client) }
                } catch (_: IOException) {
                    if (!running) break
                }
            }
        }, "portify-loopback-accept").apply { isDaemon = true }.start()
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
        if (cleanPath.split('/').any { it == ".." }) return null
        val rel = cleanPath.ifEmpty { "index.html" }
        val direct = File(canonicalRoot, rel).canonicalFile
        if (!direct.path.startsWith(canonicalPrefix)) return null
        if (direct.isFile) return direct
        return lowercaseIndex[rel.lowercase()]
    }

    private fun handleClient(socket: Socket) {
        socket.use { s ->
            try {
                s.soTimeout = 10_000
                val reader = BufferedReader(InputStreamReader(s.getInputStream()))
                val requestLine = reader.readLine() ?: return
                val parts = requestLine.split(" ")
                if (parts.size < 2) return
                val method = parts[0].uppercase()
                val rawPath = parts[1]

                var rangeHeader: String? = null
                while (true) {
                    val line = reader.readLine() ?: break
                    if (line.isEmpty()) break
                    if (line.startsWith("Range:", ignoreCase = true)) {
                        rangeHeader = line.substringAfter(":").trim()
                    }
                }

                val out = s.getOutputStream()
                val tokenPrefix = "/$authToken/"
                if (!rawPath.startsWith(tokenPrefix)) {
                    out.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n".toByteArray())
                    out.flush()
                    return
                }
                val relPath = rawPath.removePrefix(tokenPrefix)

                val target = resolveFile(relPath)
                if (target == null || !target.isFile) {
                    out.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n".toByteArray())
                    out.flush()
                    return
                }

                val totalLen = target.length()
                val mime = VirtualHttpsVfsIntercept.guessMime(target.name)
                if (rangeHeader != null && rangeHeader.startsWith("bytes=", ignoreCase = true)) {
                    val range = VirtualHttpsVfsIntercept.ByteRangeSpec.parse(rangeHeader, totalLen)
                    if (range == null) {
                        val hdr416 = "HTTP/1.1 416 Range Not Satisfiable\r\n" +
                            "Connection: close\r\n" +
                            "Content-Range: bytes */$totalLen\r\n" +
                            "Content-Length: 0\r\n\r\n"
                        out.write(hdr416.toByteArray())
                        out.flush()
                        return
                    }
                    val chunkLen = range.endInclusive - range.start + 1L
                    val headers = "HTTP/1.1 206 Partial Content\r\n" +
                        "Connection: close\r\n" +
                        "Content-Type: $mime\r\n" +
                        "Accept-Ranges: bytes\r\n" +
                        "Content-Range: bytes ${range.start}-${range.endInclusive}/$totalLen\r\n" +
                        "Content-Length: $chunkLen\r\n\r\n"
                    out.write(headers.toByteArray())
                    if (method != "HEAD" && chunkLen > 0L) {
                        streamFileRange(target, range.start, chunkLen, out)
                    }
                } else {
                    val headers = "HTTP/1.1 200 OK\r\n" +
                        "Connection: close\r\n" +
                        "Content-Type: $mime\r\n" +
                        "Accept-Ranges: bytes\r\n" +
                        "Content-Length: $totalLen\r\n\r\n"
                    out.write(headers.toByteArray())
                    if (method != "HEAD" && totalLen > 0L) {
                        streamFileRange(target, 0L, totalLen, out)
                    }
                }
                out.flush()
            } catch (_: IOException) {
                // Swallow ConnectionResetException / broken pipe when Chromium seeks or cancels media
            }
        }
    }

    private fun streamFileRange(file: File, start: Long, length: Long, out: java.io.OutputStream) {
        RandomAccessFile(file, "r").use { raf ->
            raf.seek(start)
            val buf = ByteArray(16384)
            var remaining = length
            while (remaining > 0L) {
                val read = raf.read(buf, 0, minOf(buf.size.toLong(), remaining).toInt())
                if (read <= 0) break
                out.write(buf, 0, read)
                remaining -= read
            }
        }
    }
}
