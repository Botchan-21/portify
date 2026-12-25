# portify Technical Specification (v3.12.0)

`portify` is designed as a **gated porting pipeline**: verify feasibility first, establish one Virtual File System (VFS) and one Platform Abstraction Layer (PAL), cook heavy assets on PC, and prove every engineering claim with deterministic tests and receipts.

**Primary Android distribution target:** Sideloaded `arm64-v8a` APK (as of December 16, 2026), with an explicit user-approved **`android-armv7-legacy`** (32-bit, 4 KB) constraint-relaxation option for legacy engines lacking 64-bit runtimes (e.g., Unity 4 / early Unity 5).

---

## 0. Distribution & Core Architecture Decisions

- **No Google Play Store distribution.** AAB, Play Asset Delivery (PAD), split packs, and Play Store binary size caps are excluded from `port-plan.json`. Default Android output is a sideloaded **`arm64-v8a` APK** (`android-sideload-apk-arm64`).
- **Explicit Constraint Relaxation (`android-armv7-legacy`):** For a verified, rights-cleared target build, when a strict `arm64-v8a + 16 KB` constraint blocks the best-performing native path (for example, an older Unity target toolchain has no compatible `arm64-v8a` player), `portify doctor` outputs **`CONDITIONAL`** rather than silently breaking rules or blindly forcing a heavy emulator. A packaged PC build or editor download alone does not qualify. At Gate 1, the user explicitly chooses:
  - **Option A (Strict):** Keep `arm64-v8a + 16 KB` → fall back to `embedded-emulator`.
  - **Option B (Explicit Relaxation):** Approve `android-armv7-legacy` (`android-sideload-apk-armv7-legacy`, 4 KB page size, incompatible with 64-bit-only and 16 KB-only devices) → unlock `engine-runtime-swap`.
- **Git Repo Hygiene vs. Local APK Packaging:** Keeping proprietary game assets and engine binaries out of Git repositories is **always non-negotiable**. For a rights-cleared project that can produce a compatible legacy Unity 4/5 target player, whose `libunity.so` expects `assets/bin/Data/`, a **local `bundled-standalone` APK** may be built on the user's own machine for personal sideloading (never committed or redistributed), alongside `decoupled-shell`. This does not make a retail PC build portable or grant rights to redistribute Unity files.
- **Two Output Packaging Modes:**

| Aspect | `decoupled-shell` | `bundled-standalone` |
| :--- | :--- | :--- |
| **Android Output** | Lightweight APK shell + SAF asset importer | Single self-contained APK containing assets |
| **PC Output** | Native runner + local game-folder detector | Portable folder, AppImage, or installer |
| **Asset Access** | Import via Android SAF, verify integrity, cook/stage to app storage | `AAssetManager`, stored uncompressed in APK |
| **Best For** | Commercial games (user supplies legally owned files) | Owned IP, open-source assets, or private personal builds |

