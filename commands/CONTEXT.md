# commands/ — CLI verb modules

One job: turn parsed CLI arguments into one gated action — read project contracts, call `lib/` logic, write a receipt, print a verdict, exit with an honest code. `bin/portify.mjs` is the only dispatcher; it imports exactly the `cmd*` functions exported here.

## Contract

- Inputs: `args` from `parseArgs` in `_shared.mjs`; project state on disk (`port-plan.json`, `verification-matrix.json`, `receipts/`, `frontier/`).
- Process: validate inputs first, delegate computation to `lib/`, never reimplement a gate inline where a `lib/` evaluator exists.
- Outputs: a receipt under the project's `receipts/` via `writeReceipt` (`_shared.mjs`) for gated verbs, a terminal summary, and an exit code: `0` PASSED, `1` FAILED, `2` usage error, `3` INCOMPLETE. `skip`/`warn`/`INCOMPLETE` never exit as PASSED.
- Check: `npm test && npm run selftest && npm run check:structure`. A new module must be listed below in the same change or the structure gate fails.

## Modules

Shared and self-check:

- `_shared.mjs` — `VERSION`, `PORTIFY_ROOT`, arg parsing, receipt writing/digest, summary printing. Every version bump touches this file.
- `selftest.mjs` — sabotage suite: proves gates fail on rigged inputs, plus version-sync and registry-consistency controls.

Project lifecycle:

- `init.mjs` — scaffold a port project and its typed contracts.
- `doctor.mjs` — feasibility audit over plan + source probes; never raises feasibility on device evidence alone.
- `validate.mjs` — contract/schema validation, minimum-version floor.
- `verify.mjs` — verification orchestration: lane selection, shared localization/evidence/bifrost checks, receipt + matrix stamping. Lane implementations live in `verify/`:
  - `verify/headless-lane.mjs` — headless artifact checks (branding, clean-shell, container-index, ELF/APK alignment).
  - `verify/android-lane.mjs` — adb/avd device lane under the foreground guard.
  - `verify/pc-lane.mjs` — native binary lane.
  - `verify/health-lane.mjs` — shared PortifyHealth + PERF evaluation for lanes.
  - `verify/scenario-file.mjs` — scenario file load/hash-lock/run wiring.
- `matrix.mjs` — 9-gate matrix inspection, manual gate updates, human signoff.
- `report.mjs` — single-file HTML dashboard from project state.
- `runtime.mjs` — runtime registry list/match against detected engine/ABI, plus official manual setup guidance; setup never downloads or installs tools.
- `paths.mjs` — path-family list/rank from `patterns/path-registry.json`.
- `pivot.mjs` — target pivot analysis and recording.
- `publish-check.mjs` — shell-only publication staging check; never pushes.
- `template.mjs` — template conformance runs and receipt import.
- `checkpoint.mjs` — local one-hash-one-query checkpoint request/verify.

Frontier, evidence, and trust:

- `frontier.mjs` — Frontier init/next/log/status/dossier/tool/calibrate over the experiment ledger.
- `oracle.mjs` — oracle add/lock/run/list.
- `sandbox.mjs` — sandbox policy/audit/doctor/escape-test/run.
- `verifier.mjs` — verifier init/status/rotate/run/sign-receipt/verify-receipt/checkpoint.
- `claims.mjs` — claims lint (project + templates).
- `promote.mjs` — promote candidates/apply.
- `memory.mjs` — cross-port memory list/search/add/retract/health.
- `bench.mjs` — Frontier Bench run.
- `migrate.mjs` — artifact schema migration check/apply.
  (These eight were one overloaded `oracle.mjs` until v3.11.1 Phase C; shared error exit is `failWithErrors` in `_shared.mjs`.)
- `evidence.mjs` — evidence bundle import/verify/list/show.
- `tools.mjs` — auditable tool registry list/show/resolve/preflight/run.

Domain tools:

- `cook.mjs` — asset cooker entry.
- `recipe.mjs` — `recipegame.json` generation for the companion pack converter.
- `export-controls.mjs` — compile `controls.json` to gptokeyb2 INI.
- `visual.mjs` — screenshot sanity/parity checks.
- `diverge.mjs` — first-divergence finder across checkpoint frames.
- `trace.mjs` — PortifyTrace hook verification.
- `shader-audit.mjs` — dumped/override shader audit.
- `loc.mjs` — localization init/extract/verify.
- `patch-check.mjs` — ordered patch-set audit.
- `patch.mjs` — patch bundle create/apply (non-native entries only).
- `re.mjs` — reverse-engineering progress init/progress/check.
