# lib/ — runtime logic modules

One job: hold the deterministic logic the CLI verbs call — probes, gate evaluators, registries, ledgers — as importable functions with no terminal ownership. If a verdict can be computed, it is computed here and unit-tested here; `commands/` only wires arguments, receipts, and exit codes around it.

## Contract

- Inputs: plain values and project paths passed in by `commands/`; factory data read from `patterns/` and `schemas/` at the repo root, never from a second hand-copied list inside a module. (The doctor once rejected a path its own error suggested because a hand-written whitelist drifted from the registry; registries are the single source now.)
- Process: return data and verdicts; do not print summaries, do not call `process.exit`, do not import from `commands/`. External tools run only through `exec-tool.mjs`/`adb.mjs` resolution so Windows `.bat`/`.cmd` shims keep working.
- Outputs: check objects, evaluations, and state transitions the caller stamps into receipts.
- Check: `npm test && npm run selftest && npm run check:structure`. Zero npm dependencies; a new module must be listed below in the same change or the structure gate fails.

## Modules

Core contracts and state:

- `schema.mjs` — schema loading/validation helpers and shared enums derived from registries.
- `canonical-json.mjs` — canonical JSON + digest for hash-bound artifacts.
- `paths.mjs` — path-registry loading, code-origin verdicts, generated path-doc consistency.
- `matrix.mjs` — 9-gate matrix, `playable_ok` recomputation, per-gate device provenance, health-sample evaluation.
- `migrate.mjs` — artifact schema migration with provenance; refuses newer-than-CLI schemas untouched.

Probes and detection (read the source, claim only what was inspected):

- `probes.mjs` — facade re-exporting the exact public probe surface; implementation by format family in `probes/`:
  - `probes/walk.mjs` — bounded source-tree walking.
  - `probes/engine-archives.mjs` — Godot PCK, GameMaker archive, footprint estimate, Unity version compare.
  - `probes/console-formats.mjs` — disc/cartridge/container format detectors (ISO, DOL/REL, RPX/RPL, NSO/NRO/NSP, CIA/3DS/NDS, XBE/XEX, EBOOT/SELF, VPK, IPA, APK ARM32-only).
  - `probes/ps-pkg.mjs` — PlayStation PKG detection, license names, ZIP-entry peek, PKG checks.
  - `probes/commercial-magic.mjs` — commercial binary magic classification over the format detectors.
  - `probes/console-image.mjs` — single console-image probing.
  - `probes/scan.mjs` — full source-directory scan composing the families above.
  New format probes go in the family module (export via the facade only if public), not in `commands/doctor.mjs`.
- `archive-elf.mjs` — ZIP listing/extraction and ELF dependency inspection.
- `container-index.mjs` — ZIP/PCK/sparsepck/RPA index parsing and consistency.
- `pe-probe.mjs` — Windows PE import probe (imports are evidence, not runtime behavior).
- `class-profiles.mjs` — Electron/.NET/Win32-compat class profiles for doctor.
- `runtime.mjs` — runtime registry + SoC tier matching and footprint scoring.
- `bifrost-report.mjs` — strict Bifrost device-report validation and summary.
- `device-fingerprint.mjs` — physical/avd/headless/unknown classification from getprop signals; unreadable stays `unknown`.
- `soc-calibration.mjs` — calibration-entry validation; never auto-flips provisional tiers.
- `asset-risk.mjs` — oversized texture / risky video checklist derivation.
- `crash-classify.mjs` — known engine crash-pattern classification from logs.

Verification and health evaluation:

- `perf.mjs` — PERF budget resolution (cli > plan > tier > default, source named honestly).
- `perf-adapter.mjs` — gfxinfo/log-fps PERF adapters with recorded provenance.
- `behavior.mjs` — behavior expectations, media detection, GATE_BYPASS detection.
- `scenario.mjs` — verification scenario validation, hash-lock, step runner.
- `visual.mjs` — PNG encode/decode, block-grid parity, frame classification.
- `adb.mjs` — adb execution, serial selection, lifecycle torture, trace-log parsing.
- `exec-tool.mjs` — resolved-tool execution that survives Windows shims and spaced paths.

