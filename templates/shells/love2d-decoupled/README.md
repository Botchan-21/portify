# LÖVE (Love2D) Decoupled Android Shell (`love2d-decoupled`)

Starter shell for **LÖVE (Love2D 11.x)** games targeting `android-arm64` (16 KB page aligned).

## Key Rules
1. Lua game logic runs unmodified on `love-android` 11.5 (`arm64-v8a` built with NDK r28+).
2. Import the user's `.love` archive atomically via SAF into app-private storage (`filesDir/game.love`); never commit commercial `.love` packs into Git.
3. Map keyboard/mouse inputs via `controls.json` overlay or physical gamepad hooks (`love.gamepadpressed`).
