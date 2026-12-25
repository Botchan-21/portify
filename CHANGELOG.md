# Changelog

## 3.12.1 — Pilot-debt closure

Patch release (last digit only): the pilot debt left open by 3.12.0 is closed
in one patch, with no new adapter, platform, engine profile, or maturity
increase. Every capability record lives in `metrics/pilot-3.12.1.json` with
run ID, input/tool hashes, provenance, output inventory hash, and written
limitations; raw receipts and generated code stay local and are never
committed. Maturity remains `experimental` throughout; `integration` becomes
`pilot-verified` only where every scoped capability has its own L2 ledger
reference, enforced by registry validation.

### Measured (L2, real tool + lawful homebrew input)

- **DolRecomp GC/Wii DOL, GC/Wii REL, Wii U RPX**: tool built from pin
  (upstream ctest 20/20). Swiss r2191 GC DOL, Priiloader Wii DOL with
  `PHB001_generated/` layout proven, Koopair/Bloopair RPX (0 unknown
  instructions, ~80x output amplification recorded). REL evidence is a
  small self-built two-module homebrew folder, and the Wii title ID is
  operator-declared: upstream only checks `database/titles.txt` existence.
- **N64Recomp ELF + symbols+ROM**: built from pin with five pinned
  submodules, measured on self-written MIT homebrew with a relocatable
  overlay; direct `jal` into a relocatable overlay is rejected upstream
  (function-pointer dispatch is the supported pattern). Not an external
  title; no RSP/TLB; generated C compiled object-only.
- **XenonAnalyse + XenonRecomp**: built from pin, measured on a self-built
  unencrypted homebrew XEX. Verified third-party homebrew candidates were
  all encrypted and were not run or decrypted. 573 unrecognized
  instructions on the clang-built input are recorded; jump-table analysis
  is pattern-dependent (clang switch produced a valid zero-table result).
- **PS2Recomp + ps2_analyzer + Ghidra headless** on PS2Grid.elf v1.4
  (MIT, release hash verified, symtab oracle): Ghidra exported 525
  functions (518/518 oracle names+addresses, body sizes matched 292/518),
  analyzer extracted 525 functions/783 symbols, codegen recompiled
  408/525 with 117 stubs and 0 decode failures. Ghidra evidence uses the
  official 12.2 release + Temurin JDK 25, explicitly not a build of the
  pinned development commit. PS2Recomp license remains unverified;
  generated output is not redistributed.

### Fixed (bugs the pilots exposed, each with regression tests)

- Ghidra adapter now creates the `{provider}/project` directory real
  `analyzeHeadless` requires instead of aborting `Directory not found`.
- Ghidra export script deterministically disambiguates duplicate function
  names as `name@0xADDR` (real `__sbprintf` pair); validators still refuse
  exact duplicates and identical ranges.
- PS2 config validation treats upstream `ghidra_output = ""` as absent;
  empty `input`/`output` remain errors.
- Wii DolRecomp requires a non-empty `database/titles.txt` in the project
  before the tool runs and hash-binds it as an additional input
  (`wii-titles-database`), with the operator-declared title-ID limitation
  stated in every Wii receipt.

### Added

- Pilot evidence ledger (`lib/pilot-evidence.mjs`,
  `schemas/pilot-ledger.schema.json`): L0-L6 levels,
  MEASURED/BLOCKED_PROVEN/UNMEASURED statuses, and per-capability
  `pilot_evidence` reference validation so one measured capability cannot
  raise a whole platform or tool.
- Downstream recomp chain validator (`lib/recomp-chain.mjs`,
  `schemas/recomp-chain.schema.json`): binds codegen run/inventory to
  host-build/boot/parity/PERF stages, computes the defensible level, and
  rejects stale generated code, hidden stubs, hybrid fallback without
  dispatch accounting, undeclared parity tolerance, and host PERF dressed
  as Android PERF.
- PS2 vertical slice evidence: L3 `host-build-with-stubs` (ps2xRuntime
  from the same pin, upstream tests 550/550, 117 stubs, 0 unresolved) and
  L4-smoke (predeclared milestone, 3/3 runs reached guest SetupHeap under
  Xvfb, marker-then-timeout). The frame was a magenta placeholder, so this
  is smoke evidence only — not boot-to-grid, not GS/VU/IOP proof.

### Still UNMEASURED

- Parity (no predeclared oracle/tolerance; placeholder frame) and PERF
  (no guest frame samples; host PERF would never imply Android
  `playable_ok`).
- Third-party-title evidence where inputs were self-built (Dol REL, N64,
  Xenon XEX), stripped/retail Ghidra analysis, Ghidra broader exports,
  DolRecomp disc extraction/LLVM, and every runtime/boot claim beyond
  the bounded PS2 smoke slice.

## 3.12.0 — Toolchain adapters & maturity honesty

Large update (middle digit): Portify becomes an evidence-backed router across
its porting methods, console recompilers, and PC engine profiles. The adapter
work landed on `main` first (`913fb00`, authored with a GitHub coding agent);
this release packages it with the maturity correction, the explicit
localization-deferred declaration, engine route profiles, the remaining
console adapters (XenonRecomp, Ghidra headless, DolRecomp REL/RPX), an
upstream pin/license audit, a synthetic DolRecomp real-tool pilot, and the
version sync it was missing. Merge/publish remain separate owner decisions.

### Added

- **N64Recomp codegen adapter** (`n64-static-recomp-codegen`, experimental,
  runnable): exactly one of ELF mode or symbols+ROM mode, config-relative path
  resolution, input/config/output hashing, empty declared output directory,
  generated-C inventory. Exit 0 without generated C fails the output contract.
  Generated C is not compiled, linked to a runtime, or treated as playable.
