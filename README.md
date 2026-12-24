# portify (v3.11.0)

**Gated, schema-validated AI Agent Skill and deterministic CLI pipeline for cross-platform game porting** — spanning Console → Android, Console → PC, PC → Android, and chained pivots (e.g., Console → PC → Android or Mobile → PC).

> **New in v3.11.0 — Runtime conformance & device truth:** declarative scenario runner (`verify --scenario`, hash-locked, per-step receipt) for import/input/save/video/asset-transport; device fingerprint + per-gate provenance (matrix 1.2; `playable_ok` needs BOOT+PERF on a physical device, legacy provenance = unknown); behavior gates derive video/audio expectations from plan/assets and watchdog `GATE_BYPASS` fails VIDEO; 16 KB claim fail-closed on a 4 KB AVD, dex-only APK labeled arm64-runtime-untested; rpgmv-webview shim emits the `PortifyHealth` telemetry its verify lane requires; template conformance with an own legal HTML5 fixture + digest-verified receipt import (headless pass labeled runtime-untested; AVD/physical UNMEASURED) and template claims lint; Win32 compat-layer class profile with PE import probe (d3d12 on Mali-G5x is a doctor-time Frontier blocker) and gfxinfo/log-fps PERF adapters (compat-layer PERF N/A without adapter = INCOMPLETE); doctor code-origin verdicts derive from the path registry; redacted `doctor --bundle`, validate min-version/gate-drift, local checkpoint requests. Breaking verdicts are deliberate. See `references/runtime-conformance.md`.
>
> **v3.10.1 — Container-index & boot honesty (patch):** `verify.container-index` required in headless (ZIP local/central/CRC, Godot sparsepck staleness, Ren'Py `.rpa`-in-APK refusal), headless Android without `--apk` is INCOMPLETE and labeled `PASSED (headless; boot untested)`, smoke-boot `--install --smoke` with engine crash classification, dialogue-scale localization chunks + coverage gate (schema 1.2, Ren'Py/Godot extractors), `portify patch` bundles, asset-risk VIDEO/PERF checklist. Breaking verdicts are deliberate; real-device pilots UNMEASURED. See `references/container-index.md`.
>
> **v3.10.0 — Field-proven enforcement:** localization declaration + shared gate in validate/verify/loc (signoff, passes, and per-pass context evidence required), RPGMV loc extractor with honest font metrics, doctor NW.js `require` scan + storage bridge, floating joystick template, state-aware ADB foreground guard, shell-only `publish-check`, version-drift warnings, and the DEP0190 Windows shim fix. Breaking verdicts: projects that passed through these gaps become INCOMPLETE/FAILED until declaration, signoff, and evidence exist. See `references/field-enforcement.md`.
>
> **Previously in v3.9.0 — Auditable tools and evidence:** pinned tool registry, T0/T1/T2 computed trust, optional REA adapter, Electron/.NET profiles, N64 preflight, and read-only MCP discovery. See `references/auditable-tools.md` and `references/evidence-trust.md`.
>
> **Previously in v3.8.0 — Bifrost device evidence:** `doctor --bifrost-report <device-report.json>` and `verify --bifrost-report <device-report.json> [--expect-gpu <substring>]` consume a Bifrost schema-v1 device report as GPU/driver evidence (extension delta, BC delta, capability classes in the receipt). Strict validation refuses unknown schemas and privacy fields; synthetic, stub-advertising, or GPU-mismatched reports are refused as verify evidence. A report never upgrades a verdict and weakens no gate. Playbook: `references/bifrost-report.md`.
>
> **Previously in v3.7.1 — Windows tool-shim fix:** `verify` no longer reports a false "APK signature verification failed" when the Android SDK provides apksigner only as `apksigner.bat`. Every resolved external tool (apksigner, zipalign, aapt2, llvm-objdump, glslangValidator, adb) now runs through `execToolSync`, which routes Windows `.cmd`/`.bat` shims through the shell — direct spawn of a `.bat` throws since Node 18.20 (CVE-2024-27980). Patch release; no verdicts change.
>
> **New in v3.7.0 — Input Honesty (doctor gets stricter):** doctor now identifies encrypted PlayStation PKG packages — bare, inside a ZIP (stored or deflated), or in a source directory — by magic and content ID, and an encrypted PKG without a license (`work.bin`/RIF/zRIF) or decrypted dump is `BLOCKED_PROVEN (missing_input)`, not a passing CONDITIONAL. A PKG with license material stays CONDITIONAL (presence checked, never validity). `doctor` without `--source` is capped at CONDITIONAL and can no longer report FEASIBLE on zero scanned input. Found by dogfooding a real PS Vita-to-Windows port attempt whose ZIP-wrapped PKG doctor called "unrecognized magic header".
>
> **New in v3.6.0 — Performance Gate (breaking, enforce by default):** the ninth matrix gate, PERF, checks median `frame_p99_ms` across gameplay heartbeats against a game x SoC-tier budget (`patterns/soc-tiers.json`, provisional numbers). `portify_pal.h` now emits frame-time telemetry via `portify_record_frame()`; ports on the old header fail verification until updated or a written `performance.not_applicable_reason` is declared. Legacy 1.0 matrices lose `playable_ok` until PERF passes (`portify migrate` adds PERF `not_run`). See `references/performance.md`.
>
> **New in v3.5.0 — Memory Health:** memory conflict detection with human supersede, staleness/health reporting, frame-diff and trace-diff oracles with locked tolerance/reference, and artifact schema migration that refuses newer schemas.
>
> **New in v3.4.0 — Proof (Ubuntu focus):** bubblewrap sandbox gate proven by the escape-test battery on Linux with backend version reporting, signed ledger checkpoints anchoring the experiment chain, deterministic governor fuzzing, and an end-to-end dogfood ladder. Windows/WSL2 gate proof remains pending a real machine; see `references/proof.md`.
>
> **New in v3.3.0 — Memory & Measurement:** promotion candidates from confirmed signed findings, three-tier cross-port memory with mandatory human approval and provenance, Frontier Bench guardrail scenarios, and budget calibration from real ledger data. See `references/memory.md` and `references/frontier-bench.md`.
>
> **New in v3.2.0 — Containment & Signed Verdicts:** sandbox isolation backends (WSL2 dedicated distro, Linux bubblewrap/userns) with a per-machine escape-test gate that unlocks L3+ frontier work only under valid evidence, a separate Ed25519 verifier whose private key lives outside the workspace, signed oracle verdicts and receipts, hidden checkpoint oracles, and `claims lint` checking document claims against receipts. See `references/sandbox-backends.md`.
>
> **New in v3.1.0 — Frontier Mode:**
> - **Path registry as single source of truth:** 13 path families + `pivot-delta` modifier in `patterns/path-registry.json`; `portify paths list|rank`; docs generated and drift-checked by selftest.
> - **Doctor v2 status model:** `FRONTIER` / `BLOCKED_PROVEN` (typed proof required) / `FRONTIER_EXHAUSTED` replace bare `infeasible`; blockers and ranked living routes in every doctor receipt.
> - **Frontier experiment cycle:** `portify frontier init|next|log|status|dossier` — append-only hash-chained ledger, prediction before result, anti-loop governor, per-level budgets, L3+ locked until the sandbox gate passes.
> - **Oracle integrity + containment:** `portify oracle add|lock|run|list` (hash-locked judges; `confirmed` only by locked verdict), `portify sandbox policy|audit` with an honest, unpassed gate.
>
> **New in v3.0.1:**
> - **Touch-First Input Paradigms & Pinch-to-Zoom:** `portify init --input-mode <direct-touch|trackpad-cursor|hybrid|virtual-gamepad|gesture-only>`, `viewport_zoom` (`1.0x`–`3.0x` pinch-to-zoom + 2-finger pan + inverse coordinate remap), `touch_gestures`, and drop-in templates ([`TouchZoomOverlay.kt`](./templates/controls/TouchZoomOverlay.kt), [`portify-touch-zoom.js`](./templates/controls/portify-touch-zoom.js)).
> - **Direct Import by Default, Cooker On-Demand:** `portify doctor` & `port-plan.json` emit `requires_cooker` (`false` by default for ready ZIP/web/RPGMV/Ren'Py; `true` for `.dds`, `.rar`/`.7z`/`.iso`, 4K+ textures, or PC-only shaders), `recipegame.json` is generated on-demand via `portify recipe`, and Android shells get standardized [`DirectZipImporter.kt`](./templates/shells/_shared/DirectZipImporter.kt).

> **New to `portify`?** Read the full step-by-step **[Tutorial & AI Agent Prompt Guide (`docs/TUTORIAL.md`)](./docs/TUTORIAL.md)**.

Inspired by the artifact-first verification philosophy of [`tt-a1i/archify`](https://github.com/tt-a1i/archify), `portify` separates **LLM architectural reasoning** (`SKILL.md` + progressive-disclosure playbooks) from **deterministic CLI verification** (`bin/portify.mjs` + JSON Schemas + cryptographic gate receipts + an offline single-file interactive HTML dashboard & touch-control simulator).

> **Legal Notice:** `portify` contains zero copyrighted game assets, ROMs, ISOs, decrypted executables, or proprietary engine runtimes. For commercial games, users must always supply their own legally acquired game files.

---

## Core Philosophy

1. **Gated Pipeline, Never Blind Editing:** An AI agent cannot advance from Phase `N` to Phase `N+1` without a passing machine-readable receipt from `portify verify` or `portify doctor`. `portify doctor` concludes `feasible`, `conditional`, **`frontier`** (no known route, impossibility not proven), or **`blocked_proven`** (typed proof required) — never a bare `infeasible`.
2. **One VFS, One PAL:** All OS quirks (surface recreation, case-insensitive path lookup, atomic saves, safe-area cutouts, thermal throttling) live in a single Platform Abstraction Layer (SDL3-first) and Virtual File System—never scattered across game code.
3. **Porting Paths (13 path families + 1 modifier):** Defined once in `patterns/path-registry.json`; run `portify paths list` for the registry view.
   - `static-recomp` — Ahead-of-time binary-to-C++ recompilation + split-ABI `dlopen` runtime
   - `decomp-reimpl` — Decompilation or native clean-room engine reimplementation
   - `engine-runtime-swap` — Swapping/wrapping the same engine runtime on the target (Godot, Unity Mono, RPG Maker MV/VX Ace) with SDK stubs & asset importers
   - `engine-rebuild` — Rebuilding or migrating assets/scripts on a target-capable engine
   - `embedded-emulator` — Curated emulator/libretro wrapper with per-game profiles & custom overlays
   - `lazy-jit-hybrid` — Clean-room on-device lazy JIT (x86/x64 → ARM64) + persistent code cache
   - `direct-isa-shim` — Same-ISA native execution + syscall host + AOT shader translation
   - `hybrid-recomp-emu` — Statically recompiled CPU + emulated hardware services
   - `compat-layer` — Wine + Box64/FEX-Emu + DXVK/VKD3D wrapped in one Android app (DRM-free titles)
   - `managed-vm-relocation` — Original managed runtime (JVM/CLR/Lua) on target + native-binding shims
   - `oracle-guided-reimpl` — Function-by-function reimplementation proven by differential testing against a reference build
   - `guest-os-virtualization` — Guest OS in a target VM, game inside it (frontier)
   - `remote-stream` — Game on the owner's PC, phone as streaming client (fallback + oracle reference frames)
   - Modifier: `pivot-delta` — Chained porting from an existing verified `port-profile.json`, composing with any family above
4. **Dual Output Packaging Modes:**
   - `decoupled-shell` — Clean APK shell / PC runner + SAF/file importer + integrity check (legal/clean-room default for commercial games)
   - `bundled-standalone` — Self-contained APK (`arm64-v8a`) or portable PC build for owned IP / open-source assets
5. **Verified Logic-to-Control UX:** AI proposes candidate game states, but only **runtime-verified state hooks** (`portify_push_state` / `portify_pop_state`) drive adaptive touch/desktop layouts defined in a shared `controls.json` tested inside the interactive HTML simulator.
6. **Multi-Lane Verification:** Deterministic checks across `headless` (16 KB page alignment, hardcoded `4096` scans, shader/symbol checks), `adb` (real device logcat/gfxinfo/screencap), `avd`, `pc`, and `parity` (reference emulator/visual diff).

---

## Repository Structure

```text
portify/
├── README.md                       # Overview & quickstart
├── SPEC.md                         # Complete technical specification
├── SKILL.md                        # Canonical Agent Skill entry point (progressive disclosure)
├── REFERENCES.md                   # Reference repositories & exact architectural mapping
├── package.json                    # Zero-dependency Node.js ESM CLI
├── AGENTS.md                       # Canonical multi-agent conventions (shared via CLAUDE.md & llms.txt)
├── CLAUDE.md                       # Claude Code entry point (@AGENTS.md)
├── llms.txt                        # Concise cold-start index for AI coding agents
├── bin/
│   └── portify.mjs                 # Deterministic CLI: init | doctor | runtime | validate | verify | shader-audit | cook | recipe | export-controls | visual | diverge | matrix | loc | patch-check | selftest | trace | pivot | re | report
├── scripts/
│   └── replay-corpus.mjs           # Deterministic corpus replay & offline HTML self-containment verifier
├── mcp/
│   └── portify-mcp.mjs             # Zero-dependency stdlib MCP server for Zed Assistant
├── lib/
│   ├── visual.mjs                  # Pure-Node PNG codec, Visual Sanity Classifier, 16x9 Block-Grid SSIM, First-Divergence Finder
│   ├── matrix.mjs                  # 9-Gate Verification Matrix (incl. PERF), PortifyHealth parser, Stub Debt Ledger, Failure Pattern matcher
│   ├── localization.mjs            # 3-Pass Localization deterministic validator (8 rules + pixel font metrics)
│   ├── recipe.mjs                  # Source-aware recipegame.json generator for portify-pack web converter
│   └── probes.mjs                  # Source-game probes: engine signatures, Unity/Godot/RGSS, APK/ABI ABI probes
├── patterns/
│   ├── path-registry.json        # Single source of truth: 13 path families + 1 modifier, axes & maturity
│   ├── failure-patterns.json       # Living Failure Pattern Library (Sol Trigger, Felvidek, DreadOut, Yosuga no Sora)
│   ├── mobile-gpu-quirks.json      # Android 17, Adreno, Mali, Xclipse, FUSE, statx & largeHeap quirks database
│   ├── runtime-registry.json       # PortMaster-inspired version-pinned engine runtime & shell matrix (v2.0.0)
│   └── soc-tiers.json              # 1 GB–8 GB SoC RAM/VRAM + provisional frame-time perf_budget tiers
├── schemas/
│   ├── port-plan.schema.json       # Multi-path strategy, dual-output packaging, milestones, cooker, streaming
│   ├── port-profile.schema.json    # Facts + evidence per layer, assumptions, pivot history
│   ├── controls.schema.json        # Action-based state stack, dp safe-area, TAK/FSM inspired
│   ├── checkpoints.schema.json     # Named visual & parity checkpoints with crop, masks, expects_motion
│   ├── matrix.schema.json          # 9-Gate Verification Matrix (BOOT..PERF, schema 1.2 provenance) + human_signoff
│   ├── localization.schema.json    # 3-Pass localization entries, pixel box metrics, glossary, SHA-256 staleness
│   ├── recipegame.schema.json      # Portable zero-asset conversion recipe for portify-pack browser PWA
│   └── receipt.schema.json         # Cryptographic gate receipts
├── references/                     # Modular playbooks loaded on demand
│   ├── paths.md                    # 13 path families + 1 modifier & selection matrix
│   ├── console-static-recomp.md    # 5-step black-screen diagnosis, VRAM RTT, TEXENV, PMF, Stub Debt, Parity
│   ├── lazy-streaming.md           # Fixed GPU budget LRU (no onTrimMemory), SPSC audio ring, video streaming
│   ├── localization-3pass.md       # 3-Pass localization workflow, VWF/FreeType, pixel box metrics, git hygiene
│   ├── asset-shader-pipeline.md    # Asset Cooker, ASTC/ETC2/KTX2, SPIR-V, audio/video
│   ├── lifecycle-pal-vfs.md        # SDL3 PAL, surface state machine, atomic saves, VFS, thermal
│   ├── performance.md              # PERF frame-time gate: telemetry, budgets, enforce modes, calibration
│   ├── logic-to-control.md         # Static+runtime tracing, verified hooks, anti-sticky-input
│   ├── stubbing-kit.md             # PC-to-Android SDK stubbing catalog (Godot, Unity, RGSS3, Mono)
│   └── testing-lanes.md            # Headless, ADB, AVD, Parity, 8-point pre-release torture tests
├── templates/
│   ├── HANDOFF.template.md         # 2-screen AI handoff with proven results & ruled-out list
│   └── MEMORY.template.md          # Curated project memory template
├── assets/
│   └── dashboard.template.html     # Offline single-file interactive HTML (4 tabs + Controls Simulator)
└── examples/
    └── demo-port/                  # Sample project demonstrating all schemas & dashboard output
```

---

## Quickstart

Requires **Node.js 20+** (zero external npm dependencies required for the core CLI).

```bash
# 1. Inspect the demo project with portify doctor
node ./bin/portify.mjs doctor --project ./examples/demo-port

# 2. Validate all JSON contracts (port-plan, port-profile, controls, receipts)
node ./bin/portify.mjs validate --project ./examples/demo-port

# 3. Run static/headless verification gates (16 KB page checks, hardcoded 4096 scan, controls hygiene)
node ./bin/portify.mjs verify --project ./examples/demo-port --lane headless

# 4. Generate the standalone interactive HTML dashboard & controls simulator
node ./bin/portify.mjs report --project ./examples/demo-port --out ./examples/demo-port/portify-dashboard.html

# 5. Initialize a new porting workspace
node ./bin/portify.mjs init --dir ./my-game-port --id my-game --from ps2 --to android-arm64 --path static-recomp

# 6. Generate a source-aware recipegame.json for the companion browser converter (portify-pack)
node ./bin/portify.mjs recipe --project ./my-game-port --source /path/to/original-game

# 7. Track reverse-engineering & recomp coverage (RE gate)
node ./bin/portify.mjs re init     --project ./my-game-port
node ./bin/portify.mjs re progress --project ./my-game-port
node ./bin/portify.mjs re check    --project ./my-game-port   # writes receipts/gate-re.json
```

### Editor Integration: Zed Tasks + MCP Server

`portify` includes zero-dependency editor integrations so gates never require opening a terminal.

**Zed Tasks** (`.zed/tasks.json`, run via `task: spawn`): `portify doctor`, `portify verify --lane headless`, `portify re init|progress|check`, `portify selftest`, `portify replay-corpus`. Output lands in the Task panel; CLI errors surface in the terminal.

**Zed Assistant MCP server** (`mcp/portify-mcp.mjs`, stdlib only, wired in `settings.json` under `context_servers.portify`). Exposed tools: `portify.doctor`, `portify.verify`, `portify.re`, `portify.tools_list`, `portify.tools_resolve`, `portify.evidence_list`, `portify.evidence_verify`, `portify.selftest`. Zed Assistant calls them over MCP and returns output + exit code to the chat.

### Companion Browser Converter (`portify-pack`)

For `decoupled-shell` ports, ship your clean APK/PortMaster shell alongside `recipegame.json` generated by `portify recipe`. End users convert their legally owned copy 100% locally in their phone or desktop browser (streaming ZIP64, offline RAR WASM, zero uploads) at:

- **Live Offline PWA:** **https://botchan-21.github.io/portify-pack/**
- **Repository:** [`Botchan-21/portify-pack`](https://github.com/Botchan-21/portify-pack)
- **1-Click Deep-Link:** `https://botchan-21.github.io/portify-pack/?recipe=<raw-url-to-recipegame.json>`

Open the generated `portify-dashboard.html` in any desktop or mobile browser to explore:
- **Tab 1 — Path & Packaging Explorer:** Compare all 13 path families + 1 modifier and `decoupled-shell` vs `bundled-standalone`.
- **Tab 2 — PAL & Pivot Delta Matrix:** Inspect layer portability (`agnostic`, `adapt`, `platform_specific`, `unknown`), assumptions, and dependencies.
- **Tab 3 — Interactive Controls Simulator:** Live drag-and-resize editor reading the exact `controls.json` schema, with 16:9 / 20:9 / Foldable + notch presets, automatic `<48 dp` / overlap / safe-area warnings, multi-touch Pointer Events testing, and one-click JSON export.
- **Tab 4 — Test Lanes & Gate Receipts:** Inspect verification receipts, SHA-256 hashes, and the 8-point Android torture test checklist.

---

## Reference Repositories & Architectural Attribution

`portify` synthesizes battle-tested patterns from open-source agent tooling, console recompilation/HLE frameworks, touch adaptation standards, and real-world cross-platform game ports. See [`REFERENCES.md`](./REFERENCES.md) for the complete breakdown.

| Reference Repository | Domain | How It Is Applied in `portify` |
| :--- | :--- | :--- |
| [`tt-a1i/archify`](https://github.com/tt-a1i/archify) | Agent Skill Architecture | Artifact-first JSON contracts, deterministic CLI validation, standalone interactive HTML output, cryptographic gate receipts |
| [`microsoft/xbox-game-streaming-tools`](https://github.com/microsoft/xbox-game-streaming-tools) (TAK) | Context-Aware Touch UX | `controls.json` state-driven layouts, action abstraction, dynamic visibility per verified game state |
| [`PortsMaster/gptokeyb2`](https://github.com/PortsMaster/gptokeyb2) & [`PortMaster`](https://portmaster.games) | Input FSM & Port Packaging | Finite State Machine input layers for PC ↔ Mobile/Handheld pivots and standardized port manifests |
| [`N64Recomp/N64Recomp`](https://github.com/N64Recomp/N64Recomp) & [`ran-j/PS2Recomp`](https://github.com/ran-j/PS2Recomp) | Static Recompilation | TOML function-map / indirect-jump / syscall-shim config workflow in the `static-recomp` path |
| [`Kenix3/libultraship`](https://github.com/Kenix3/libultraship) | HLE Runtime & Asset Decoupling | Clean separation of native runtime executable from user-supplied asset archives (`.otr`/`.o2r` pattern) |
| [`KhronosGroup/KTX-Software`](https://github.com/KhronosGroup/KTX-Software) | Texture Pipeline | KTX2 / UASTC multi-GPU texture cooking & runtime transcoding strategy |
| [`AirtestProject/Airtest`](https://github.com/AirtestProject/Airtest) & [`mobile-dev-inc/Maestro`](https://github.com/mobile-dev-inc/Maestro) | Automated Game Testing | Image-based assertions & ADB/AVD CI testing lanes for OpenGL/Vulkan games without native View trees |
| `Shipwright-Android`, `Zelda64Recomp-Android`, `Goemon64Recomp-Android`, `lf2-port` | Android Porting Shell Patterns | SAF ZIP/ROM import flows, on-device touch layout editors, Vulkan Android wrappers, GitHub Releases update checks |
| [`diasurgical/DevilutionX`](https://github.com/diasurgical/DevilutionX) & `OpenMW-Android` | PC-to-Mobile Input & Rendering | Decoupled touch layout vs renderer, direct-touch menu/inventory handling, radial action bars |
| Battle-tested personal porting patterns (`Botchan-21` ecosystem) | Multi-Engine Android Ports | `engine-runtime-swap` path (Godot, Unity Mono, RPG Maker MV/RGSS3), Split-ABI `dlopen` recomp packs, `StubPatcher` (`dnlib`/C11/Ruby), DXBC-only shader gate, `HANDOFF.md` + `ruled-out list` discipline |

---

## Security & Trust Model (Honest Boundaries)

- **Zero-Dependency Validation vs JSON Schemas:** `schemas/*.schema.json` serve as the canonical contract specifications for IDE/tooling validation; `portify validate` enforces them via fast, zero-dependency structural checks in `bin/portify.mjs`.
- **Receipt Digests & `--signoff`:** Unkeyed SHA-256 digests in `receipts/*.json` detect accidental edits and stale commits — they are **not** cryptographic signatures against an agent that has write access to the workspace. For authoritative release claims, re-run `portify verify` in CI, and reserve `portify matrix --signoff` strictly for real human playtesters.
- **Local Loopback VFS Isolation:** `templates/shells/rpgmv-webview/LoopbackVfsServer.kt` requires a per-launch 128-bit `SecureRandom` path token so other local Android apps cannot read game files from `127.0.0.1`.

---

## License

MIT License. See [`LICENSE`](./LICENSE).

## Field-proven enforcement (3.10.0)

Standards a real end-to-end RPG Maker MV port proved were unenforced
are now gates: `port-plan.json` must declare localization
(translated with languages, or not_applicable with a reason), and
`validate`/`verify`/`loc verify` share one gate requiring
deterministic rules, all 3 passes, named human signoff, and per-pass
context evidence (self-declared and auditable, not cryptographic).
`portify loc extract --engine rpgmv` builds entries from the user's
own copy with font metrics read from the bundled font when parseable
(estimated otherwise, and receipts say so). Doctor flags NW.js
`require('fs')` storage patterns; the RPGMV shim ships a storage
bridge. A floating joystick template, a state-aware ADB foreground
guard (`--force-device` recorded), shell-only `publish-check`, and
tool-version drift warnings complete the release. Real pilots for
the bridge/joystick/extractor remain `UNMEASURED`.

## Auditable tools and evidence (3.9.0)

`portify tools list|resolve|preflight|run` exposes the pinned registry in
`patterns/tool-registry.json`; `portify evidence import|import-rea|verify|list|show`
imports and verifies hash-bound bundles. Portify computes T0/T1/T2 trust:
imported evidence caps at T1, runner-executed pinned tools can reach T2 for
the specific prerequisite checked, and forged/stale/tampered evidence is T0.
REA 7.2.0 is an optional adapter with catalog-drift downgrade; Portify never
downloads tools silently and `npx -y` is not a T2 path. Electron/.NET profiles
and N64Recomp preflight name unknowns without BETA/STABLE claims. MCP tool and
evidence discovery is read-only. See `references/auditable-tools.md` and
`references/evidence-trust.md`.
