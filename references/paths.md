# Porting Paths Playbook (`portify`)

Load this playbook during **Stage 1 (`doctor`)** and **Stage 2 (`port-plan.json`)** to choose the right porting path and document viable alternatives.

## The Paths (13 path families + 1 modifier)

`patterns/path-registry.json` is the single source of truth for path ids, axes, and maturity. The generated table at the end of this file mirrors the registry; `portify selftest` fails if they drift. `pivot-delta` (section 6) is a work-mode modifier that composes with a family, not an execution strategy by itself.

**Maturity vs integration (v3.12.0).** `maturity` (`planned|experimental|beta|stable|frontier`) describes Portify's own evidence, never upstream popularity; `integration` (`catalogued|preflight|runnable|integrated|pilot-verified`) describes how far Portify wiring goes. Each registry entry carries a `maturity_basis` stating what evidence exists and what remains UNMEASURED. `beta`/`stable` and `pilot-verified` are registry errors without `pilot_evidence` naming a recorded real pilot — no path carries them yet. The pre-3.12.0 `proven` path labels and `production` platform labels in `patterns/recomp-ecosystem.json` were retired for exactly that reason: catalogued upstream work is not a Portify pilot. Ranking follows integration depth, not the maturity label.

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
- **When to use:** An engine-specific, target-native player is compatible with the game's data, engine version, scripting ABI, plugins, and license. Godot and RPG Maker have distinct data/runtime workflows; Unity Mono is conditional and must not be assumed to work from a packaged PC build.
- **Architecture:**
  - Use the matching official engine/editor and target modules only when the user has the project/source and rights to build; installing an editor alone does not convert a retail PC player.
  - A locally supplied target-native player is accepted only after its exact game/engine compatibility and licensing are established; do not redistribute proprietary Unity binaries.
  - Stub PC-only SDKs using `references/stubbing-kit.md`.
  - Import user-owned `.pck`, `Game.rgss3a`, `Data/`, or ZIP archives atomically via SAF, transcoding incompatible S3TC textures if present.
  - **Unity 4/5 Packaging Reality:** When a rights-cleared project can produce a compatible legacy Android player, `libunity.so` expects `assets/bin/Data/`; any bundled APK/OBB packaging is local-only and must not commit game assets or proprietary engine files.
  - **Unity Version & Constraint Relaxation:** Apply Android ABI/page-size constraints only to a verified target player built with the matching Unity version. A PC executable or editor version is not evidence of a compatible Android runtime; present `CONDITIONAL` routing until the target player and device constraints are proven.
  - **DXBC/D3D9-Only Shader Check (Not Binary!):** Do **not** blindly mark DXBC/D3D9-only Unity games as blocked. DXBC-only shaders are a blocker with a known resolution (translation/remapping), not a proof of impossibility. Evaluate whether the game is salvageable via **Unity Shader Fallback & Runtime Remapping** (`references/asset-shader-pipeline.md`) before falling back to `embedded-emulator`.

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


### 10. `compat-layer` (Wine + Box64/FEX + DXVK/VKD3D)
- **When to use:** DRM-free PC x86/x64 binary where the existing translation ecosystem reaches playable faster than a clean-room runtime.
- **Architecture:** Wine + Box64 or FEX-Emu dynamic binary translation + DXVK/VKD3D + Turnip driver, wrapped in one Android application with a per-game container profile.
- **Cautions:** Containers can reach 20-40 GB per game; DRM and anti-cheat titles are out of scope. Verify the license and source availability of every bundled component before shipping — do not bundle a component whose release source cannot be identified.

### 11. `managed-vm-relocation` (Original Managed Runtime + Native-Binding Shims)
- **When to use:** Game logic runs on a portable managed runtime (JVM, CLR, Lua) and only its native bindings block the target.
- **Architecture:** Ship a target build of the managed runtime, then shim window, GL, and input bindings (for example LWJGL with GL4ES and GLFW stubs, as in PojavLauncher/Amethyst for Minecraft Java).
- **Difference from `engine-runtime-swap`:** The VM moves, not the engine; there is no same-engine target build to swap in.

### 12. `oracle-guided-reimpl` (Differentially Proven Reimplementation)
- **When to use:** No decompilation exists, but the original game runs on a reference emulator or original hardware that can act as an oracle.
- **Architecture:** Reimplement function by function; each function is proven behaviorally equivalent by differential testing (`portify diverge`, `parity`, `trace`) against the reference. Byte-exact matching is explicitly not required.
- **Difference from `decomp-reimpl`:** Equivalence is behavioral and oracle-verified per function, not structural.

### 13. `guest-os-virtualization` (Guest OS in a Target VM) — frontier
- **When to use:** Experiment only. A guest OS (for example Debian via Android AVF) runs in a VM on the target and the game runs inside it.
- **Architecture:** Depends on a usable VM backend and a guest GPU acceleration path on the specific device; support is fragmented today, so this family carries maturity `frontier` in the registry and must not be promised as a delivery path.

### 14. `remote-stream` (Owner-PC Streaming Fallback)
- **When to use:** No local path is viable yet, or a reference-frame source is needed for visual/parity oracles.
- **Architecture:** The game runs on the owner's PC (Moonlight, Steam Link, or equivalent) and the phone is a streaming client with touch/gamepad mapping.
- **Honesty rule:** This is not a port. Reports must label it `remote-stream` and never claim local execution or `PLAYABLE_OK` for the target device from streamed frames alone.

<!-- BEGIN GENERATED: path-registry (scripts/generate-path-docs.mjs) -->

Registry: `patterns/path-registry.json` — **13 path families + 1 modifier**. Regenerate with `node scripts/generate-path-docs.mjs`; do not edit this table by hand.

| Path | Kind | Maturity | Integration | Execution | Services | Provenance |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `static-recomp` | family | experimental | runnable | aot-translate | hle-reimplemented | binary-only |
| `decomp-reimpl` | family | experimental | preflight | source-rebuild | native-new | decomp-available |
| `engine-runtime-swap` | family | experimental | integrated | same-engine-runtime | stub-shim | binary-only |
| `engine-rebuild` | family | experimental | preflight | source-rebuild | native-new | source-available |
| `embedded-emulator` | family | experimental | catalogued | interpreted-emulated | lle-emulated-core | binary-only |
| `lazy-jit-hybrid` | family | experimental | catalogued | lazy-jit | api-translation | binary-only |
| `direct-isa-shim` | family | experimental | catalogued | native-same-isa | stub-shim | binary-only |
| `hybrid-recomp-emu` | family | experimental | catalogued | aot-translate | lle-emulated-core | binary-only |
| `compat-layer` | family | experimental | preflight | dynarec-translate | api-translation | binary-only |
| `managed-vm-relocation` | family | experimental | preflight | managed-vm | stub-shim | binary-only |
| `oracle-guided-reimpl` | family | experimental | integrated | behavioral-reimplementation | native-new | clean-room |
| `guest-os-virtualization` | family | frontier | catalogued | guest-os-vm | host-provided | binary-only |
| `remote-stream` | family | experimental | catalogued | remote-host | host-provided | binary-only |
| `pivot-delta` | modifier | experimental | integrated | source-rebuild | native-new | source-available |

<!-- END GENERATED: path-registry -->