- **DolRecomp adapters** (experimental, runnable): standalone DOL
  (`gamecube-`/`wii-static-recomp-codegen`), REL single/batch
  (`gamecube-`/`wii-rel-codegen`, duplicate module IDs refused), and early
  Wii U RPX (`wiiu-rpx-codegen`, espresso CPU, ET_RPL ELF validation).
  Distinct GC/Wii CPU profiles (`--cpu broadway` explicit for Wii), Wii
  requires a six-character `--title-id` **and** the `<TITLEID>_generated`
  output layout — upstream silently falls back to GameCube/titleless mode
  without its titles database, and that fallback now fails instead of
  passing as Wii codegen. New output root, recursive C/header inventory
  without following symlinks. Disc extraction and LLVM modes remain excluded.
- **XenonRecomp adapters** (`xbox360-jump-table-analyse`,
  `xbox360-static-recomp-codegen`, experimental, runnable): XEX2 validation,
  config-dir-relative paths, all eight rest/save register addresses
  preflight-required, `patched_file_path` refused (stale patched XEX trap),
  and output-file validation because both upstream binaries exit 0 on usage
  errors. No runtime upstream; exceptions unsupported, MMIO unimplemented.
- **Ghidra headless function export** (`ghidra-headless-function-export`,
  experimental, runnable): `analyzeHeadless` with Portify's embedded export
  script on a throwaway project deleted in-session, JDK pairing probed
  (12.1 = JDK 21, 12.2+/pin = JDK 25), `Name,Start,End,Size` CSV validated.
  Analysis evidence only, not matching-source decompilation.
- **PS2Recomp + analyzer adapters** (`ps2-static-recomp-codegen`,
  `ps2-elf-analyzer-fallback`, experimental, runnable) and a versioned Ghidra
  CSV function-map import contract (`Name,Start,End,Size`; range, duplicate,
  and overlap checks; receipt binds CSV hash to the ELF supplied to Portify,
  which does not prove which ELF the GUI session loaded). The headless
  Ghidra adapter below produces the same CSV shape with the input binary hash
  bound in its tool-run receipt.