Frontier, evidence, and trust:

- `frontier.mjs` — blocker taxonomy, feasibility derivation.
- `frontier-ledger.mjs` — hash-chained experiment ledger, governor, budget, dossier.
- `oracle.mjs` — oracle registry, hash-lock, integrity, verdicts, confirmation gate.
- `verifier.mjs` — Ed25519 verifier keys (private key outside the workspace), signing.
- `sandbox.mjs` — sandbox policy validation and audit.
- `sandbox-backend.mjs` — backend detection (WSL2 distro / linux-userns / none) and contained execution; no host fallback.
- `sandbox-escape.mjs` — escape-test attempts and per-machine gate evidence.
- `evidence.mjs` — evidence bundle identity, validation, digests.
- `pilot-evidence.mjs` — pilot ledger levels/status validation and registry pilot-evidence reference checks.
- `recomp-chain.mjs` — downstream L3-L6 evidence-chain validation bound to a tool-run receipt; computes level, rejects stale/hidden-stub/overclaimed stages.
- `evidence-integration.mjs` — required-evidence parsing and receipt attachment.
- `tool-registry.mjs` — pinned tool registry validation, capability resolution, preflight.
- `tool-runner.mjs` — auditable tool execution with scrubbed environment and redaction.
- `claims.mjs` — document claim linting against receipt evidence.
- `redact.mjs` — best-effort redaction for doctor bundles.

Memory, promotion, measurement:

- `memory.mjs` — cross-port memory store, conflict/supersede rules, health.
- `promote.mjs` — promotion candidates/apply; human approval is mandatory, never automatic.
- `bench.mjs` — Frontier Bench synthetic scenarios.
- `calibrate.mjs` — ledger statistics and budget suggestions; refuses below 10 resolved experiments, never writes the budget.

Localization and domain generators:

- `localization.mjs` — localization scaffold, token/paired-tag checks, verification.
- `loc-extract.mjs` — RPGMV/Ren'Py/Godot string extractors.
- `loc-gate.mjs` — localization declaration, coverage, and gate evaluation.
- `font-metrics.mjs` — glyph-width extraction for pixel metrics.
- `recipe.mjs` — `recipegame.json` generation.
- `pivot.mjs` — target capability analysis for pivots.
- `publish-check.mjs` — shell-only staging evaluation.
- `patch-bundle.mjs` — patch bundle create/apply with hash manifest; native/key material refused.
- `tooling.mjs` — shader audit, controls compilation, PortMaster shell audit, Steam-emulator artifact detection.

Adapters (optional external tools, never core dependencies):

- `adapters/rea.mjs` — REA capability mapping into evidence bundles; unsupported runtime is an honest refusal.
- `adapters/n64recomp.mjs` — mode-specific N64Recomp TOML/ELF/symbols+ROM preflight and CLI codegen adapter; generated output is hash-inventoried.
- `adapters/ps2recomp.mjs` — PS2 ELF/config/Ghidra CSV contracts, semantic `ps2_analyzer` config validation, and experimental analyzer/codegen adapters; generated outputs are hash-inventoried.
- `adapters/dolrecomp.mjs` — GameCube/Wii DOL + REL single/batch + Wii U RPX validation, distinct CPU-profile commands, Wii title-layout gate against title-database fallback, and bounded recursive C/header output inventory.
- `adapters/xenonrecomp.mjs` — XenonAnalyse jump-table and XenonRecomp codegen contracts: XEX magic, config-dir-relative paths, eight required rest/save addresses, patched-XEX refusal, output-file validation against upstream exit-0 usage traps.
- `adapters/ghidra.mjs` — Ghidra headless function export: embedded export script, throwaway deleted project, JDK probe, Name,Start,End,Size CSV validation.
- `adapters/recomp-output.mjs` — bounded, top-level source/output hash inventory shared by the platform-specific recompiler adapters.
- `adapters/toml-values.mjs` — TOML comment and basic string lexical helpers; platform adapters still own their own config contracts.
