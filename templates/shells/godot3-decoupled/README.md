# Godot 3.x Decoupled Android Shell (`godot3-decoupled`)

Starter shell for **Godot 3.x** (`GDPC` v1) PC games ported via `engine-runtime-swap` to `android-arm64` (16 KB page aligned).

## Key Rules (PortMaster + Android 16 KB Hardened)
1. **Never pair a Godot 3.x `.pck` with `godot4-decoupled`** — GDScript bytecode and GLES2/GLES3 shader formats are incompatible across major versions.
2. Build the Godot 3.6 `arm64-v8a` Android export template with **NDK r28+** (`-Wl,-z,max-page-size=16384`) and verify via `portify verify --lane headless --apk <app.apk>`.
3. Reuse `SafPackImporter.kt` from `godot4-decoupled` for atomic SAF `.pck` staging with save preservation (`user://` under `filesDir`).
4. Strip `INTERNET` / `ACCESS_NETWORK_STATE` for offline-by-design clean shells, and stub PC-only GDNative plugins (`GodotSteam`) with compliant offline-Steam no-ops.
