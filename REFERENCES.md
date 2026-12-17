# Reference Repositories & Architectural Attribution

`portify` does not invent game porting practices from scratch. Every schema, verification gate, and playbook in this repository synthesizes proven engineering patterns from open-source tools and real-world cross-platform game ports.

> **Audit Note:** External third-party repositories listed below are referenced for architectural patterns and public documentation. Always audit upstream licenses and code directly before vendoring any code into a downstream port.

---

## 1. Agent Skill Architecture & Interactive Artifacts

### [`tt-a1i/archify`](https://github.com/tt-a1i/archify)
- **What we learned:** Separating LLM reasoning (`SKILL.md` + typed JSON candidate specification) from deterministic local CLI execution (`validate`, `deliver`, browser/real checks, and cryptographic `finalize` receipts) eliminates flaky AI outputs.
- **How it is applied in `portify`:**
  - `SKILL.md` enforces progressive disclosure and artifact-first contracts (`port-plan.json`, `port-profile.json`, `controls.json`).
  - `bin/portify.mjs` acts as the independent deterministic validator and receipt generator (`receipts/*.json` with SHA-256 digests).
  - `assets/dashboard.template.html` compiles all JSON contracts into a single offline-ready interactive HTML artifact.

---

## 2. Logic-to-Control & Context-Aware Input UX

### [`microsoft/xbox-game-streaming-tools`](https://github.com/microsoft/xbox-game-streaming-tools) (Touch Adaptation Kit / TAK)
- **What we learned:** TAK's `context.json` + `layout.json` (v4.0) schema binds live game-state variables (`enableReload`, `isInventoryOpen`, `currentWeaponMode`) directly to touch control visibility and layouts rather than forcing a static virtual gamepad.
- **How it is applied in `portify`:**
  - `schemas/controls.schema.json` separates abstract `actions[]` from per-state control definitions (`states.<stateName>[]`), driven by explicit runtime hooks (`portify_push_state` / `portify_pop_state`).
  - The HTML simulator (`assets/dashboard.template.html`) lets developers switch game states live and validate layout ergonomics (`>=48 dp`, overlap, safe area) before writing native UI code.

### [`PortsMaster/gptokeyb2`](https://github.com/PortsMaster/gptokeyb2) & [`PortMaster`](https://portmaster.games)
- **What we learned:** `gptokeyb2` uses Finite State Machine (FSM) input configurations to dynamically switch control layers (Gamepad ↔ Mouse/Keyboard), and PortMaster standardizes port metadata (`port.json`) and multi-architecture launch scripts.
- **How it is applied in `portify`:**
  - Bidirectional `desktop_bindings` + touch states in `controls.json` support both `PC → Mobile` and `Mobile → PC` pivots.
  - Standardized manifest & launcher packaging concepts inform the `embedded-emulator` and `decoupled-shell` paths.

### [`diasurgical/DevilutionX`](https://github.com/diasurgical/DevilutionX) & `OpenMW-Android`
- **What we learned:** Decoupling touch layout configuration from the graphics renderer, supporting direct-touch interaction for isometric/RPG menus and inventory, and providing radial/hotkey bars for complex PC titles.
- **How it is applied in `portify`:**
  - `controls.schema.json` supports `direct-touch`, `drag-zone`, `radial`, and `canvas_touch_enabled` per state, preventing clunky virtual D-pad navigation in mouse-driven menus.

---

## 3. Static Recompilation, HLE Runtimes & Asset Pipelines

### [`N64Recomp/N64Recomp`](https://github.com/N64Recomp/N64Recomp), [`hedge-dev/XenonRecomp`](https://github.com/hedge-dev/XenonRecomp), & [`ran-j/PS2Recomp`](https://github.com/ran-j/PS2Recomp)
- **What we learned:** Ahead-of-time binary-to-C++ recompilation relies on disciplined `.toml` configuration maps (function boundaries, indirect jumps, data sections, syscall shims) rather than magic one-click conversion.
- **How it is applied in `portify`:**
  - `references/paths.md` codifies the `static-recomp` workflow around config maps, runtime shims, and split-ABI native libraries.

### [`Kenix3/libultraship`](https://github.com/Kenix3/libultraship)
- **What we learned:** Clean-room HLE runtime abstraction (modern Vulkan/GLES/DX/Metal rendering + SDL input/audio) combined with strict **asset decoupling** (`.otr`/`.o2r` archives) separates executable code from copyrighted assets and enables multi-platform portability.
- **How it is applied in `portify`:**
  - Directly shapes `decoupled-shell` packaging and the VFS root separation (`assets`, `saves`, `config`, `cache`) in `SPEC.md`.