### Critical Engineering Rules for Packaging
1. **Uncompressed APK `mmap` alignment:** Assets inside an APK do **not** require 4 KB alignment to be `mmap`'d. Obtain the offset via `AAsset_openFileDescriptor64`, round the offset down to `sysconf(_SC_PAGESIZE)`, and add the remainder delta to the mapped pointer.
2. **SAF URIs vs Paths:** Android SAF returns content URIs, not filesystem paths. A file descriptor can be passed to native code (`detachFd()` → `fdopen()`), but for archives containing thousands of small files, atomic one-time extraction/copy into app-private storage is far more practical.
3. **Multi-GB APK Caution:** APKs several gigabytes in size risk installation failures and expensive updates. Always test on target hardware; prefer `decoupled-shell` for large asset payloads.
4. **Mode Switching Is Not a Single Flag:** Importer flows, asset integrity validation, save preservation during re-import, and update paths each require dedicated verification tests.
5. **ZIP Entry Hygiene:** Validate imported archives against zip-slip (`../`) **and** Windows PowerShell backslash entry names (`\`), rejecting or normalizing unsafe paths before extraction.
6. **Original Game Branding (APK Name & Icon):** Output APKs **must** display the original game's title (`packaging.app_name` → `res/values/strings.xml`) and the original game's icon (`packaging.icon_source` → adaptive/mipmap launcher icons extracted from the game's original assets/executable at build time). Never ship generic placeholders such as `"Android App"`, `"Unity Player"`, or the default green Android robot icon. For public `decoupled-shell` repositories, generate/stage the original icon locally during the build pipeline rather than committing copyrighted artwork into git.

### Mandatory 16 KB Page Size Verification
This is a **device compatibility requirement**, not merely a Play Store rule. Android NDK r28+ aligns to 16 KB by default.

```bash
# For NDK r27 and earlier, add linker flag:
# -Wl,-z,max-page-size=16384

llvm-objdump -p libgame.so | grep LOAD    # Must report align 2**14
zipalign -v -c -P 16 4 game.apk           # Must report "Verification successful"
adb shell getconf PAGE_SIZE               # Target 16 KB device/emulator: 16384
```

- Audit **every `.so`**, including third-party prebuilts.
- Scan source code for hardcoded `4096` assumptions in custom allocators, JITs, and `mmap` calls.

### Android Developer Verification Context (Indonesia & Global)
Since September 30, 2026, Indonesia entered the first phase of Android developer verification (covering participating stores; direct APK sideloading is not yet blocked, with broader global expansion planned for 2027).
- Unregistered builds remain installable via ADB or advanced sideload flows.
- Limited-distribution hobbyist accounts exist without ID/fee (device limits vary; verify current official terms when registering).
- **Lock `packageName` and the release signing key from day one and back up the keystore.** Losing the signing key breaks in-place upgrades and endangers user saves.

---

## 1. Porting Paths (13 path families + 1 modifier)

`patterns/path-registry.json` is the single source of truth for path ids, axes, and maturity; this section mirrors it and `portify selftest` fails on drift. A real port is usually a composition (for example recompiled CPU plus emulated services), recorded in `port-plan.json` as `selected_path` (primary family) plus the optional `path_composition` object. `pivot-delta` is a work-mode modifier, not an execution strategy.

1. **`static-recomp`** — Binary-to-C++ ahead-of-time recompilation (e.g., N64Recomp, PS2Recomp, PSP Recomp) paired with a split-ABI runtime (`lib<game>_runtime.so` in APK shell + user-built `lib<game>_code.so` loaded via `dlopen` with explicit `GAME_ABI_VERSION` and SHA-256 validation).
2. **`decomp-reimpl`** — Matching/non-matching decompilation or clean-room native engine reimplementation (C/C++/Rust) reading original disc/archive formats directly.
3. **`engine-runtime-swap`** — Running compatible game data on a target-native build of the **same engine runtime** (Godot 4 `.pck`/`GDPC`, RPG Maker MV shell, RGSS3 `mkxp-z`), replacing PC-only SDKs (Steamworks, Win32 P/Invoke) with clean stubs. Unity Mono is conditional: a packaged PC player plus an editor download does not produce a target build; require a rights-cleared project and matching target modules or a separately proven compatible player.
4. **`engine-rebuild`** — Migrating or rebuilding game logic and assets on a modern cross-platform engine.
5. **`embedded-emulator`** — Curated emulator / libretro core wrapper with per-game performance configs, shader caches, and custom touch/controller overlays.
6. **`lazy-jit-hybrid`** — Clean-room on-device lazy JIT (x86/x64 → ARM64) into a persistent code cache, with optional self-build AOT.
7. **`direct-isa-shim`** — Same-ISA native execution with a syscall host and AOT shader translation.
8. **`hybrid-recomp-emu`** — Statically recompiled main CPU plus emulated hardware services (DMA, audio DSP, kernel, GPU).
9. **`compat-layer`** — Existing translation ecosystem wrapped in one Android app: Wine + Box64/FEX-Emu + DXVK/VKD3D + Turnip. Fastest route to playable for DRM-free PC binaries; verify license and source availability of every component before shipping.
10. **`managed-vm-relocation`** — Run the original managed runtime (JVM, CLR, Lua) on the target and shim its native bindings (window, GL, input).
11. **`oracle-guided-reimpl`** — Reimplement function by function, proving behavioral equivalence by differential testing against the original game on a reference emulator. Byte-exactness is not required.
12. **`guest-os-virtualization`** — Run a guest OS in a VM on the target (for example Debian via Android AVF), then the game inside it. Maturity: `frontier`.
13. **`remote-stream`** — The game runs on the owner's PC and the phone is a streaming client. Not a port; a playable fallback and a reference-frame source for oracles.

Modifier: **`pivot-delta`** — Chained porting from an already-verified `port-profile.json` (e.g., `Console → PC → Android` or `Android → PC`), reusing proven `agnostic` layers and isolating only target deltas. Composes with any family above.

---

## 2. Asset, Texture, and Shader Pipeline

`portify` includes an **Asset Cooker** contract. Heavy transcoding belongs on PC during build/packaging; the phone only imports, verifies, and extracts (unless running a resumable on-device fallback).

| Packaging Mode | Where Cooking Happens |
| :--- | :--- |
| `bundled-standalone` | On PC during APK build |
| `decoupled-shell` (recommended) | PC companion pack builder creates an Android-ready asset pack from user's files, imported on phone |
| `decoupled-shell` (no-PC fallback) | Incremental, resumable first-boot cooking on phone (safe against interruption) |

### Texture Transcoding Baseline
Mobile GPUs generally do not support BC1–BC7 (S3TC/BPTC). ETC2 is mandatory on OpenGL ES 3.0; ASTC is widespread but **must be queried at runtime**.

| Source Format | Primary Target | Fallback |
| :--- | :--- | :--- |
| BC1 (RGB / 1-bit alpha) | ASTC 6x6 | ETC2 RGB8 / RGB8A1 |
| BC2, BC3 | ASTC 6x6 or 5x5 | ETC2 RGBA8 |
| BC4, BC5 (masks, normals) | ASTC 4x4 or 5x5 | EAC R11 / RG11 |
| BC6H (HDR) | ASTC HDR (if supported) | RGBA16F |
| BC7 | ASTC 4x4 | ETC2 RGBA8 |
| UI & Pixel Art | Uncompressed RGBA8 | — |

- These block sizes are starting points—always validate visually.
- Transcoding BC → ASTC is double-lossy; prefer original uncompressed source assets when available.
- Preserve sRGB flags, mipmaps, and premultiplied alpha.
- For a single universal pack across heterogeneous GPUs, use **KTX2 with UASTC** transcoded at load time via `KTX-Software`.

### Shader Pipeline
```text
HLSL source  -> DXC     -> SPIR-V -> Vulkan (direct)
                                  -> SPIRV-Cross -> GLSL ES 3.x
GLSL desktop -> glslang -> SPIR-V -> (same targets)
Console bytecode / microcode      -> platform-specific translator
```

- **DXBC-Only Blocker Check:** If a PC Unity/DX game ships only compiled DXBC shaders with no source/SPIR-V/GLSL, `portify doctor` must flag this immediately as a critical blocker.
- Pick **one graphics backend first**: GLES 3.0 is simpler for legacy titles; Vulkan is preferred for modern renderers.
- Safe GLES 3.0 minimum assumptions: **16 KB UBO per block** and **16 fragment texture units**.
- Default to `highp` for positions, large UVs, and depth. Drop to `mediump` only for colors, and A/B test on both **Mali** and **Adreno**.
- **Pipeline Caching:** Use `VkPipelineCache` (Vulkan) or `glGetProgramBinary` (GLES). Key the cache by `(GPU model, driver version, shader version)` and invalidate on mismatch. Record pipeline states during test runs and pre-warm during loading screens to eliminate shader compilation stutter.

### Audio & Video
- Music → Vorbis or Opus; short SFX → PCM or ADPCM; video → H.264 for hardware decoding.
- **Loop points must be preserved as explicit metadata.**

### Cooker Integrity Contract
- Every cooked artifact records `{ source_hash, cooker_version, target_profile }`. Rebuild only changed entries.
- Write extracted/cooked files to `.tmp` and atomically `rename()` so interrupted runs never leave corrupt caches.
- Check available disk space before starting.

---

## 3. Lifecycle, Filesystem, and Hardware (PAL + VFS)

All OS quirks are isolated inside the **PAL** (SDL3 recommended) and **VFS**, never leaked into game logic.

### Surface Recreation State Machine
`onPause` and surface destruction are **separate events** on Android:

```text
RUNNING    -> PAUSED     : freeze simulation & audio, trigger atomic auto-save
PAUSED     -> NO_SURFACE : release swapchain + surface; keep CPU-side assets alive
NO_SURFACE -> PAUSED     : recreate surface; if GPU context lost, re-upload GPU resources
PAUSED     -> RUNNING    : reset delta time (prevent physics spike), resume audio
```

- **Vulkan:** Handle `VK_ERROR_OUT_OF_DATE_KHR` and `VK_ERROR_SURFACE_LOST_KHR`.
- **GLES:** Handle `EGL_CONTEXT_LOST`; retain enough CPU metadata/data to recreate textures, buffers, and framebuffers.
- **Atomic Saves:** Background processes can be killed at any moment. Write to `.tmp`, call `fsync()`, then `rename()`.
- **No UI Thread Blocking:** Never run asset import, cooking, or heavy loading on the Android UI thread (prevents ANR).

### Virtual File System (VFS)
- Build a lowercase path index at startup using `/` separators.
- **Fail the build** on case collisions (e.g., `Hero.PNG` and `hero.png`).
- Separate roots for `assets` (read-only), `saves`, `config`, and `cache` (cache is disposable; saves are preserved across ZIP re-imports and APK updates).
- Validate archive paths strictly against path traversal (`../`).

### Display, Aspect Ratio, and Thermal Management
- Query `DisplayCutout` and window insets: pin HUD and touch controls to the **safe area**, while the 3D/2D game world may render full-bleed.
- Support `16:9` through `21:9` plus near-square foldables. Decide per game: expand horizontal FOV or letterbox/pillarbox.
- Set `android:appCategory="game"` and handle dynamic window resize events.
- Monitor thermal state via `AThermal` (API 30+) or ADPF. Scale **render resolution first** (`100% → 85% → 70%`), then **FPS** (`60 → 40 → 30`), with hysteresis to prevent oscillation.
- Decouple fixed-timestep physics from render FPS; patch frame-tied legacy game loops.
- Optional **Auto Device Profiling** (`Build.SOC_MODEL`, RAM, CPU cores, refresh rate, Vulkan driver) to pick sensible first-run defaults.

### Mandatory 8-Point Pre-Release Torture Checklist
- [ ] Lock and unlock screen 20 consecutive times
- [ ] Switch apps during loading and while saving
- [ ] Incoming phone call / notification during active gameplay
- [ ] Hot-plug and unplug Bluetooth gamepad and headset
- [ ] Enable Android Developer Option *"Don't keep activities"*
- [ ] Kill process via `adb shell am kill` and verify save integrity
- [ ] Play 30 minutes continuously while logging FPS and thermal state (SOAK evidence; the automated PERF gate proves sampled frame-time against the tier budget, not 30 minutes of thermal stability — see `references/performance.md`)
- [ ] Test on at least one **Adreno**, one **Mali**, and one **16 KB page-size** device/emulator

---

## 4. `port-profile.json` for Chained Pivots

- **`port-profile.json`** records **verified facts with evidence**.
- **`port-plan.json`** records **proposed strategy and milestones**.
- Reuse percentages are **never hand-estimated**; they are computed from audited layer statuses against the new target.

### Layer Portability States
| Status | Meaning During Pivot |
| :--- | :--- |
| `agnostic` | Reusable directly once replay/unit tests pass on the new target |
| `adapt` | Interface stays stable; backend implementation is adapted |
| `platform_specific` | Must be rewritten for the new target |
| `unknown` | Must be audited before planning |

### `portify pivot` Workflow
1. Validate schema and compare `baseline.repo_commit` against `HEAD`. If the repo moved, mark prior evidence as **stale**.
2. Diff recorded assumptions (endianness, pointer width, alignment, graphics API, VFS, input) against the new target.
3. Emit a per-layer **delta report** with risks and concrete work items.
4. Run the same deterministic replay test on both old and new targets.
5. Append the new port entry to `ports[]` history (never overwrite prior history).

---

## 5. Logic-to-Control Pipeline & HTML Simulator

AI may propose candidate game states, but **only runtime-verified hooks may drive control layouts**. Function or variable names alone are never accepted as proof.

| Stage | Method | Output |
| :--- | :--- | :--- |
| 1. Static Analysis | Inspect state enums, state machines, input polling, menu entry points | Candidate states |
| 2. Runtime Trace | Log candidate transitions while playing each game mode | Real runtime correlation |
| 3. Human Confirmation | Match logged events with actual on-screen states | Verified state table |
| 4. Explicit Hook | Call `portify_push_state(PF_*)` / `portify_pop_state(PF_*)` at transitions | Source of truth |

- States form a **stack** (`gameplay → inventory → confirm_dialog`). Unknown states fall back to a safe generic layout. For `binary_only` ports without hooks, expose a manual layout switcher.
- **`controls.json`** defines abstract `actions` (never raw hardware buttons) and `dp` coordinates relative to the safe area, plus optional `desktop_bindings` for bidirectional (`PC ↔ Mobile`) parity.
- Supported control types: `stick`, `dpad`, `button`, `drag-zone`, `direct-touch`, and `radial`, plus per-state `canvas_touch_enabled` toggle.
- **APK Runtime Input Rules:**
  1. Lock each pointer ID to one control until pointer-up.
  2. Release all active inputs on state transitions (prevents stuck buttons).
  3. Automatically hide touch overlays when a physical gamepad is active.
- **Single-File HTML Simulator:** Reads the exact same `controls.json`, offers `16:9` / `20:9` / `foldable` + notch presets, game screenshot background upload, state switcher, drag-and-resize editing, automatic `<48 dp` / overlap / safe-area warnings, multi-touch testing via Pointer Events, and direct JSON export.

---

## 6. Phased Gated Execution Order

Start with a small open-source game lacking an Android port. Every phase must produce a passing receipt before proceeding:

1. **Phase 1 (`doctor`):** Feasibility report with `blockers[]` and `ranked_paths[]`. *Gate:* Builds cleanly on PC, or declares `frontier` (no known route, not proven impossible — load `references/frontier.md`) or `blocked_proven` (typed proof required: `legal`, `missing_input`, or `physical`). A bare `infeasible` is a legacy value and is never emitted.
2. **Phase 2 (`PAL + VFS`):** Platform layer & VFS ready. *Gate:* Main menu boots on Android.
3. **Phase 3 (`Renderer`):** Shaders & textures ported. *Gate:* One playable level renders accurately on both Adreno and Mali **and** meets its tier frame-time budget (PERF gate: median `frame_p99_ms` across gameplay heartbeats within budget, enforce by default since v3.6.0).
4. **Phase 4 (`Lifecycle + Save`):** Surface state machine & atomic saves. *Gate:* All 8 torture tests pass.
5. **Phase 5 (`Cooker + Importer`):** Deterministic asset pipeline. *Gate:* Repeated imports produce identical SHA-256 manifests.
6. **Phase 6 (`Controls + Simulator`):** Verified state hooks & touch layout. *Gate:* Game is completable via touch controls.
7. **Phase 7 (`Profile + Pivot`):** Extract `port-profile.json` and validate pivot to a second target.

## Field-proven enforcement (3.10.0)

- **Localization gate:** `port-plan.json` declares `localization`
  (translated + languages, or not_applicable + written reason; no
  declaration = INCOMPLETE). `validate`, `verify` (all lanes), and
  `loc verify` share `lib/loc-gate.mjs`, recomputed from the current
  `localization.json`: `loc.declaration`, `loc.deterministic-rules`,
  `loc.passes-complete`, `loc.human-signoff`,
  `loc.context-separation` are required. Schema 1.1 adds per-pass
  `pass_evidence`; missing evidence is INCOMPLETE, violating evidence
  fails. `context_id` is self-declared. `portify migrate` upgrades
  1.0 and never invents evidence.
- **Extractor:** `portify loc extract --engine rpgmv` reads
  Translations tables, event text, database fields, and System
  terms; all passes start pending. Font glyph widths are read from
  the bundled TTF/OTF/WOFF1 when parseable
  (`metrics_source: "font-file"`), otherwise estimated and labeled.
- **RPGMV traps:** doctor pattern-scans plugins/managers for NW.js
  `require` (`doctor.rpgmv-nwjs-require`, false positives/negatives
  possible); the shim storage bridge redirects StorageManager to
  WebView storage when `require` is unavailable and save failures
  throw. `portify paths traps --engine "RPG Maker MV"` lists the
  catalog.
- **Controls:** floating joystick template with deadzone/sector
  hysteresis, pointerId lock, and state-change survival;
  `release_all_on_state_change` releases buttons only.
- **Device lane:** intrusive ADB actions check the foreground app;
  another app in front stops INCOMPLETE with no input sent.
  `--force-device` bypasses and is recorded. `logcat -c` runs only
  with `--launch`.
- **Publishing:** `portify publish-check` staging gate (commercial
  assets, original text, screenshots/derived trees, secrets,
  .gitignore, README own-copy statement, recipegame answer).
  Check/report only; never pushes.
- **Drift/encoding:** gate summaries print the Portify version;
  `tool.version-drift` warns when the previous receipt came from
  another version. Text writers use explicit UTF-8 (no BOM); do not
  write project documents through PowerShell strings without
  explicit encoding — that is where `$(...)` placeholders and
  mojibake come from.
- **DEP0190:** Windows `.bat`/`.cmd` shims run as one fully quoted
  command string, no args array with `shell: true`. `%VAR%` in a
  path can still be expanded by cmd.exe.
- **Honest limits:** storage bridge, joystick, and extractor real
  pilots are `UNMEASURED`; synthetic fixtures prove contracts only.
  No new matrix gate; no BETA/STABLE claim without a real pilot.

## Auditable tools and evidence (3.9.0)

`portify tools list|resolve|preflight|run` exposes the pinned registry in
`patterns/tool-registry.json`; `portify evidence import|import-rea|verify|list|show`
imports and verifies hash-bound bundles. Portify computes T0/T1/T2 trust:
imported evidence caps at T1, runner-executed pinned tools can reach T2 for
the specific prerequisite checked, and forged/stale/tampered evidence is T0.
REA 7.2.0 is an optional adapter with catalog-drift downgrade; Portify never
downloads tools silently and `npx -y` is not a T2 path. Electron/.NET profiles
and N64Recomp preflight name unknowns without BETA/STABLE claims. N64Recomp has
an experimental local codegen adapter (`tools run --tool n64recomp`) that
hashes its mode inputs and generated C output; trust is capped at T1 because
the installed binary is not tied to the pinned source commit. Code generation
does not claim a compiled runtime or playable port. MCP evidence discovery is
read-only. PS2Recomp also has experimental codegen and heuristic-analyzer
adapters. Analyzer output must pass bounded TOML path and same-ELF checks;
the upstream Ghidra exporter remains a manual GUI step with a versioned CSV
import contract, function-range checks, and recorded ELF/map hashes (that
route does not prove which ELF Ghidra analyzed), while the headless Ghidra
adapter exports the same CSV shape from a throwaway project with the input
hash bound in its receipt and a completeness sentinel. Review heuristic
configs; generated C++ is not a runtime or playable-port claim. DolRecomp
also has experimental GameCube/Wii DOL, REL single/batch, and Wii U RPX
codegen with separate CPU-profile capabilities and recursive output
inventories; disc extraction and LLVM paths remain unwired. XenonAnalyse/
XenonRecomp (Xbox 360) are wired with output validation against upstream
exit-0 usage traps. Adapter trust is capped at T1 and that ceiling is
enforced downstream: a T1 or failed run cannot be promoted to T2 through an
evidence bundle, and the generic tool runner is T1-capped. See
`references/auditable-tools.md` and `references/evidence-trust.md`.
