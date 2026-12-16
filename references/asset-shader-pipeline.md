# Asset, Texture, and Shader Pipeline Playbook

Load this playbook during **Phase 3 (Renderer)** and **Phase 5 (Cooker & Importer)**.

## 1. Asset Cooker Architecture
Perform heavy transcoding on **PC** whenever possible; keep the Android device focused on importing, verifying, and extracting.
- `bundled-standalone`: Cook on PC during APK build.
- `decoupled-shell` (recommended): Ship a PC companion pack builder (`build_game_pack.py` / `convert_game_data.py`) that outputs a verified Android-ready ZIP/pack.
- `decoupled-shell` (no-PC fallback): Incremental, resumable on-device first-boot cooking with atomic `.tmp -> rename` writes.

Every cooked output must record `{ source_hash, cooker_version, target_profile }`. Check free disk space before cooking or extracting.

## 2. Texture Transcoding Matrix
Mobile GPUs generally do not support BC1–BC7 (S3TC/BPTC). ETC2 is mandatory on GLES 3.0; ASTC is widespread but **must be queried at runtime**.

| Source | Primary Mobile Target | Fallback |
| :--- | :--- | :--- |
| BC1 (RGB / 1-bit alpha) | ASTC 6x6 | ETC2 RGB8 / RGB8A1 |
| BC2, BC3 | ASTC 6x6 or 5x5 | ETC2 RGBA8 |
| BC4, BC5 (mask, normal) | ASTC 4x4 or 5x5 | EAC R11 / RG11 |
| BC6H (HDR) | ASTC HDR (if supported) | RGBA16F |
| BC7 | ASTC 4x4 | ETC2 RGBA8 |
| UI & Pixel Art | RGBA8 uncompressed | — |

- Prefer original uncompressed assets to avoid double-lossy BC → ASTC transcoding.
- Preserve sRGB flags, mipmaps, and premultiplied alpha.
- Use **KTX2 + UASTC** (`KTX-Software`) when shipping a single universal texture pack across heterogeneous GPUs.

## 3. Shader Translation & Caching
```text
HLSL source  -> DXC     -> SPIR-V -> Vulkan (direct)
                                  -> SPIRV-Cross -> GLSL ES 3.x
GLSL desktop -> glslang -> SPIR-V -> (same targets)
Console microcode/bytecode        -> platform-specific translator
```

- Pick **one backend first**: GLES 3.0 (simpler for legacy titles) or Vulkan (preferred for modern renderers).
- Safe GLES 3.0 floor: **16 KB UBO per block** and **16 fragment texture units**.
- Precision: Default `highp` for positions, large UVs, and depth. Drop to `mediump` only for colors after visual A/B verification on **both Mali and Adreno**.
- Cache pipelines with `VkPipelineCache` or `glGetProgramBinary`, keyed by `(GPU model, driver version, shader version)`. Pre-warm recorded pipelines on loading screens.

## 4. Audio & Video
- Music → Vorbis or Opus (preserve loop points in metadata).
- Short SFX → PCM or ADPCM.
- Video → H.264 for Android hardware decoding.