### [`KhronosGroup/KTX-Software`](https://github.com/KhronosGroup/KTX-Software)
- **What we learned:** KTX2 containers with UASTC allow shipping one high-quality universal texture pack that transcodes at load time to the host GPU's optimal format (ASTC, ETC2, or BC7).
- **How it is applied in `portify`:**
  - Forms the universal-pack recommendation inside `references/asset-shader-pipeline.md`.

---

## 4. Android Porting Shells, SAF Importers & Community Ports

### `Shipwright-Android`, `Zelda64Recomp-Android`, `Goemon64Recomp-Android`, & `lf2-port`
- **What we learned:**
  - `Shipwright-Android`: Clean ROM import and asset extraction UX on Android.
  - `Zelda64Recomp-Android`: Touch layout presets and in-app drag/resize control editing.
  - `Goemon64Recomp-Android`: Vulkan rendering on Android paired with file-picker asset import.
  - `lf2-port`: Android SAF import workflows and optional GitHub Releases update checks.
- **How it is applied in `portify`:**
  - Embedded in `references/lifecycle-pal-vfs.md`, `references/logic-to-control.md`, and the priority feature matrix in `SPEC.md`.

---

## 5. Multi-Engine Field Patterns (`Botchan-21` Porting Ecosystem)

Insights distilled from nine real-world Android `arm64-v8a` ports spanning PSP, PS2, PS1, Godot 4, Unity Mono (5.5 & 2022.3), RPG Maker MV, and RPG Maker VX Ace (RGSS3):

1. **`engine-runtime-swap` as a First-Class Path:** Five of the nine ports succeeded by pairing a target-native build of the game's original engine runtime with clean PC-SDK stubs and an atomic SAF ZIP importer rather than rebuilding from source.
2. **Split-ABI `dlopen` Recomp Architecture (`persona2-psp-android`, `persona1-psp-android`):** Keeping the APK shell 100% clean (`libp2_runtime.so` + SDL3 Vulkan + 16 KB alignment) while loading user-built recompiled game code (`lib*_game.so`) via `dlopen` gated by an explicit `GAME_ABI_VERSION` and SHA-256 manifest, plus auto device profiling (`Build.SOC_MODEL`) and `Full`/`Dialog` touch presets.
3. **Gated `HANDOFF.md` + `ruled-out list` Discipline (`mister-mosquito-port`, `kios-adventure-port`):** Structured Gate 0/1/2 progression and explicit *proven results* vs *ruled-out hypotheses* prevent AI coding agents from repeating failed debugging loops across sessions (`templates/HANDOFF.template.md`).
4. **PC-to-Android SDK Stubbing Kit (`Laceys-Flash-Games-Android`, `kios-adventure-port`, `blacksouls2-android`, `needy-streamer-android`):** Standardized C11 GDExtension Steam stubs (Godot), C# `dnlib` IL patchers (Unity Mono), Ruby `win32_wrap.rb` preloads (RGSS3), and `libmono-native` file I/O save redirection (`references/stubbing-kit.md`).
5. **Real-World Blocker Checks in `portify doctor`:** Early detection of DXBC-only compiled Unity shaders, S3TC/DXT textures inside `.pck`/`.assets` packs, 32-bit-only engine modules / TEXTREL, and Windows PowerShell backslash ZIP entries (`Coffin-Android`).

---

## 6. Automated Game Testing & Visual Parity

### [`AirtestProject/Airtest`](https://github.com/AirtestProject/Airtest) (+ `Poco`), [`mobile-dev-inc/Maestro`](https://github.com/mobile-dev-inc/Maestro), & OpenCV/SSIM Parity
- **What we learned:** OpenGL/Vulkan games do not expose standard Android View trees. Automated testing requires ADB input/capture (`adb exec-out screencap -p`), image template matching (`Airtest`), declarative CI emulator flows (`Maestro` / `android-emulator-runner`), and SSIM/pixel-diff parity checks against golden reference frames.
- **How it is applied in `portify`:**
  - Defines the 5 testing lanes (`headless`, `adb`, `avd`, `pc`, `parity`) in `references/testing-lanes.md` and `bin/portify.mjs verify`.

---

## 7. Commit-Log Field Research (`v0.7.0` — 9-Repo Deep Study)

Deep forensic commit-history analysis across 9 production porting & agent-tooling repositories directly shaped `v0.7.0`:

