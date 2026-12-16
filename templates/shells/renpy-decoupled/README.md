# Ren'Py Decoupled Android Shell (`renpy-decoupled`)

Starter shell for **Ren'Py 8.x** Visual Novels targeting `android-arm64` (16 KB page aligned).

## Key Rules
1. Audit `game/` for x86-only native Python `.pyd`/`.so` wheels before porting.
2. Transcode high-bitrate VP9/4K `.webm` cutscenes to 720p H.264 `.mp4` in the PC Asset Cooker for smooth mobile decoding and <=2 GB RAM safety.
3. Preserve `saves/` across SAF re-imports and verify Shift-JIS/UTF-8 font glyph coverage with `portify loc verify` if localizing.
