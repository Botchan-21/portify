<p align="center">
  <img src="assets/logo.png" alt="Portify logo" width="160">
</p>

# portify (v3.12.1)

**Gated, schema-validated AI Agent Skill and deterministic CLI pipeline for cross-platform game porting** — spanning Console → Android, Console → PC, PC → Android, and chained pivots (e.g., Console → PC → Android or Mobile → PC).

> **New in v3.12.1 — Pilot-debt closure (patch):** every 3.12.0 toolchain adapter now has a recorded real-tool homebrew pilot in `metrics/pilot-3.12.1.json` (11/11 capabilities MEASURED at L2, per-capability ledger references enforced by registry validation; maturity stays `experimental`, integration becomes `pilot-verified` only where every scoped capability is measured). DolRecomp GC/Wii DOL + REL + Wii U RPX on lawful homebrew (Wii `<TITLEID>_generated` layout proven; REL input self-built, title ID operator-declared, and the adapter now hash-binds `database/titles.txt`); N64Recomp ELF + symbols+ROM on self-written MIT homebrew; XenonAnalyse/XenonRecomp on a self-built unencrypted XEX (third-party candidates were encrypted and were not decrypted; 573 unrecognized instructions recorded); PS2Recomp + `ps2_analyzer` + Ghidra headless on PS2Grid.elf against its symtab oracle (408/525 recompiled, 117 stubs; official Ghidra 12.2 + JDK 25, not a build of the pinned dev commit). Three adapter bugs the pilots exposed are fixed with regression tests: Ghidra project-directory creation, duplicate function-name disambiguation (`name@0xADDR`), and `ghidra_output = ""` treated as absent. A PS2 vertical slice adds L3 host-build-with-stubs and L4-smoke chain evidence (`lib/recomp-chain.mjs` computes the defensible level; frame was a magenta placeholder, so parity and PERF stay UNMEASURED and nothing here is a boot/playable claim).

> **v3.12.0 — Toolchain adapters & maturity honesty:** auditable codegen adapters for N64Recomp (ELF vs symbols+ROM), PS2Recomp + `ps2_analyzer` fallback + versioned Ghidra CSV function-map import, DolRecomp GameCube/Wii DOL + REL single/batch + early Wii U RPX, XenonRecomp/XenonAnalyse (Xbox 360), and Ghidra headless function export, each with platform-specific input/output contracts verified from upstream source at the pinned commits, hash-bound tool-run receipts, and output inventory — generated C/C++ is explicitly not a runtime, boot, parity, or playable claim, and upstream exit-0 usage traps / silent Wii title-database fallback fail instead of passing. Engine setup guides plus route profiles (`portify runtime profile`: unity-mono/il2cpp, unreal-4/5, gamemaker-yyc, unknown-pc) resolve source-project vs packaged-PC verdicts with exact-version and read-only editor discovery; Portify never downloads tools or accepts licenses. `portify init` asks the localization question on a TTY (yes/no/later) and `--localization later` now records an explicit `deferred` declaration that stays INCOMPLETE, distinct from undeclared. Maturity labels were corrected to evidence: path `proven` and platform `production` are retired, `maturity` (planned|experimental|beta|stable|frontier) is split from `integration` (catalogued|preflight|runnable|integrated|pilot-verified) with a `maturity_basis` per entry, and beta/stable/pilot-verified are registry errors without recorded `pilot_evidence`. A synthetic DolRecomp real-tool pilot is measured (tool built from pin; GC DOL/REL + RPX codegen, Wii layout UNMEASURED); other pilots and all runtime/boot/parity/PERF claims remain UNMEASURED. Upstream pin/license audit downgraded PS2Recomp GPL to unverified (bare GPLv3 text at pin). See `docs/PORTING-INTEGRATION-PLAN.md` and `references/auditable-tools.md`.
>
> **v3.11.1 — ICM catalog & system map (patch, no behavior change):** `AGENTS.md` is now a task-routing catalog, root `CONTEXT.md` maps the repo in one screen, `references/`+`commands/`+`lib/`+`test/` carry `CONTEXT.md` contracts, and `map/` holds object/process cards plus a change-impact index (`map/effects/`) so an agent can answer "what moves if I change X" without loading the tree. `npm run check:structure` (also in CI) fails when a playbook, module, schema, shell, card, or CLI command is missing from its catalog — it caught `llms.txt` listing 13 of 27 playbooks, 9 dispatched commands unlisted, and a stale invariant count (6 vs the real 9). Dead `RECOVERY-CT.md` archived to `docs/history/`; README structure tree replaced with the catalog map. Runtime paths unchanged: they are stable API for installed skills and existing projects, so no folder was renumbered. Phase C splits the mega-files behavior-identically: test suite into 8 domain files + helpers, verify into lane modules, probes into format families behind a facade, oracle into one module per verb. See `CONTEXT.md` and `map/AGENTS.md`.
>
> **v3.11.0 — Runtime conformance & device truth:** declarative scenario runner (`verify --scenario`, hash-locked, per-step receipt) for import/input/save/video/asset-transport; device fingerprint + per-gate provenance (matrix 1.2; `playable_ok` needs BOOT+PERF on a physical device, legacy provenance = unknown); behavior gates derive video/audio expectations from plan/assets and watchdog `GATE_BYPASS` fails VIDEO; 16 KB claim fail-closed on a 4 KB AVD, dex-only APK labeled arm64-runtime-untested; rpgmv-webview shim emits the `PortifyHealth` telemetry its verify lane requires; template conformance with an own legal HTML5 fixture + digest-verified receipt import (headless pass labeled runtime-untested; AVD/physical UNMEASURED) and template claims lint; Win32 compat-layer class profile with PE import probe (d3d12 on Mali-G5x is a doctor-time Frontier blocker) and gfxinfo/log-fps PERF adapters (compat-layer PERF N/A without adapter = INCOMPLETE); doctor code-origin verdicts derive from the path registry; redacted `doctor --bundle`, validate min-version/gate-drift, local checkpoint requests. Breaking verdicts are deliberate. See `references/runtime-conformance.md`.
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
   - `engine-runtime-swap` — Using a compatible target-native engine player (Godot, GameMaker VM, RPG Maker MV/VX Ace); Unity is conditional on a rights-cleared project/target build, not a packaged-PC runtime swap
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

