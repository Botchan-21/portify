# Porting Paths Playbook (`portify`)

Load this playbook during **Stage 1 (`doctor`)** and **Stage 2 (`port-plan.json`)** to choose the right porting path and document viable alternatives.

## The Nine Paths

### 1. `static-recomp` (Ahead-of-Time Binary Recompilation)
- **When to use:** Console binary (N64, PSP, PS2, Xbox 360) with an active static recompiler (`N64Recomp`, `PS2Recomp`, `XenonRecomp`, `Yakumo`).
- **Architecture:**
  - Use `.toml` maps for function boundaries, indirect jumps, data sections, and syscall hooks.
  - For Android `decoupled-shell`, split the native runtime (`lib<game>_runtime.so` inside the clean APK) from user-built recompiled game code (`lib<game>_code.so` inside a PC-built Game Pack ZIP loaded via `dlopen` with `GAME_ABI_VERSION` + SHA-256 verification).
  - Never commit ROMs, ISOs, decrypted `EBOOT`s, or recompiled game `.so` files.

### 2. `decomp-reimpl` (Decompilation or Clean-Room Native Engine)
- **When to use:** Matching/non-matching decomp or clean-room C/C++/Rust engine reimplementation that reads original disc/archive formats directly (e.g., `libultraship`, `DevilutionX`, `OpenMW`, `Tenchu Native`).
- **Architecture:** Decouple original assets into read-only VFS roots or `.otr`/`.o2r` archives; isolate all OS/GPU/input calls behind a single SDL3 PAL.

### 3. `engine-runtime-swap` (Target-Native Engine Player Shell)
- **When to use:** PC game built on a portable commercial/open engine (Godot 4, Unity Mono, RPG Maker MV/MZ, RPG Maker VX Ace / RGSS3) where you can supply a native Android engine runtime without rebuilding game logic from source.
- **Architecture:**
  - Bundle the clean target engine shell (or support a sandbox preview mode if proprietary Unity binaries must be supplied locally).
  - Stub PC-only SDKs using `references/stubbing-kit.md`.
  - Import user-owned `.pck`, `Game.rgss3a`, `Data/`, or ZIP archives atomically via SAF, transcoding incompatible S3TC textures if present.
  - **Unity 4/5 Packaging Reality:** `libunity.so` in legacy Unity 4/5 natively expects `assets/bin/Data/`. Separate **Git Repo Hygiene** (never commit copyrighted assets—always non-negotiable) from **Local APK Packaging**: for personal sideloads, building a **local `bundled-standalone` APK** (or using OBB / external data-path mount for `decoupled-shell`) is explicitly valid.
  - **Unity Version & Constraint Relaxation:** Unity `< 2017.4` has no `arm64-v8a` runtime; Unity `< 2022.3.56f1` lacks native 16 KB alignment. Present a `CONDITIONAL` Gate 1 choice: keep strict `arm64-v8a + 16 KB` (`embedded-emulator`) OR obtain explicit user approval to relax to `android-armv7-legacy` (32-bit, 4 KB, legacy devices only).
  - **DXBC/D3D9-Only Shader Check (Not Binary!):** Do **not** blindly mark DXBC/D3D9-only Unity games as `infeasible`. Evaluate whether the game is salvageable via **Unity Shader Fallback & Runtime Remapping** (`references/asset-shader-pipeline.md`) before falling back to `embedded-emulator`.

### 4. `engine-rebuild` (Engine Migration / Source Rebuild)
- **When to use:** Full source + assets are available (owned IP / open-source) and the original engine/SDK is obsolete or lacks `arm64-v8a` support.
- **Architecture:** Port core simulation logic first with deterministic unit/replay tests, then rebuild rendering, audio, and UI on the target engine.

### 5. `embedded-emulator` (Curated Emulator / Libretro Wrapper)
- **When to use:** `binary_only` game with no viable decomp, recomp, or runtime-swap path.
- **Architecture:** Bundle a clean emulator/libretro core with a per-game performance profile, pre-configured shader cache, custom launcher, and game-specific `controls.json` overlay (manual layout switcher when runtime hooks are unavailable).

### 6. `pivot-delta` (Chained Port from Existing `port-profile.json`)
- **When to use:** A verified port already exists (e.g., `Console -> PC`, pivoting to `Android`, or `Android -> PC`).
- **Architecture:**
  - Run `portify pivot --project <dir> --to <target>`.
  - Reuse all verified `agnostic` layers; only schedule work for `adapt`, `platform_specific`, and `unknown` layers.
  - Validate with the same deterministic replay test across both old and new targets.

### 7. `lazy-jit-hybrid` (Clean-Room On-Device Lazy JIT + Self-Build AOT Dual-Edition)
- **When to use:** PC Win32/x64 binary-only game with no portable engine source, targeting Android `arm64-v8a`. Eliminates the PC/Docker requirement of static-recomp.
- **Architecture:**
  - Ship ~4 MB clean-room APK shell (zero game code).
  - On-device runtime (Rust + Cranelift) compiles x86/x64 → ARM64 lazily into a persistent local code cache.
  - Optional Self-Build AOT with automatic fallback to lazy JIT on cache miss.
  - Cache keyed to game binary SHA-256 + runtime version; invalidate and re-JIT on mismatch (`lazy-jit-cache-invalidation`).
- **Doc:** `references/lazy-jit-and-direct-shim.md`.

### 8. `direct-isa-shim` (Same-ISA Native Execution + Syscall/GPU Replay)
- **When to use:** Same-ISA CPU (ARM64→ARM64 Switch/Switch 2 → Android; or x86-64→x86-64 PS4 → PC).
- **Architecture:**
  - Game machine code runs directly on host CPU.
  - Runtime provides loader (NSO/FSELF/SELF), syscall host, AOT shader translation (NVN/GNM → Vulkan).
  - Same-ISA extensions missing on host → AOT trampoline or lazy-JIT fallback (`cpu-isa-extension-sigill`).
- **Doc:** `references/lazy-jit-and-direct-shim.md`.

### 9. `hybrid-recomp-emu` (Static Recompiled CPU + Emulated Hardware Services)
- **When to use:** Complex consoles where only the CPU main core benefits from static recomp while peripherals (DMA, audio DSP, kernel, GPU) borrow an emulator core.
- **Architecture:**
  - Main CPU statically recompiled to native code; DMA/audio/kernel/GPU services from open-source emulator core (melonDS for DS, Azahar for 3DS).
  - Drastically faster time-to-boot than full static recomp.
- **Doc:** `references/console-static-recomp.md` §8 (multi-emulator parity), `references/lazy-jit-and-direct-shim.md`.

