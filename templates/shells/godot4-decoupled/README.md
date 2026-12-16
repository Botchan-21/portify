# Starter Shell Template — Godot 4 Decoupled Loader (`godot4-decoupled`)

Minimal, 16 KB-aligned, offline-by-design Android `arm64-v8a` starter shell for `engine-runtime-swap` Godot 4 ports.

## Built-In Patterns
- **Dedicated `:godot` Process:** Subclass `GodotActivity` in a dedicated `:godot` process to launch user-supplied `.pck` or `.exe` (`GDPC`) archives cleanly.
- **Atomic SAF ZIP/PCK Importer (`SafPackImporter.kt`):** Streams via Android SAF, blocks zip-slip (`../`) and PowerShell `\` entries, computes SHA-256, and swaps atomically without wiping user saves.
- **Clean-Room C11 `GodotSteam` Stub (`godotsteam_stub.c`):** Minimal GDExtension stub skeleton so desktop Steam-enabled Godot games boot offline on Android.
- **Original Game Branding:** Replace `@string/app_name` and `@mipmap/ic_launcher` with the game's original title and icon at build time.