| Repository | Key Commit-Log Lessons | Applied in `portify` |
| --- | --- | --- |
| [`KIexster/god-of-war-recomp`](https://github.com/KIexster/god-of-war-recomp) | Topic-scoped ordered `patches/*.patch` on a pinned upstream commit, Clang PGO (`+9%–34%` FPS), auto-generated status map, zero-allowlist regression rule | `portify patch-check`, `patches` schema, `references/console-static-recomp.md`, Layer Coverage Heatmap |
| [`luisxl15/GOD-OF-WAR-HD-COLLECTION-ANDROID-PORT`](https://github.com/luisxl15/GOD-OF-WAR-HD-COLLECTION-ANDROID-PORT) | Android 17 `libvkshim.so` + translucent window, Mali/Xclipse render-pass + 3-image FIFO, Adreno 1-write-per-binding & vertex attribute promotion, FUSE shader pack, Choreographer clock, Driver Auto-Rollback, CRLF `.tsv` trap | `patterns/mobile-gpu-quirks.json`, `doctor.crlf-data-tables`, `doctor.android17-libvulkan`, PAL & static-recomp playbooks |
| [`RanggaCasper/Black-Android`](https://github.com/RanggaCasper/Black-Android), [`ShaolinMonks-Android`](https://github.com/RanggaCasper/ShaolinMonks-Android), [`MostWanted-Android`](https://github.com/RanggaCasper/MostWanted-Android) | Reusable Android Host (`Black-Android`), 10s Hang Watchdog, Tombstone Harvester, Rolling 10-Copy Save Backups, 384 MB non-BC GPU texture cap, pointer lift-loss isolation, `StorageManager` SD card volumes, Release native in Debug APK, Dual-source gyro | `host_base` schema, `lost_lift_isolation` & `gyro_mode`, PAL hardening in `references/lifecycle-pal-vfs.md` |
| [`OverkillLabs3/SoS-PS5`](https://github.com/OverkillLabs3/SoS-PS5) | `PROCMAP_QUERY` ioctl, hardware-quirk input remapping (DualSense mic blow → button), env-gated diagnostic dumps | `hardware_quirk_mappings` in `controls.schema.json`, env-gated diagnostics rule |
| [`rafaelvcaetano/melonDS-android`](https://github.com/rafaelvcaetano/melonDS-android) | `requestUnbufferedDispatch()` low-latency touch, removing `android:largeHeap="true"`, bounded parallel ROM I/O, external frontend Intents | `doctor.manifest-largeheap`, unbuffered touch & frontend Intent guidance |
| [`moritz-wundke/Boost-for-Android`](https://github.com/moritz-wundke/Boost-for-Android) | Android 10 `statx` syscall `seccomp` `SIGSYS` crash, NDK × library CI matrix | `doctor.android10-statx` probe |
| [`tt-a1i/archify`](https://github.com/tt-a1i/archify) | `scripts/replay-corpus.mjs` deterministic replay, verified one-turn repair hints, offline Light-DOM HTML gate, `AGENTS.md`/`CLAUDE.md`/`llms.txt` | `scripts/replay-corpus.mjs`, `repair_hint` in CLI receipts, offline HTML test, root multi-agent entry points |

---

## 8. Porting Success-Rate Architecture (`v2.0.0` — `PortMaster-New` & `gmloader-next` Deep Synthesis)

| Reference Repository | Key Architectural Patterns | Applied in `portify` v2.0.0 |
| :--- | :--- | :--- |
| [`PortsMaster/PortMaster-New`](https://github.com/PortsMaster/PortMaster-New) | Exact point-release runtime matrix (`runtimes/runtimes.json`), `DT_NEEDED` delta & host-library anti-poisoning (`AGENTS.md`), upfront SteamStub/DRM triage & honest offline-Steam stubbing, 1–8 GB SoC hardware tiering, LF-only minimal scripts & exFAT-safe `bind_directories`, `4:3` / `1:1` handheld viewports | `patterns/runtime-registry.json`, `patterns/soc-tiers.json`, `portify runtime match`, `auditElfDependencyClosure()`, `inspectPeDetails()` PE DRM probe, `portify cook`, `portify export-controls --format gptokeyb2`, `templates/shells/linux-arm64-portmaster`, 6 new starter shells, 4:3/1:1 simulator presets |
| [`JohnnyonFlame/gmloader-next`](https://github.com/JohnnyonFlame/gmloader-next) | GameMaker `FORM/GEN8` VM-vs-YYC bytecode disambiguation, Android `arm64` ELF thunking on Linux ARM64, `GMLOADER_DUMP_SHADERS` + `shader_dir` content-addressed hot-override loop | `inspectGameMakerArchive()`, `templates/shells/gamemaker-runner`, `PORTIFY_DUMP_SHADERS` + `portify_record_shader_event()` in `portify_pal.h`, `portify shader-audit`, ABI bridge advisory in `computeFeasibilityScores()` |

---

## 9. 135-Repository Research Synthesis (`v3.0.0` — Generational Recomp Ecosystem)

Deep study of 135 public porting repositories across 25+ platforms (8-bit through Switch 2, PS4, PC Steam, iOS, SHIELD, ARM32 Android) directly shaped `v3.0.0`. Key architectural attribution:

| Research Cluster | Repositories | Patterns Applied in `portify` v3.0.0 |
| :--- | :--- | :--- |
| **New porting paths** | `zwaetschge/resident-evil-2-android`, `far-cry-3-android`, `assassins-creed-android` (lazy JIT); `EddizEge/AnkaNative`, `igawa6/peanuts-native`, `gabew100/GR2port-android` (direct shim); `dguillot-gh/phantom-tracks`, `jhounson77/PokemonX-RecompAndroid` (hybrid) | `selected_path` enum `lazy-jit-hybrid`, `direct-isa-shim`, `hybrid-recomp-emu`; `references/lazy-jit-and-direct-shim.md` |
| **Generational recompilers** | `N64Recomp`, `XenonRecomp`/`ReXGlue`, `ps3recomp`, `DolRecomp`/`RecompCore`, `PSXRecomp`, `PortableKit`, `segagenesisrecomp`, `gbarecomp`, `ndsrecomp`/`Hexlith` | `patterns/recomp-ecosystem.json` (20+ platforms: ISA, binary formats, GPU backends, reference emulators, maturity) |
| **ARM32→ARM64 revival** | `luisxl15/METAL-GEAR-SOLID-2...`, `RedMemories/ModernCombat3Revived`, `Tralalerotralala-png/Castlevania-GoS-Android` | `doctor.arm32-to-arm64-revival`, `doctor.apk-abi` (armeabi-v7a-only detection), failure pattern `arm32-snapdragon8-elite-install-block` |
| **Zero-PC BYOR + dump pinning** | `ZeldaWWHDRecomp`, `EmblemDS`/`3comp`, `AM2R-Autopatcher-Android` | `source_identity` schema block (`title_id`/`region`/`revision`/`expected_hashes`/`required_branch_or_update`), `verify` manifest check, `templates/shells/android-recomp-byor/` |
| **Dual-screen & collapse UX** | `peanuts-native`, `Bloodborne-Android`, `EmblemDS`, `3DNewLand`, `albs`, `BanjoRecomp-Android` | `controls.schema.json` `display_modes` (single-screen collapse, dual-screen `secondary_screen_widgets`), `widescreen_hud_anchor`, `hold_to_aim`, `gyro_toggle_chord`; AYN Thor dashboard preset |
| **Mobile GPU/thermal stack** | `libadrenotools`/Turnip matrix, `new-marais-recomp-android` (ADPF), `ModernCombat3Revived` (legacy GPU spoof) | `graphics.driver_selector` (`adrenotools-turnip`), `patterns/mobile-gpu-quirks.json` Adreno/Mali/ADPF/spoofing entries, `graphics.upscaler` (`fsr3`/`gsr2`/`lsfg`/`mako-fg`) |
| **Zero-copy containers** | `lego-marvel-ps3-android-obb`, `GT4-revisited` | `packaging.zero_copy_container` (`obb`/`iso-direct`/`saf-stream`), failure pattern `zero-copy-obb-fuse-stall` |
| **Multi-game collections** | `AladdinCollection`, `nimbus-recompilation-project`, `3comp`, `megarocket` | `collection`/`shared_runtime` schema block (per-game `save_isolation_root`) |
| **AI RE workspace & coverage** | `akeem000-ship-it/re-skill`, `HarvestMoonSnesDecomp`, `ac3-decomp`, `ModernCombat3Revived` | `commands/re.mjs` (`portify re init|progress|check`), `schemas/recomp-progress.schema.json`, `templates/re/REVERSE.template.md`, `templates/re/labels.template.csv` |
| **Multi-emulator parity** | `sunset-port`, `AfterBurner2-Recomp` (MAME), `megarocket` (DOS), Dolphin/PCSX2/melonDS/Azahar | `references/console-static-recomp.md` §8 parity matrix, `verify`/`diverge` emulator adapter presets |
| **WebAssembly target** | `akmw40`, `psz-decomp`, `alphaville` | `target_platform` enum `web-wasm` (+ `ios-arm64`) |
| **CPU ISA extension traps** | `GR2port-android` (SSE4a/AVX2/BMI1 AOT trampoline) | failure pattern `cpu-isa-extension-sigill`, `direct-isa-shim` guidance |

