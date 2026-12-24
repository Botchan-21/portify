package id.portify.rpgmv.template

import android.net.Uri
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import java.io.ByteArrayInputStream
import java.io.File
import java.io.InputStream
import java.io.RandomAccessFile

/**
 * Primary zero-permission VFS & media range handler for RPG Maker MV/MZ Android WebView shells.
 *
 * Why this replaces TCP 127.0.0.1 sockets by default:
 * - Android's kernel (`CONFIG_ANDROID_PARANOID_NETWORK`) blocks `AF_INET` sockets (`EACCES`)
 *   even on `127.0.0.1` whenever `android.permission.INTERNET` is stripped (`AID_INET` GID 3003).
 * - Intercepting `https://appassets.portify.local/` inside `WebViewClient.shouldInterceptRequest`
 *   requires ZERO network permissions, exposes ZERO localhost TCP ports to other apps on the device,
 *   and unlocks Chromium Secure Context APIs (`WebAudio`, `WebGL2`, `Gamepad API`, `IndexedDB`).
 * - Supports RFC 3986 path decoding (`+` preserved in plugin filenames), case-insensitive VFS lookup,
 *   and full RFC 9110 HTTP 206 / 416 byte-range streaming (including suffix ranges `bytes=-N` for MP4 `moov` atoms).
 */