- **Engine setup guides + route profiles** in the runtime registry
  (schema 1.1): setup guides (Unity, Unreal, Godot, GameMaker, RPG Maker
  MV/MZ + RGSS, Ren'Py, FNA/MonoGame, LÖVE) with official manual setup URLs,
  plus `engine_profiles` for `unity-mono`, `unity-il2cpp`, `unreal-4`,
  `unreal-5`, `gamemaker-yyc`, and `unknown-pc`. New
  `portify runtime profile --engine <id> --artifact source-project|packaged-pc
  [--engine-version <exact>] [--editor-path <path>]` resolves the route
  verdict (exit 0 conditional, 1 blocked, 3 incomplete): packaged PC builds
  are blocked for runtime-swap, a source project without its exact engine
  version is incomplete, and editor discovery is a read-only existence check
  that explicitly does not prove version/modules. (The exact-version flag is
  `--engine-version`; `runtime setup --version` was previously shadowed by
  the global CLI `--version` flag and never reached the command.) Portify
  never downloads tools, runs installers, or accepts licenses.
- **Localization opt-in**: interactive TTY `init` asks yes/no/later (yes needs
  source+target language, no needs a reason); non-TTY never prompts.
  `--localization later` records an explicit `{"mode":"deferred"}` declaration.
- `docs/PORTING-INTEGRATION-PLAN.md`: the toolchain/platform integration plan
  with per-method, per-console, and per-engine treatment and honest gates.

### Changed (breaking claims, deliberate)

- **Maturity is now evidence, split from integration.** Path maturity
  `proven` (7 of 14) and platform maturity `production` (8 of 25) are retired.
  `maturity` is `planned|experimental|beta|stable|frontier` (Portify's own
  evidence, never upstream popularity); `integration` is
  `catalogued|preflight|runnable|integrated|pilot-verified` (wiring depth).
  Every path/platform entry carries a `maturity_basis`. N64, GameCube/Wii
  (DOL+REL), Wii U (RPX), PS2, and Xbox 360 are `experimental`/`runnable`;
  other platforms are `planned`/`catalogued` (PS4 `frontier`) and
  non-runnable through
  Portify regardless of upstream project maturity. `beta`, `stable`, and
  `pilot-verified` are registry errors without `pilot_evidence` naming a
  recorded real pilot. Path ranking now follows integration depth, not the
  maturity label, so ranked scores/reasons change.
- **Localization `deferred` is recorded, not implicit.** Previously `later`
  left the plan undeclared; now the plan carries `mode: "deferred"`, validate/
  verify report it distinctly, and it stays INCOMPLETE until resolved to
  `translated` or `not_applicable`. Undeclared (non-TTY, no flag) is unchanged
  and also INCOMPLETE. Older CLIs will reject the `deferred` mode.
- Tool-run receipts bind additional inputs, output inventory, limitations, and
  output-contract results; a local executable hash does not attest that the
  binary was built from the pinned source commit.

### Verification

- `npm test` 133/133, `npm run selftest` 60/60, `npm run replay` 25/25,
  `npm run check:structure` PASS (counts re-verified at release time; see
  `metrics/pilot-3.12.0.json`).
- Independent pre-push audit found and this release fixes false-PASS paths
  the first cut missed: T1/failed runs could be promoted to T2 through an
  evidence bundle, the generic tool runner awarded T2 without an adapter,
  XenonAnalyse could execute the XenonRecomp binary and pass garbage switch
  tables, empty generated C passed DolRecomp/N64/PS2 inventories, and
  maturity enforcement covered only the path registry. All are closed with
  regression tests (`audit regressions`); receipts now carry limitations.
- New sabotage coverage: maturity label raising without `pilot_evidence`,
  legacy `proven` rejection, deferred localization recorded + INCOMPLETE,
  engine-profile packaged-blocked/exact-version/editor-discovery verdicts,
  Wii title-database fallback rejection, Xenon exit-0 usage traps and config
  refusals, Ghidra CSV/JDK/stale-output refusals.
- **DolRecomp real-tool pilot (synthetic):** tool built from pinned commit
  `02e27aca` in the verification VM (upstream ctest 20/20, executable hash
  recorded); GC DOL, GC REL batch, and Wii U RPX codegen on synthetic inputs
  constructed for the pilot all passed through the adapter, and generated C
  host-compiles with the upstream source include path. The Wii run fell back
  to GameCube mode (titles database missing) and is recorded as rejected,
  not as Wii evidence.

### Honest limits

- **Pilot scope is synthetic.** Only DolRecomp has a real-tool pilot, and
  only on synthetic DOL/REL/RPX inputs — no homebrew or real-title input for
  any adapter, Wii output layout UNMEASURED, and no N64/PS2/Xenon/Ghidra
  real-tool pilot (no JDK in the verification VM). Runtime, boot, parity,
  PERF, and playability remain separate, unproven claims
  (`metrics/pilot-3.12.0.json`).
- **Pin/license audit (2026-12-25, at the pinned commits):** all five pins
  exist upstream. PS2Recomp's claimed verified `GPL-3.0-only` was
  unsupported — bare GPLv3 text, no grant — and is downgraded to
  `LicenseRef-GPL-3.0` / unverified. DolRecomp `GPL-3.0-or-later` is
  evidenced by SPDX headers in some sources with per-file coverage unproven.
  Ghidra's Apache-2.0 headline carries third-party/GPL carve-outs and its
  pin is a development commit, not a release. Submodule/third-party licenses
  remain unaudited.
- Engine profiles resolve route verdicts and editor existence only; Portify
  does not run editor builds, and no Unity/Unreal/GameMaker target-build
  pilot is recorded.

## 3.11.1 — ICM catalog & system map (patch, no behavior change)

Repository structure only; no CLI behavior, gate, schema, or verdict changes. Method adapted from ICM (Interpretable Context Methodology) system-map form: the catalog layer was added around the existing layout because runtime paths are stable API for installed skills, existing port projects, and public links — no folder was renamed or renumbered.

- **Catalog layer:** `AGENTS.md` rewritten as a task-routing table (read / do-not-load / check per task, `REFERENCES.md` vs `references/` collision stated once); root `CONTEXT.md` maps the repo in one screen with live/leftover/ghost universes; `references/CONTEXT.md` catalogs all 27 playbooks by decision; `commands/CONTEXT.md`, `lib/CONTEXT.md`, and `test/CONTEXT.md` contract each working folder (inputs, process, outputs, check) and name every module.
- **System map:** `map/` with 8 object cards (port contracts, verification matrix, receipts, frontier ledger, oracle/verifier, evidence/tools, contracts/registries, shells/templates), 6 process cards (doctor→plan, verify→receipt, frontier experiment, promote-to-memory, publish-check, release/version-sync), and `map/effects/` change-impact index including inbound external consumers. Cards cite `path:line` and point at source; they do not restate behavior.
- **Structure gate:** `scripts/check-structure.mjs` (`npm run check:structure`, wired into CI and the regression suite) fails when a playbook, command/lib module, schema, registry, shell, map card, or dispatched CLI command is missing from its catalog, when `AGENTS.md` exceeds 60 lines, or when a catalog link stops resolving. Written red first: 35 problems against the 3.11.0 tree.
- **Drift fixed by the audit:** `llms.txt` listed 13 of 27 playbooks and omitted 9 dispatched CLI commands (frontier, oracle-family verbs, publish-check, …) and claimed 6 invariants where `SKILL.md` defines 9; README structure tree listed 5 of 51 lib modules, 8 of 18 schemas, 10 of 27 playbooks and no `commands/` at all — replaced with the catalog map instead of a second hand-maintained inventory.
- **Phase C file splits (behavior-identical, same patch):** `test/portify.test.mjs` (4,607 lines) split into 8 domain suites + `test/helpers.mjs` (largest now 786 lines; all 121 test names preserved, runner discovers `test/*.test.mjs` explicitly for cmd.exe); `commands/verify.mjs` (1,492) split into orchestration (276) + `commands/verify/` lane modules (headless/android/pc/health/scenario); `lib/probes.mjs` (1,378) split into `lib/probes/` format families behind a facade re-exporting the exact 21-name public surface; overloaded `commands/oracle.mjs` (548, eight verbs) split one module per verb. Catalogs and the structure gate recurse subfolders and now also hold test files honest (41 command modules, 58 lib modules, 9 test files). One wiring assertion that read `commands/verify.mjs` source for `execToolSync` now reads the headless lane module where that code lives.
- **Archive:** dead `RECOVERY-CT.md` (completed v3.0.0 session note, zero referrers) moved to `docs/history/recovery-ct-v3.0.0.md` with a provenance header. Historical artifacts (`metrics/pilot-*.json`, `references/dogfood-3.4.0.md`, demo receipts) labeled leftover in the catalogs, not deleted.
- **Honest limits:** the map proves navigation, not correctness — line citations can drift between structure-gate runs, prose duplication across README/CHANGELOG/playbooks is assigned a home in `map/CONTEXT.md` but not machine-proven summary-sized, and whether cold agents actually orient faster is UNMEASURED until observed in real sessions (`metrics/pilot-3.11.1.json`). Phase C splits are verbatim code motion plus import rewiring, proven by the unchanged suite/selftest/replay, not by a field pilot.

## 3.11.0 — Runtime conformance & device truth (breaking verdicts)

Field feedback against 3.9.0 (generic Android verify, template that could not emit its own required telemetry, AVD/physical evidence indistinguishable, template claims without evidence markers, watchdog-released video able to pass, doctor rejecting a path its own error suggested, no Win32 compat feasibility, 16 KB claim standing on a 4 KB AVD) audited against 3.10.1; already-fixed items (storage bridge, localization gate, receipt version/commit, CI matrix) were not re-claimed. Detail: `references/runtime-conformance.md`.

- **Breaking — device provenance:** matrix schema 1.2 stamps every gate with `device_class` + `fingerprint_sha256` bound to the producing run. `playable_ok` now requires BOOT+PERF passes with **physical** provenance (other gates may be AVD; `not_applicable` with reason exempt). Legacy matrices migrate to provenance `unknown` and `playable_ok` lapses until BOOT+PERF are re-proven on a phone. Android lanes classify the device from getprop fingerprint signals (`physical`/`avd`/`headless`/`unknown`; unreadable = unknown, never guessed physical). Manual `matrix --device-class` defaults to `unknown`; claiming physical is a recorded attestation.
- **Breaking — 16 KB / dex-only:** a `page_size_16kb` claimant verified on an AVD below 16 KB pages **fails** (`verify.avd-16kb-page` required; was warn). Explicit non-claimants get a "16 KB runtime unproven" warn. Headless `verify.arm64-runtime` labels dex-only APKs `dex-only: arm64 native runtime untested`.
- **Breaking — behavior expectations:** VIDEO/AUDIO expectations derive from `plan.runtime_expectations` or detected media assets. `--expects-*` may add; `--no-video`/`--no-audio` subtracting a derived expectation requires a recorded `--expectation-reason`, otherwise it is a required failure and the expectation stands. Watchdog/GATE_BYPASS log evidence (`GATE_BYPASS`, "video skipped", watchdog skip/release, `VideoPlayer.isReady` timeout, `STUCK rs=0`) fails `health.gate-bypass` and VIDEO even if `video_frames` advanced. Declared `video_min_seconds` requires counter/scenario coverage.
- **Breaking — compat-layer PERF:** `selected_path: "compat-layer"` with only `performance.not_applicable_reason` and no declared adapter is INCOMPLETE (`health.perf-adapter` required warn) and writes no resolved-looking PERF gate. Declare `performance.adapter` (`gfxinfo` = SurfaceFlinger-presented frames, `log-fps` = derived 1000/fps; provenance recorded, empty/insufficient samples fail closed).
- **Breaking — doctor code-origin:** verdicts derive from `patterns/path-registry.json` `code_origin_compat` (explicit pass/warn/fail for every path x origin; missing verdict = registry validation error, unknown path/origin fails closed). `compat-layer` + `binary_only` now passes (the old hand-written whitelist rejected what its own error suggested); `engine-rebuild` + `binary_only` still fails. Failure messages list only registry-pass living families.
- **Scenario runner:** `verify --scenario <json>` (schema `schemas/scenario.schema.json`, `--scenario-sha256` hash-lock, per-step receipt) — push_fixture/launch/wait_for/tap/swipe/key/assert_state/assert_frame/assert_asset_transport/assert_video/force_stop/relaunch/assert_save_loaded/sleep. Unknown steps are errors. INPUT/LIFECYCLE/VIDEO/VISUAL gate evidence only from the defined step patterns (save-loaded requires force-stop+relaunch in the same scenario; same-state INPUT proves expected state after input, not causation). Asset transport `device` parses shell `PortifyAsset` logcat lines; `local` labels device transport unproven. Headless runs local steps only.
- **Template conformance:** `portify template conformance --template rpgmv-webview` with an own legal HTML5 fixture (synthetic PNG, trailing-moov MP4, OGG tone, save/Continue; no commercial assets). Headless pass is labeled `PASSED (headless; runtime untested — AVD/physical conformance UNMEASURED)`; device lanes run the fixture scenario under the foreground guard or report INCOMPLETE/UNMEASURED. `--import-receipt` recomputes the digest and refuses tampered/unsigned/wrong-template receipts (import proves non-editing, not honesty). No AVD conformance CI job: it could not be proven to run, and mocks never fake-green it. `claims lint --templates` requires `[test:<id>]` or `UNVERIFIED` on every strong template README claim; rpgmv-webview README claims re-marked accordingly.
- **RPGMV shim v1.2:** emits the `PortifyHealth` telemetry its verify lane requires (`frame_p99_ms`/`frame_avg_ms` only after >=30 measured deltas, never zero-filled; draws/audio/video counters only when measured), and the virtual-https intercept logs `PortifyAsset` transport lines. Real-device pilot UNMEASURED; `<video>` preload/decode via virtual-https vs loopback remains unresolved until the first device conformance receipt (fixture trailing-moov MP4 exists to decide it).
- **Win32 compat-layer profile (experimental):** zero-dependency PE import probe (import + delay-import directories, 8 MiB cap) feeds doctor feasibility vs Bifrost GPU/`--tier`: d3d12 on known Mali-G5x = `doctor.win32-compat-dx12` fail + Frontier blocker at doctor time; d3d12 without proven capability = conditional warn; d3d11/10/9 = DXVK-conditional warn; anti-tamper/platform markers named. Bifrost evidence still never raises feasibility; proven need > proven capability may only lower it. Imports are not runtime behavior (dynamic loading unproven). SoC budgets stay provisional; `calibration_entries` format added (physical-device provenance-bound, validated, never auto-flips provisional, no numbers invented).
- **Bundle / version floor / checkpoint:** redacted `doctor --bundle <file>` (best-effort path/serial/secret removal, review before sharing; written regardless of verdict). `validate` enforces `plan.min_portify_version`, warns with gate changes since `plan.portify_version` (init stamps it), and fails projects stamped by a newer CLI. `portify checkpoint request|verify` is local-only: mandatory hypothesis, sha256-frozen state, one hash one query in a hash-chained ledger, verifier-signed receipt when a verifier exists (labeled unsigned otherwise); no external service/quota/anti-abuse.
- **CI:** new `android-tools` job (ubuntu + windows) proves adb/apksigner/aapt2/zipalign resolve via the CLI's own `resolveTool()` and run on the runner SDK (`scripts/ci-android-tools.mjs`, proven locally red without Java / green with JDK; runner execution itself is proven only when PR CI runs).
- **Honest limits:** physical/AVD template conformance, RPGMV health-emitter/storage-bridge device pilot, Win32 real pilot, and video-transport decision are `UNMEASURED` (`metrics/pilot-3.11.0.json`). Scenario proves written steps only. Fingerprint classification can be `unknown`. PERF adapters are presented/derived frames, not internal frame time. No BETA/STABLE claim; SOAK stays manual; `playable_ok` still needs explicit human signoff.

## 3.10.1 — Container-index & boot honesty (patch, breaking verdicts)

Field report (SunsetRose Ren'Py + Yosuga Godot, both headless-PASSED on 3.10.0, both force-closed on device) audited against the code; the container-index class was fully open.

- **Breaking:** `verify.container-index` is required in headless Android verify. ZIP local/central disagreement, duplicates, truncation, and CRC mismatch fail by name; Godot `assets.sparsepck` entries must exist in the APK at the indexed size (stale index after patching fails with both sizes); Ren'Py `.rpa` inside the APK fails (Android does not index it; ship loose files or declare `packaging.container_index.renpy_rpa_reason`). Bundled mode no longer skips APK contents. Headless Android without `--apk` is INCOMPLETE. CRC depth: stored + critical entries by default, `--deep` for all.
- **Boot honesty:** headless receipts carry `boot: "untested"` and the terminal prints `PASSED (headless; boot untested)` until a device-lane receipt for the same APK sha proves boot. `verify --lane adb --install <apk> --smoke [--tap x,y;x,y]` installs under the foreground guard, launches, captures screenshot/logcat, classifies known engine crash patterns (LabelNotFound, tokenizer buffer, sparsepck, UnsatisfiedLinkError) with repair hints, and updates BOOT bound to the APK sha.
- **Localization scale (schema 1.2):** `chunks[]` with per-chunk pass evidence represent dialogue-scale strings; `loc.coverage` is required — represented + declared not_applicable must cover detected strings, else INCOMPLETE (UI-only entries can no longer pass over uncovered dialogue). `text_images[]` audit in the gate. New extractors `loc extract --engine renpy|godot`. Migration to 1.2 never invents evidence or coverage.
- **Doctor robustness:** fixed the APK-at-source-root crash (type bug) by reading the real central directory; `--source` scan ignores own build artifacts; project scan reads are windowed and one unreadable file is a named warn, not a crash. `doctor.asset-risk-checklist` turns oversized textures and VP9/Theora/AV1 video into named PERF/VIDEO gate checklist items.
- **Patch bundles:** `portify patch create|apply` — replacement entries + manifest (APK sha, old/new hashes) + standalone zero-dependency `apply.mjs`. Non-native entries + indexes only; .so/DEX/key material refused; wrong APK sha refused; resign at destination with the owner's keystore.
- **Cooker recipes + dashboard:** `references/cooker-recipes.md` + `templates/cooker/profiles.json`; dashboard shows per-pass status, coverage, and unmeasured gates, and says so when coverage data is absent.
- **Honest limits:** index parsers do not run the runtime; encrypted PCK stays BLOCKED_PROVEN; Ren'Py loose-files rule and crash patterns are field-report based; smoke-boot is mock-adb proven; real game/device pilots are `UNMEASURED` (`metrics/pilot-3.10.1.json`). No new matrix gate; no BETA/STABLE claim.

## 3.10.0 — Field-proven enforcement (breaking verdicts)

- **Breaking:** localization is now a required gate. `port-plan.json` must declare `localization` (`translated` with source/target languages, or `not_applicable` with a written reason); no declaration makes `validate`/`verify` INCOMPLETE. `validate`, `verify` (every lane), and `loc verify` share one gate recomputed from the current `localization.json` — a stale `gate-loc.json` cannot pass a changed file. Required: declaration, deterministic rules, all 3 passes done, named human signoff (missing = INCOMPLETE exit 3, never PASSED), and per-pass context evidence (schema 1.1 `pass_evidence`; missing = INCOMPLETE, violating = fail). Projects that passed through these gaps become INCOMPLETE/FAILED until declaration, signoff, and evidence exist. Migration: `portify init --localization ...` for new projects; add the declaration by hand and run `portify migrate` (upgrades localization 1.0 -> 1.1, never invents evidence) for existing ones.
- **Validator fix:** RPG Maker control codes (`\c[14]` etc.) are no longer read as unclosed BBCode tags; BBCode tag names must start with a letter. The `loc init` scaffold starts with all passes `pending`.
- **Extractor:** `portify loc extract --engine rpgmv --source <game-dir>` builds schema-1.1 entries (speaker/scene/context/tokens/hashes/box metrics) from Translations tables, event text, database fields, and System terms; passes always start pending. Font glyph widths are read from the bundled TTF/OTF/WOFF1 when parseable, otherwise metrics stay estimated and the extraction record says so. Ren'Py extraction remains out of scope.
- **Doctor/shim:** `doctor.rpgmv-nwjs-require` pattern-scans RPG Maker plugins/managers for NW.js `require('fs')`-class storage (comments/strings can false-positive; dynamic require can be missed) and makes feasibility conditional. The RPGMV shim gains a storage bridge (save/load/backup/clean/restore to WebView storage when `require` is unavailable; native bridge wins; save failures throw). RPGMV trap catalog completed in `patterns/failure-patterns.json`; `portify paths traps --engine "RPG Maker MV"` surfaces it.
- **Controls:** first floating joystick template (`templates/controls/portify-floating-joystick.js`): dynamic origin, visible knob, deadzone hysteresis, 8-way anti-flicker, pointerId lock, active stick survives state changes (`stick_survives_state_change`; `release_all_on_state_change` is buttons-only). Unit-tested; real-player pilot UNMEASURED.
- **Device lane:** `verify --lane adb` intrusive actions (`--launch`, `--torture`, `--capture`, `logcat -c`) check the foreground app first; another app in front stops INCOMPLETE with no input sent. `--force-device` bypasses for dedicated devices/CI and is recorded in the receipt. Read-only lane no longer clears logcat.
- **Publishing:** `portify publish-check` shell-only staging gate (commercial assets, original localization text/units/batches, screenshots/derived trees, secrets/keystores, .gitignore, README bring-your-own-copy statement, explicit recipegame answer) with receipt, plus `references/publishing.md` and templates. Check/report only; it never pushes or publishes.
- **Drift/encoding/DEP0190:** gate summaries print the Portify version; `tool.version-drift` warns when the previous receipt for a gate came from another version (warning only). Explicit UTF-8 text writers (no BOM), with regression tests against broken PowerShell placeholders. Windows `.bat`/`.cmd` shims run as one fully quoted command string (Node DEP0190); `%VAR%` in paths can still be expanded by cmd.exe.
- **Honest limits:** `context_id` evidence is self-declared and auditable, not cryptographic proof. Storage bridge, joystick, and extractor are synthetic-fixture/unit proven; real pilots are `UNMEASURED`. No new matrix gate; no BETA/STABLE claim without a real pilot.
## 3.9.0 — Auditable tools and evidence

- **Evidence trust core:** canonical JSON, evidence-bundle/tool-run schemas, hash-bound import/list/show/verify, spot-checks, negative-claim completeness, stale/tamper detection, and Portify-computed T0/T1/T2 trust. Producer-supplied trust/signature/pass fields are rejected. T1 imported evidence keeps decisions conditional; T2 runner evidence satisfies only the specific prerequisite checked. No new matrix gate; PERF, SOAK, `playable_ok`, and human-signoff semantics are unchanged.
- **Pinned tool registry/runner:** `patterns/tool-registry.json`, resolver, preflight, argv-only auditable runner with timeout/output caps, environment allowlist/redaction, executable/input/output hashing, and Windows `.bat`/`.cmd` shim refusal for unsafe arguments. Setup/update/uninstall, runtime capture, target execution, network effects, silent downloads, and `npx -y` T2 paths are forbidden.
- **Optional REA adapter:** `rea-agents@7.2.0` pin with package integrity and catalog identity; M2 static allowlist, M1 import capped at T1, catalog drift downgrade. REA is user-installed and needs a narrower Node range than Portify core (Node 20+).
- **Class profiles:** Electron/ASAR and .NET/CLR contract profiles plus N64Recomp descriptor/preflight in `patterns/class-profiles.json`. Unknowns are explicit; no BETA/STABLE claim without a real pilot. DS/3DS remain planned/experimental with mixed/unverified licensing recorded.
- **Integration:** evidence-aware `doctor`/`verify`/`report`, structured claims requiring existing Evidence IDs, read-only MCP `portify.tools_list`, `portify.tools_resolve`, `portify.evidence_list`, and `portify.evidence_verify`; MCP import/run are refused with CLI guidance.
- **Honest limits:** synthetic fixtures and fake tools prove contracts, not real Electron/.NET/N64 pilots. Pilot outcome metrics remain `UNMEASURED` until lawfully owned real inputs are run outside CI. Unsigned T2 is allowed with complete runner provenance; `--require-signed` enforces verifier policy. A signature proves key custody, not truth.

## 3.8.0 — Bifrost device evidence (doctor/verify)

- `portify doctor --bifrost-report <device-report.json>` and `portify verify --bifrost-report <device-report.json> [--expect-gpu <substring>]` consume a Bifrost device report (schema v1, `kind: "bifrost-device-report"`) as device evidence: GPU/vendor/device/driver, Vulkan API version, stock -> Bifrost extension delta, feature delta (for example `textureCompressionBC` false -> true), and per-feature capability classes mirroring the Bifrost 1.5.1 registry (native hardware support wins). Receipts embed the summary as `bifrost_report`; receipt schema stays `1.0` because the field is additive and optional.
- Strict validator (`lib/bifrost-report.mjs`): unknown `schema_version`/`kind` refused rather than guessed, Bifrost-forbidden privacy fields (serials, Android ID, IP, location, installed apps, file paths) rejected, malformed ids/duplicate extensions/invalid micro-tests fail.
- Honest semantics: a report describes a device, not a game. It never upgrades doctor feasibility (the no-source CONDITIONAL cap is unchanged), never lifts BLOCKED_PROVEN/FRONTIER, and substitutes for no gate — PERF enforcement, SOAK, and `playable_ok` rules are untouched. Doctor warns (CONDITIONAL) on synthetic reports, stub-class features the report claims Bifrost gained, missing BC, and unclean micro-tests; an invalid report fails doctor. Verify treats a supplied report as required evidence and refuses synthetic fixtures, stub-advertising reports, unclean micro-tests, and `--expect-gpu` mismatches.
- Fixture is a real capture (Infinix X678B, Mali-G57 MC2, Bifrost 1.5.0 probe: 69 -> 74 extensions, BC false -> true, stubs not advertised); negative tests mutate it. Playbook: `references/bifrost-report.md`.
## 3.7.1 — Windows tool-shim fix (apksigner.bat)

- `portify verify` on Windows no longer reports a false "APK signature verification failed" when the Android SDK provides apksigner only as `apksigner.bat` (the normal SDK layout; `resolveTool` returns the `.bat` when no `apksigner.exe` exists). Since Node 18.20 (CVE-2024-27980), `execFileSync` throws when spawning a `.cmd`/`.bat` without a shell, and verify caught that throw as a signature failure.
- The adb shim workaround is generalized into `lib/exec-tool.mjs` (`execToolSync`): Windows `.cmd`/`.bat` shims run through the shell with quoted arguments, real `.exe` and POSIX binaries run directly. `execAdbSync` remains as its alias. All resolved-tool call sites use it: apksigner, zipalign, aapt2, and llvm-objdump in `verify`, glslangValidator in `shader-audit`, and adb as before.
- Found on a real Windows machine whose local 2.2.0-era apksigner fix had never been upstreamed; the fix was ported forward when that clone was updated to 3.7.0. Patch release: no verdicts, schemas, or gates change.
## 3.7.0 — Input Honesty (doctor gets stricter)

- **Stricter verdicts:** inputs that passed doctor in 3.6.0 can now fail. That is intentional and why this is a minor release, not a patch.
- PlayStation PKG probe: doctor identifies encrypted PKG packages by magic (`7F 50 4B 47`) and content ID — bare `.pkg` files, PKGs inside ZIPs (stored or deflated entries, bounded partial inflate, no payload extraction), and `.pkg` files in source directories. PS Vita titles (`PCS[A-Z]#####`) are named as such; other PlayStation PKGs are not overclaimed.
- An encrypted PKG with no license (`work.bin`/RIF/zRIF) and no decrypted dump is `BLOCKED_PROVEN` with proof `missing_input` (blocker signature `encrypted-pkg-no-license`, check `doctor.ps-pkg-encrypted`): the lawful key/dump from the user's own console is the missing input. With license material present the verdict is CONDITIONAL (`doctor.ps-pkg-license`); presence is checked, never validity, and nothing is decrypted.
- A file merely named `.pkg` whose readable header lacks PKG magic is `doctor.ps-pkg-invalid` (CONDITIONAL), never blocked on its name alone.
- `portify doctor` without `--source` now emits `doctor.no-source` and caps feasibility at CONDITIONAL. Contracts alone can no longer produce a FEASIBLE verdict on zero scanned game input.
- Found by dogfooding a real PS Vita-to-Windows port attempt (PCSG00406) whose ZIP-wrapped encrypted PKG doctor previously reported as "unrecognized magic header" with a passing CONDITIONAL.
- Not in this release: license validity checks, any decryption, dead-server/online-dependency detection, or PS4 PKG internals beyond not misclassifying them as Vita.

## 3.6.0 — Performance Gate (breaking: enforce by default)

- **Breaking:** the new ninth matrix gate, PERF, is enforced by default. `portify verify` on Android lanes always evaluates PortifyHealth + frame-time; a port whose heartbeat lacks `frame_p99_ms` now **fails** verification. Update `templates/sdk/portify_pal.h` in existing ports and call `portify_record_frame(ctx)` once per present, or declare a written `performance.not_applicable_reason` in `port-plan.json`. `--perf-mode warn` exists for local diagnosis only and yields an INCOMPLETE receipt, never PASSED; there is no mode `off`.
- PERF check (`health.perf`): median `frame_p99_ms` across gameplay heartbeats (boot/loading/splash excluded, worst sample named) against a game x SoC-tier budget. Precedence: `--perf-p99-ms` > `plan.performance` > tier `perf_budget` > `tier-4gb-mid` default (named as undeclared in the message). Tier budgets in `patterns/soc-tiers.json` are provisional until calibrated on real devices.
- `portify_pal.h`: 240-frame ring buffer, `frame_p99_ms`/`frame_avg_ms` emitted once >=30 frames are recorded and omitted (never 0) below that; `portify_report_health()` signature unchanged; Windows frame timing uses QueryPerformanceCounter instead of CPU-time `clock()`.
- Matrix schema 1.1 with PERF required. Legacy 1.0 matrices are read as PERF `not_run` and lose `playable_ok` until PERF passes or is `not_applicable` with a reason; `portify migrate` upgrades them with provenance recorded, never inventing a pass. SOAK stays manual and is never written by the perf check.
- Claims lint: "smooth" / "lag-free" / "60 fps" claims now need a PASSED verify receipt, like "playable".
- Not in this release: driver rollback implementation in shells (prose rule extended in `references/lifecycle-pal-vfs.md`), a Mali performance quirk entry (waiting on reporter device/log data; not invented), and calibrated budget numbers.

## 3.5.0 — Memory Health

- Memory conflict detection: same assumption + path family with a different resolution is rejected until a human supersedes or retracts the old entry; entries carry creation context.
- `memory health`: active/superseded/retracted counts, active conflicts, staleness by age; unhealthy exits non-zero.
- Frame-diff oracle (raw RGBA, locked reference/tolerance/max diff ratio) and trace-diff oracle (normalized event lines, first-divergence detail), both hash-lockable and hideable as checkpoints.
- `portify migrate`: artifact schema inspection and migration with recorded provenance; newer-than-CLI schemas are refused untouched.

## 3.4.0 — Proof (Ubuntu focus)

- Bubblewrap sandbox gate proven by the escape-test battery on Linux; `sandbox doctor` reports backend version; bwrap environment HOME is confined.
- Signed ledger checkpoints (`verifier checkpoint`) anchor the experiment hash chain; `frontier status` and frontier commands refuse on checkpoint mismatch, detecting ledger rewrites.
- Deterministic governor fuzzing in the test suite: L3+ lock, budget caps, prediction/oracle discipline, anti-loop, and blocker status invariants over 2000 seeded proposals.
- End-to-end dogfood ladder test and friction log (`references/dogfood-3.4.0.md`); proof state and honest boundaries in `references/proof.md`.
- Windows/WSL2 gate proof remains pending a real machine; no claim changed there.

## 3.3.0 — Memory & Measurement

- `promote candidates`: findings are eligible only when confirmed by a passing verdict from the locked oracle, signed when a verifier exists; ineligible findings carry reasons.
- Three-tier memory: T1 project ledger, T2 repo pattern proposals, T3 personal cross-port memory at `~/.portify/memory/` with provenance-required entries, deterministic search, and auditable retraction. `frontier next` attaches memory suggestions that never override oracle, gate, or governor.
- `promote apply` with mandatory `--approved-by` human approval recorded in provenance; duplicates rejected; no automatic promotion.
- Frontier Bench (`bench run`): 12 synthetic deterministic guardrail scenarios with a score report.
- `frontier calibrate`: budget suggestions from real ledger statistics, refusing below ten resolved experiments and never writing `budget.json`.
- Playbooks `references/memory.md` and `references/frontier-bench.md`; SKILL invariant #9 (Memory).

## 3.2.0 — Containment & Signed Verdicts

- Sandbox isolation backends: WSL2 dedicated distro on Windows, bubblewrap (preferred) or user-namespace on Linux, honest gate-unavailable on macOS. `sandbox doctor` reports the backend; `sandbox run` refuses instead of falling back to the host.
- `sandbox escape-test`: seven escape attempts (egress, DNS, oracle sentinel, outside-workspace read/write, secret env, package registry) with per-machine gate evidence in `frontier/sandbox-gate.json`, expiring on policy or backend change.
- L3+ frontier work unlocks only under valid gate evidence; forged tools are hash-registered (`frontier tool register|list`) and changed tools are rejected.
- Separate verifier: Ed25519 keypair with the private key outside the workspace, signed oracle verdicts (`verifier run`), signed receipts, and key rotation with archived public keys. Once a verifier exists, `confirmed` requires a valid signed verdict.
- Hidden checkpoint oracles (`oracle add --hidden`) held by the verifier outside the workspace.
- `claims lint` checks strong claims in project documents against gate receipts and human signoff.
- Playbook `references/sandbox-backends.md`; SKILL invariant #8 tightened to evidence-based gating.

## 3.1.0 — Frontier Mode

Portify no longer stops at `infeasible` exactly where the problem gets
interesting. A blocker is now `FRONTIER` (no known route, impossibility not
proven), `BLOCKED_PROVEN` (typed proof required: `legal`, `missing_input`,
or `physical`), or `FRONTIER_EXHAUSTED` (budget spent, negative-result
dossier mandatory).

### Added

- **Path registry** (`patterns/path-registry.json`): single source of truth
  for 13 path families + the `pivot-delta` modifier, across five axes
  (execution, services, content, provenance, maturity). Five new families:
  `compat-layer`, `managed-vm-relocation`, `oracle-guided-reimpl`,
  `guest-os-virtualization`, `remote-stream`. `portify paths list|rank`;
  generated docs table with selftest drift detection.
- **Doctor v2**: feasibility is `feasible` / `conditional` / `frontier` /
  `blocked_proven` / `frontier_exhausted` (legacy `infeasible` still read,
  never emitted). Doctor receipts carry `blockers[]` with typed proofs and
  `ranked_paths[]` showing every living route.
- **Frontier experiment cycle**: `portify frontier init|next|log|status|dossier`.
  Append-only hash-chained ledger (`frontier/experiments.jsonl`), prediction
  written before the result, anti-loop governor (one new observed fact per
  variant, structural-distance rule, no-progress window), per-level budgets
  L0–L6 with **L3+ locked in code** until the sandbox gate passes, and
  generated negative-result dossiers.
- **Oracle integrity**: `portify oracle add|lock|run|list`. Oracles are
  hash-locked with every file they depend on; verdicts append under the lock
  hash; a hypothesis is only `confirmed` by a passing verdict from its
  locked oracle.
- **Sandbox policy/audit**: `portify sandbox policy|audit` — versioned
  policy (egress/DNS deny, oracle mount `none`, research/experiment phase
  split), workspace secret scan, honest unpassed gate.
- **Playbooks**: `references/frontier.md`, `references/compat-layer.md`,
  `references/oracle-guided-reimpl.md`; SKILL invariants #7 (Oracle
  Integrity) and #8 (Containment).
- Optional `path_composition` in `port-plan.json` for composed routes;
  `selected_path` stays a string for compatibility.

### Deliberately deferred

- Sandbox isolation backend and signed receipts with verifier separation:
  3.2.0. L3+ stays locked until the gate is proven with escape tests.
- Cross-port memory promotion (`portify promote`) and Frontier Bench: 3.3.0,
  after the ledger has real usage and a measured baseline.

## 3.0.1

- Touch-first input paradigms and pinch-to-zoom; direct import by default
  with on-demand cooker.
