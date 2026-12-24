# Starter Shell Template — RPG Maker MV / MZ (`rpgmv-webview`)

Minimal, 16 KB-aligned, offline-by-design Android `arm64-v8a` WebView starter shell for `engine-runtime-swap` RPG Maker MV/MZ ports.

## Built-In Fixes (claim status per bullet)

Every strong claim below carries a `[test:<id>]` evidence marker or an explicit `UNVERIFIED` marker, enforced by `portify claims lint --templates` (v3.11.0). Runtime behavior on AVD/physical hardware is UNMEASURED until a `template.conformance` receipt with that device_class exists; headless conformance proves fixture integrity and static contracts only.
- **Zero-Permission Virtual HTTPS VFS (`VirtualHttpsVfsIntercept.kt`):** Serves game assets over `https://appassets.portify.local/` inside `shouldInterceptRequest`—requiring **zero `INTERNET` permission** (avoiding Android's `CONFIG_ANDROID_PARANOID_NETWORK` `EACCES` kernel block on `AF_INET` sockets), opening **zero localhost TCP ports**, and preserving Chromium Secure Context APIs (`WebAudio`, `WebGL2`, `Gamepad API`). [test:template.conformance.fixture-assets] transport serving on a real WebView: UNVERIFIED
- **RFC 9110 HTTP `206 Partial Content` & `416` Byte-Range Streaming:** Supports open-ended ranges (`bytes=N-`), bounded ranges, 0-byte guards, and suffix ranges (`bytes=-N`, required when Chromium probes trailing `.mp4` `moov` atoms), plus an opt-in bounded-pool `LoopbackVfsServer.kt` fallback if an external media surface needs `http://127.0.0.1` (with `INTERNET` enabled). [test:unit.byte-range-spec] `<video>` preload/decode through either transport on device: UNVERIFIED (field report: preload never became ready via virtual-https; loopback-vs-virtual-https for media is decided by the first device conformance receipt, not by this README)
- **RFC 3986 path decoding (`Uri.decode`)** instead of `URLDecoder.decode` (preserves `+` in plugin filenames like `QM+CollisionMap.js`). UNVERIFIED
- **Pre-plugin `window.process` shim** (`portify-rpgmv-shim.js`) preventing `SRD_TranslationEngine.js` boot crashes. UNVERIFIED
- **Mobile `.ogg`-only audio override** fixing audio 404s when PC exports omit `.m4a`. UNVERIFIED
- **Canonical `src=game` `PortifyTrace` Bridge:** Emits structured `v=1 src=game run=... seq=... op=push state=... symbol=...` traces via `@JavascriptInterface` (`Log.i("PortifyTrace", ...)`) and `console.log`, consumed by `portify trace --approve`. UNVERIFIED on device
- **Original Game Branding:** Replace `@string/app_name` and `@mipmap/ic_launcher` with the game's original title and icon at build time.

- **PortifyHealth Emitter (v3.11.0):** `portify-rpgmv-shim.js` emits the fail-closed heartbeat/PERF telemetry the Android verify lane requires (rAF frame ring, `frame_p99_ms` only after 30 frames, measured-or-omitted audio/video counters) through `PortifyBridge.health`. [test:v3.11.0-shim-health-emitter] real-device pilot: UNVERIFIED
- **Storage Bridge (v3.10.0):** NW.js `StorageManager` save/load redirected to native bridge/`localStorage` when `require('fs')` is absent; save failures throw. [test:v3.10.0-storage-bridge] real-device pilot: UNVERIFIED
- **Asset Transport Evidence (v3.11.0):** the intercept logs `PortifyAsset path=... status=... mime=... bytes=...` per served asset so scenario `assert_asset_transport` can prove the WebView transport served each required file on device. UNVERIFIED on device
