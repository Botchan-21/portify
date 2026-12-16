# Starter Shell Template — RPG Maker MV / MZ (`rpgmv-webview`)

Minimal, 16 KB-aligned, offline-by-design Android `arm64-v8a` WebView starter shell for `engine-runtime-swap` RPG Maker MV/MZ ports.

## Built-In Battle-Tested Fixes
- **Zero-Permission Virtual HTTPS VFS (`VirtualHttpsVfsIntercept.kt`):** Serves game assets over `https://appassets.portify.local/` inside `shouldInterceptRequest`—requiring **zero `INTERNET` permission** (avoiding Android's `CONFIG_ANDROID_PARANOID_NETWORK` `EACCES` kernel block on `AF_INET` sockets), opening **zero localhost TCP ports**, and preserving Chromium Secure Context APIs (`WebAudio`, `WebGL2`, `Gamepad API`).
- **RFC 9110 HTTP `206 Partial Content` & `416` Byte-Range Streaming:** Supports open-ended ranges (`bytes=N-`), bounded ranges, 0-byte guards, and suffix ranges (`bytes=-N`, required when Chromium probes trailing `.mp4` `moov` atoms), plus an opt-in bounded-pool `LoopbackVfsServer.kt` fallback if an external media surface needs `http://127.0.0.1` (with `INTERNET` enabled).
- **RFC 3986 path decoding (`Uri.decode`)** instead of `URLDecoder.decode` (preserves `+` in plugin filenames like `QM+CollisionMap.js`).
- **Pre-plugin `window.process` shim** (`portify-rpgmv-shim.js`) preventing `SRD_TranslationEngine.js` boot crashes.
- **Mobile `.ogg`-only audio override** fixing 100% audio 404s when PC exports omit `.m4a`.
- **Canonical `src=game` `PortifyTrace` Bridge:** Emits structured `v=1 src=game run=... seq=... op=push state=... symbol=...` traces via `@JavascriptInterface` (`Log.i("PortifyTrace", ...)`) and `console.log`, verified end-to-end with `portify trace --approve`.
- **Original Game Branding:** Replace `@string/app_name` and `@mipmap/ic_launcher` with the game's original title and icon at build time.
