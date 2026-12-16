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
- **Symptom:** Node.js `fs` / `nw.gui` desktop calls or Windows backslash ZIP entries from PowerShell.
- **Pattern:** Serve extracted assets over Capacitor's local bridge (`https://localhost/`), shim `nw.App` / `fs` calls to app-private storage, validate exact case-sensitive boot filenames, and reject/normalize `\` ZIP paths.
