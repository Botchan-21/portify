# FNA / MonoGame / XNA Starter Shell (`fna-monogame-sdl3`)

Starter shell for **XNA 4 / FNA / MonoGame** C# titles targeting `android-arm64` and `linux-arm64`.

## Architecture (PortMaster + SDL3 PAL)
1. Replace Windows XNA assemblies with open-source **FNA (`FNA.dll`)** backed by native `arm64-v8a` **FNA3D** (Vulkan/GLES3), **FAudio**, and **SDL3**.
2. Audit all `[DllImport]` native P/Invoke references (`steam_api64`, `CSteamworks`, `Win32`) and stub with compliant offline-Steam no-ops (`SteamAPI_Init() -> false`).
3. **Memory Budgeting:** Many PC FNA/MonoGame games ship 4K uncompressed sprite atlases and large WAV banks. Run `portify doctor --source <dir>` and `portify cook` to clamp textures for Tier 1–3 SoCs (`<= 2048px`) and verify zero missing `DT_NEEDED` dependencies via `portify verify --lane headless`.
