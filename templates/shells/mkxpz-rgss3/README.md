# Starter Shell Template — RPG Maker VX Ace / RGSS3 (`mkxpz-rgss3`)

Minimal, 16 KB-aligned starter configuration for `engine-runtime-swap` RGSS3 ports powered by `mkxp-z` on Android `arm64-v8a`.

## Built-In Patterns
- **Zero-Extraction `Game.rgss3a` Support:** `mkxp-z` reads RGSSAD v3 archives natively.
- **CC0 `win32_wrap.rb` Preload Stub:** Neutralizes `Win32API.new(...)` calls (e.g., Steam achievements, Windows keyboard/window title hooks) before game scripts execute.
- **Save Preservation:** Preserve `Save*.rvdata2` and `Config.rvdata2` whenever the user re-imports a game ZIP.
- **Original Game Branding:** Replace `@string/app_name` and `@mipmap/ic_launcher` with the game's original title and icon at build time.
