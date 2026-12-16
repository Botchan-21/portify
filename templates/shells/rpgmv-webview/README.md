# Starter Shell Template — RPG Maker MV / MZ (`rpgmv-webview`)

Minimal, 16 KB-aligned, offline-by-design Android `arm64-v8a` WebView starter shell for `engine-runtime-swap` RPG Maker MV/MZ ports.

## Built-In Battle-Tested Fixes
- **HTTP `206 Partial Content` + `ConnectionResetException` guard** in `LoopbackVfsServer.kt` (prevents `.mp4` cutscene seek crashes).
- **RFC 3986 path decoding (`Uri.decode`)** instead of `URLDecoder.decode` (preserves `+` in plugin filenames like `QM+CollisionMap.js`).
- **Pre-plugin `window.process` shim** (`portify-rpgmv-shim.js`) preventing `SRD_TranslationEngine.js` boot crashes.
- **Mobile `.ogg`-only audio override** fixing 100% audio 404s when PC exports omit `.m4a`.
- **`PortifyTrace` state logger** ready for `portify trace --approve`.
- **Original Game Branding:** Replace `@string/app_name` and `@mipmap/ic_launcher` with the game's original title and icon at build time.