class VirtualHttpsVfsIntercept(
    gameRoot: File,
    val virtualHost: String = "appassets.portify.local"
) {
    private val baseCanonicalRoot: File = gameRoot.canonicalFile
    @Volatile private var canonicalRoot: File = resolveEffectiveRoot(baseCanonicalRoot)
    @Volatile private var canonicalPrefix: String = canonicalRoot.path + File.separator
    @Volatile private var lowercaseIndex: Map<String, File> = buildIndex(canonicalRoot)

    val entryUrl: String get() = "https://$virtualHost/index.html"

    private fun resolveEffectiveRoot(root: File): File {
        val wwwDir = File(root, "www")
        return if (!File(root, "index.html").isFile && File(wwwDir, "index.html").isFile) {
            wwwDir.canonicalFile
        } else {
            root
        }
    }

    /**
     * Rebuild lowercase VFS index after atomic SAF ZIP import/update (auto-resolves MV `www/` root if unflattened).
     */
    fun reloadIndex() {
        val nextRoot = resolveEffectiveRoot(baseCanonicalRoot)
        canonicalRoot = nextRoot
        canonicalPrefix = nextRoot.path + File.separator
        lowercaseIndex = buildIndex(nextRoot)
    }

    private fun buildIndex(root: File): Map<String, File> {
        val map = HashMap<String, File>()
        fun walk(dir: File, prefix: String) {
            dir.listFiles()?.forEach { child ->
                val rel = if (prefix.isEmpty()) child.name else "$prefix/${child.name}"
                if (child.isDirectory) walk(child, rel)
                else map[rel.lowercase()] = child
            }
        }
        if (root.isDirectory) walk(root, "")
        return map
    }

    private fun resolveFile(rawEncodedPath: String): File? {
        val cleanPath = Uri.decode(rawEncodedPath.substringBefore('?')).trimStart('/').replace('\\', '/')
        if (cleanPath.split('/').any { it == ".." }) return null
        val rel = cleanPath.ifEmpty { "index.html" }
        val direct = File(canonicalRoot, rel).canonicalFile
        if (!direct.path.startsWith(canonicalPrefix)) return null
        if (direct.isFile) return direct
        return lowercaseIndex[rel.lowercase()]
    }

    fun intercept(request: WebResourceRequest): WebResourceResponse? {
        val url = request.url ?: return null
        if (!url.scheme.equals("https", ignoreCase = true) || !url.host.equals(virtualHost, ignoreCase = true)) {
            return null
        }
        val method = (request.method ?: "GET").uppercase()
        val corsHeaders = mutableMapOf(
            "Access-Control-Allow-Origin" to "https://$virtualHost",
            "Accept-Ranges" to "bytes",
            "Cache-Control" to "no-store"
        )
        if (method == "OPTIONS") {
            return WebResourceResponse("text/plain", "utf-8", 204, "No Content", corsHeaders, ByteArrayInputStream(ByteArray(0)))
        }

        val target = resolveFile(url.encodedPath ?: "/")
        if (target == null) {
            Log.i("PortifyAsset", "path=${url.encodedPath ?: "/"} status=404 mime=text/plain bytes=0")
            return WebResourceResponse("text/plain", "utf-8", 404, "Not Found", corsHeaders, ByteArrayInputStream(ByteArray(0)))
        }

        val totalLen = target.length()
        val mime = guessMime(target.name)
        val rangeHeader = request.requestHeaders?.entries?.firstOrNull { it.key.equals("Range", ignoreCase = true) }?.value

        if (rangeHeader != null && rangeHeader.startsWith("bytes=", ignoreCase = true)) {
            val range = ByteRangeSpec.parse(rangeHeader, totalLen)
            if (range == null) {
                corsHeaders["Content-Range"] = "bytes */$totalLen"
                return WebResourceResponse(mime, null, 416, "Range Not Satisfiable", corsHeaders, ByteArrayInputStream(ByteArray(0)))
            }
            val chunkLen = range.endInclusive - range.start + 1L
            corsHeaders["Content-Range"] = "bytes ${range.start}-${range.endInclusive}/$totalLen"
            corsHeaders["Content-Length"] = chunkLen.toString()
            val stream = if (method == "HEAD") ByteArrayInputStream(ByteArray(0)) else BoundedFileInputStream(target, range.start, chunkLen)
            Log.i("PortifyAsset", "path=${url.encodedPath ?: "/"} status=206 mime=$mime bytes=$chunkLen total=$totalLen")
            return WebResourceResponse(mime, null, 206, "Partial Content", corsHeaders, stream)
        }

        corsHeaders["Content-Length"] = totalLen.toString()
        val stream = if (method == "HEAD" || totalLen == 0L) ByteArrayInputStream(ByteArray(0)) else BoundedFileInputStream(target, 0L, totalLen)
        Log.i("PortifyAsset", "path=${url.encodedPath ?: "/"} status=200 mime=$mime bytes=$totalLen total=$totalLen")
        return WebResourceResponse(mime, null, 200, "OK", corsHeaders, stream)
    }

    /**
     * Attach via `webView.addJavascriptInterface(PortifyTraceBridge(), "PortifyBridge")`
     * so structured `PortifyTrace` and `PortifyHealth` lines emit directly under native logcat tags.
     */
    class PortifyTraceBridge {
        @JavascriptInterface
        fun trace(line: String) {
            Log.i("PortifyTrace", line)
        }

        @JavascriptInterface
        fun health(line: String) {
            Log.i("PortifyHealth", line)
        }
    }

    data class ByteRangeSpec(val start: Long, val endInclusive: Long) {
        companion object {
            /**
             * RFC 9110 §14.1.2 compliant single byte-range parser (handles `start-end`, `start-`, and suffix `-N`).
             */
            fun parse(header: String, totalLen: Long): ByteRangeSpec? {
                if (totalLen <= 0L) return null
                val spec = header.substringAfter("=", "").substringBefore(",").trim()
                val dash = spec.indexOf('-')
                if (dash < 0) return null
                val left = spec.substring(0, dash).trim()
                val right = spec.substring(dash + 1).trim()

                return if (left.isEmpty()) {
                    // Suffix byte-range-spec (`bytes=-500` -> last 500 bytes, critical for MP4 trailing moov probes)
                    val suffixLen = right.toLongOrNull() ?: return null
                    if (suffixLen <= 0L) return null
                    val start = (totalLen - suffixLen).coerceAtLeast(0L)
                    ByteRangeSpec(start, totalLen - 1L)
                } else {
                    val start = left.toLongOrNull() ?: return null
                    if (start < 0L || start >= totalLen) return null
                    val end = if (right.isEmpty()) {
                        totalLen - 1L
                    } else {
                        (right.toLongOrNull() ?: return null).coerceAtMost(totalLen - 1L)
                    }
                    if (end < start) return null
                    ByteRangeSpec(start, end)
                }
            }
        }
    }

    private class BoundedFileInputStream(file: File, start: Long, length: Long) : InputStream() {
        private val raf = RandomAccessFile(file, "r").apply { seek(start) }
        private var remaining = length

        override fun read(): Int {
            if (remaining <= 0L) return -1
            val b = raf.read()
            if (b >= 0) remaining--
            return b
        }

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (remaining <= 0L) return -1
            val toRead = minOf(len.toLong(), remaining).toInt()
            val n = raf.read(b, off, toRead)
            if (n > 0) remaining -= n
            return n
        }

        override fun close() {
            raf.close()
        }
    }

    companion object {
        fun guessMime(name: String): String = when (name.substringAfterLast('.', "").lowercase()) {
            "html", "htm" -> "text/html"
            "js", "mjs" -> "application/javascript"
            "css" -> "text/css"
            "json" -> "application/json"
            "wasm" -> "application/wasm"
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "webp" -> "image/webp"
            "ogg", "rpgmvo" -> "audio/ogg"
            "m4a", "rpgmvm" -> "audio/mp4"
            "wav" -> "audio/wav"
            "mp4" -> "video/mp4"
            "webm" -> "video/webm"
            "woff" -> "font/woff"
            "woff2" -> "font/woff2"
            "ttf" -> "font/ttf"
            "otf" -> "font/otf"
            else -> "application/octet-stream"
        }
    }
}
