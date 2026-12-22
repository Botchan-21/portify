# PC-to-Android SDK Stubbing Kit Playbook

Load this playbook when `portify doctor` detects PC-only SDKs (Steamworks, Win32 P/Invoke, Windows file paths) during `engine-runtime-swap` or `decomp-reimpl`.

## Common Blockers & Proven Stub Patterns

### 1. Godot 4 (`GodotSteam` / Desktop GDExtensions)
- **Symptom:** Game crashes on Android boot due to missing `libgodotsteam` or desktop-only GDExtension symbols.
- **Pattern:** Compile a minimal clean-room **C11 GDExtension stub** (`libgodotsteam.android.template_release.arm64.so`) that registers expected class/method names and returns safe no-op defaults (`false`, `0`, empty string/array).
- **Bonus:** Strip `INTERNET`, `ACCESS_NETWORK_STATE`, and `ACCESS_WIFI_STATE` in `AndroidManifest.xml` (`tools:node="remove"`) for offline-by-design shells.

### 2. Unity Mono (`Steamworks.NET`, `Facepunch.Steamworks`, Win32 P/Invoke)
- **Symptom:** `DllNotFoundException: steam_api64` or `SteamManager` calling `Application.Quit()` when Steam is absent.
- **Pattern:** Build a deterministic **C# `dnlib` IL StubPatcher** (`tools/StubPatcher/`) that rewrites `Steamworks` and Win32 `[DllImport]` methods in `Managed/*.dll` with safe return-default bodies, and verifies staged files with SHA-256.
- **Save Redirection:** If the game uses Easy Save 3 (ES3) or hardcoded Windows paths, hook `libmono-native` / `libmonobdwgc-2.0` file I/O in native C++ to redirect saves cleanly into Android app-private storage.
- **Blocker Gate:** Scan `sharedassets*` / `resources.assets` for **DXBC-only compiled shaders** during `doctor`. If no GLSL/SPIR-V/Vulkan shaders exist, halt and report.

### 3. RPG Maker VX Ace / RGSS3 (`mkxp-z`)
- **Symptom:** Ruby scripts calling `Win32API.new(...)` for Steam achievements, keyboard polling, or window titles.
- **Pattern:** Bundle a clean-room preload script (`win32_wrap.rb`) that redefines `Win32API` with safe no-op stubs before game scripts execute. Preserve `Save*.rvdata2` and `Config.rvdata2` across ZIP re-imports.

### 4. RPG Maker MV / MZ (Capacitor / WebView Shell)
- **Symptom:** Node.js `fs` / `nw.gui` desktop calls, broken video playback, 404 audio on mobile, broken plugin filenames with `+`, or Windows backslash ZIP entries from PowerShell.
- **Pattern:** Serve extracted assets over a local loopback VFS server (`https://localhost/` or `http://127.0.0.1:<port>/`), shim `nw.App` / `fs` calls to app-private storage, validate exact case-sensitive boot filenames, and reject/normalize `\` ZIP paths.
- **Battle-Tested Gotchas (Mandatory Checks):**
  1. **HTTP `206 Partial Content` + `ConnectionResetException` Handling:** Local loopback VFS servers serving `<video>` `.mp4` cutscenes **must** implement `Range` / `206 Partial Content` byte-range responses and catch/swallow `IOException` / `ConnectionResetException` on worker threads. Chromium routinely resets sockets mid-stream during video buffering/seeking; unhandled socket resets will crash the app.
  2. **RFC 3986 Path Decoding (`Uri.decode` vs `URLDecoder.decode`):** Never use `java.net.URLDecoder.decode()` on request paths—it converts `+` into a space, breaking RPG Maker MV plugins with `+` in their filenames (e.g., `QM+CollisionMap.js`, `QM+Followers.js`). Use `android.net.Uri.decode()` (RFC 3986) instead.
  3. **Mobile `.ogg`-Only Audio Trap:** `AudioManager.audioFileExt()` hardcodes `.m4a` whenever `Utils.isMobileDevice()` returns `true`, causing 100% audio 404s on PC-exported MV games that only ship `.ogg` files. Override `AudioManager.audioFileExt()` to return `.ogg` when `.m4a` assets are absent.
  4. **Pre-Plugin `window.process` Shim:** Plugins such as `SRD_TranslationEngine.js` read `process.versions['node-webkit']` at script-load time *before* checking `Utils.isNwjs()`. Inject `window.process = { versions: { 'node-webkit': '0.0.0' } };` before `js/plugins.js` loads to prevent silent boot crashes.
  5. **NW.js Storage Bridge (v3.10.0):** Desktop `StorageManager`/plugins call `require('fs')` for save/load/autosave, which throws in WebView. `portify doctor --source` flags this as `doctor.rpgmv-nwjs-require` (pattern scan; false positives/negatives possible). Ship `templates/shells/rpgmv-webview/portify-rpgmv-shim.js`: when `require` is unavailable it redirects save/load/backup/clean/restore to WebView storage (native `PortifyBridge.storage` wins) and save failures throw instead of being swallowed. Real-device pilot: `UNMEASURED`. Trap catalog: `portify paths traps --engine "RPG Maker MV"`.
  6. **Canvas Touch Override (`DisableMouse.js`):** Some PC RPG Maker games ship `DisableMouse.js` or similar plugins that block canvas taps; ensure your touch overlay injects virtual keyboard/gamepad events rather than relying solely on canvas clicks.