The tree is cataloged ICM-style: `AGENTS.md` routes, `CONTEXT.md` maps the repo in one screen, each working folder carries a `CONTEXT.md` contract, and `map/` answers "what moves if I change X". Catalogs are held honest by `npm run check:structure` — a playbook, module, or command missing from its catalog fails CI. Runtime paths (`bin/ commands/ lib/ schemas/ patterns/ templates/`) are stable API for installed skills and existing port projects, so the catalog layer was added around them instead of renumbering folders.

```text
portify/
├── AGENTS.md            # Entry catalog: task routing + non-negotiable rules
├── CONTEXT.md           # Repo map in one screen (universes, status, tree roles)
├── SKILL.md             # Agent stage protocol + 9 invariants
├── SPEC.md              # Technical specification
├── REFERENCES.md        # Lineage/attribution essay (not the references/ shelf)
├── llms.txt             # Cold-start index: every playbook + every CLI command
├── map/                 # System map: objects/ + processes/ cards, effects/ impact index
├── references/          # 27 playbooks, load one on demand (catalog: references/CONTEXT.md)
├── schemas/             # JSON contracts for every project artifact
├── patterns/            # Registries: paths, tools, runtimes, tiers, quirks, failures
├── templates/           # Shells, controls, SDK, cooker, publishing, conformance fixture
├── assets/              # Offline dashboard template
├── bin/                 # CLI dispatcher (portify.mjs)
├── commands/            # One module per CLI verb (contract: commands/CONTEXT.md)
├── lib/                 # Runtime logic: probes, gates, frontier, evidence (lib/CONTEXT.md)
├── mcp/                 # Zero-dependency MCP server
├── scripts/             # Test runner, corpus replay, path-doc generator, structure gate
├── test/                # Sabotage-first regression suite (contract: test/CONTEXT.md)
├── examples/demo-port/  # Frozen demo project fixture with receipts
├── metrics/             # Per-release pilot records (UNMEASURED stays UNMEASURED)
└── docs/                # TUTORIAL.md + history/ archive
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

# 8. Read engine-vendor setup instructions; this never installs or downloads
node ./bin/portify.mjs runtime list
node ./bin/portify.mjs runtime setup --engine unity --artifact source-project --to android-arm64
node ./bin/portify.mjs runtime profile --engine unity-il2cpp --artifact packaged-pc   # BLOCKED verdict, exit 1
node ./bin/portify.mjs runtime profile --engine unreal-5 --artifact source-project --engine-version 5.4.4 --editor-path /path/to/editor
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
The platform-specific wiring roadmap is [`docs/PORTING-INTEGRATION-PLAN.md`](./docs/PORTING-INTEGRATION-PLAN.md).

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
| Battle-tested personal porting patterns (`Botchan-21` ecosystem) | Multi-Engine Android Ports | Engine-specific runtime profiles (Godot, GameMaker VM, RPG Maker MV/RGSS3), Split-ABI `dlopen` recomp packs, `StubPatcher` (`dnlib`/C11/Ruby), DXBC-only shader gate, `HANDOFF.md` + `ruled-out list` discipline; Unity/Unreal require a matching source-project target build, not a PC-player runtime swap |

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
and N64Recomp preflight name unknowns without BETA/STABLE claims. N64Recomp has
an experimental local codegen adapter (`tools run --tool n64recomp`) that
hashes its mode inputs and generated C output; trust is capped at T1 because
the installed binary is not tied to the pinned source commit. Code generation
does not claim a compiled runtime or playable port. MCP tool and
evidence discovery is read-only. PS2Recomp also has experimental codegen and heuristic-analyzer
adapters. Analyzer success requires a valid path subset in its generated TOML;
the manual Ghidra CSV handoff validates function ranges and records hashes for
the supplied ELF and map, but cannot prove which ELF Ghidra analyzed. Review
the heuristic config before use. DolRecomp also has experimental
GameCube/Wii DOL, REL single/batch, and Wii U RPX codegen with separate CPU
modes and recursive output hashing; real-tool homebrew pilots measured
GC/Wii DOL, REL, and RPX codegen including the Wii `<TITLEID>_generated`
layout, and Wii runs now require a hash-bound `database/titles.txt` so the
upstream GameCube/titleless fallback fails before the tool runs.
XenonRecomp (Xbox 360 jump-table analysis + codegen), PS2Recomp/analyzer,
N64Recomp, and Ghidra headless function export are likewise pilot-verified
per capability in `metrics/pilot-3.12.1.json`, with self-built-input and
stub/unrecognized-instruction limits recorded there. Generated code is not
a runtime or playable-port claim; the one PS2 host-build/boot-smoke slice
is chain evidence only, with parity/PERF UNMEASURED. See
`references/auditable-tools.md` and `references/evidence-trust.md`.

`portify runtime setup --engine <name>` shows official engine download,
license, version, and target-build guidance without installing anything.
Unity/Unreal desktop packages are not treated as portable just because their
editor can be downloaded; source project and target modules are required for
an engine rebuild.
