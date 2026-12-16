# GameMaker VM Bytecode Runner Shell (`gamemaker-runner`)

Starter shell for **GameMaker Studio (VM bytecode `FORM/GEN8` with non-empty `CODE` chunk)** games, inspired by [`JohnnyonFlame/gmloader-next`](https://github.com/JohnnyonFlame/gmloader-next) and [`PortsMaster/PortMaster-New`](https://github.com/PortsMaster/PortMaster-New).

## Pre-Flight Requirements
1. Confirm `portify doctor --source <game-dir>` reports **`GameMaker (VM / BC...)`** — YYC native C++ AOT builds (`CODE` empty) cannot run on VM runners.
2. Never bundle copyrighted `data.win` / `game.droid` / `game.unx` files in Git; import legally owned game data via SAF (Android) or `gamedata/` (Linux ARM64).
3. **Runtime Shader Dump & Hot-Override (`gmloader-next` pattern):**
   - Set `PORTIFY_DUMP_SHADERS=1` (or `GMLOADER_DUMP_SHADERS=1`) during device testing to dump failing or slow Scribble/custom GLSL shaders by SHA-256 into `shader_dump/`.
   - Audit dumped shaders with `portify shader-audit --dir <shader_dump>` and place fixed shaders into `shader_overrides/` without repacking the game archive.
