# references/ — playbook shelf catalog

One job: hold the load-on-demand playbooks an agent reads for the current stage and chosen path family. Load **one** playbook per decision, never the whole shelf. The stage protocol that decides when is [../SKILL.md](../SKILL.md); this file only routes within the shelf.

Adding a playbook: name it here and in `../llms.txt` in the same change, or `npm run check:structure` fails. That gate exists because this catalog once silently listed 13 of 27 playbooks.

## Paths and feasibility — choosing how to port

- `paths.md` — the 13 path families + `pivot-delta` modifier; generated table from `patterns/path-registry.json`, do not hand-edit the generated block.
- `compat-layer.md` — Wine/Box64/VKD3D-style compatibility layer path.
- `oracle-guided-reimpl.md` — clean-room reimplementation steered by a locked oracle.
- `console-static-recomp.md` — static recompilation of console binaries; black-screen diagnosis, stub debt, parity.
- `lazy-jit-and-direct-shim.md` — lazy JIT hybrid and direct ISA shim paths.
- `frontier.md` — Frontier Mode: blockers, experiment ledger, governor, dossier when no path is proven feasible.
- `sandbox-backends.md` — containment backends that unlock Frontier levels L3+.

## Runtime construction — building the port

- `lifecycle-pal-vfs.md` — SDL3 PAL, surface state machine, saves, watchdog, storage volumes.
- `asset-shader-pipeline.md` — asset cooker, ASTC/ETC2/KTX2, SPIR-V, shader fallback.
- `cooker-recipes.md` — per-engine cooker recipes (what to cook, what to ship loose).
- `lazy-streaming.md` — fixed GPU byte-budget LRU streaming for large asset sets.
- `logic-to-control.md` — verified input hooks, PortifyTrace, gyro/cursor paradigms.
- `stubbing-kit.md` — PC-to-Android SDK stubbing for Godot/Unity/RPG Maker/RGSS3.
- `container-index.md` — ZIP/PCK/RPA container-index honesty; why headless-passed builds force-closed on device.

## Verification and evidence — proving it works

- `testing-lanes.md` — headless/adb/avd/pc/parity lanes and the torture checklist.
- `performance.md` — PERF gate: frame-time telemetry, tier budgets, enforce-by-default rules.
- `runtime-conformance.md` — scenario runner, device fingerprint + per-gate provenance, template conformance, Win32 class profile.
- `evidence-trust.md` — computed T0/T1/T2 evidence trust and structured evidence IDs.
- `auditable-tools.md` — pinned tool registry, auditable runner, optional REA adapter.
- `bifrost-report.md` — Bifrost device reports as doctor/verify evidence (describes the device, never raises feasibility).
- `proof.md` — current proof state and honest boundaries of the Frontier machinery.
- `frontier-bench.md` — the synthetic Frontier Bench scenarios and scoring.

## Field rules — localization, memory, publishing

- `localization-3pass.md` — 3-pass localization contract enforced by `portify loc`.
- `field-enforcement.md` — gates that exist because field ports passed checks they should have failed.
- `publishing.md` — shell-only publication staging; what may leave the machine in a public repo.
- `memory.md` — cross-port memory tiers and human-approved promotion.

## Historical — provenance, not current rules

- `dogfood-3.4.0.md` — v3.4.0 dogfood friction log. Kept so the fixes it caused stay explainable; current proof state is `proof.md`.

## Check

`npm run check:structure` — every playbook above exists, is listed here and in `../llms.txt`, and every relative link in this shelf resolves.
