---
status: verified
verified_at: 2026-12-25
verified_against: 859bfd4 (v3.11.0 tree)
---

# Contracts and registries — `schemas/` + `patterns/`

The factory data layer: JSON schemas define every artifact shape the CLI reads or writes, and pattern registries hold the living catalogs (path families, tools, runtimes, tiers, quirks) that code derives verdicts from instead of hand-copied lists.

## Why this shape

Every drift bug in this repo's history has the same root: a fact copied into a second place (a whitelist beside a registry, an enum in docs beside a schema, a catalog in `llms.txt` beside the shelf). Schemas and registries are the one home; code loads them ([`lib/schema.mjs:61`](../../lib/schema.mjs), [`lib/paths.mjs:32`](../../lib/paths.mjs)), docs generate from them or get checked against them, and `npm run check:structure` fails when a file below is not named on this card.

## Schemas (`schemas/`)

- `schemas/port-plan.schema.json` — plan intent; see [port-contracts.md](./port-contracts.md).
- `schemas/port-profile.schema.json` — facts/evidence profile.
- `schemas/controls.schema.json` — control layout and state stack.
- `schemas/matrix.schema.json` — 9-gate matrix; see [verification-matrix.md](./verification-matrix.md).
- `schemas/receipt.schema.json` — gate receipts; see [receipts.md](./receipts.md).
- `schemas/blockers.schema.json` — Frontier blockers; see [frontier-ledger.md](./frontier-ledger.md).
- `schemas/frontier-budget.schema.json` — experiment budget/governor limits.
- `schemas/evidence-bundle.schema.json` — evidence bundles; see [evidence-and-tools.md](./evidence-and-tools.md).
- `schemas/tool-registry.schema.json` — pinned tool registry shape.
- `schemas/tool-run.schema.json` — auditable tool run record, including additional input hashes and generated output inventories.
- `schemas/n64recomp-output.schema.json` — hash-only N64Recomp generated-output inventory.
- `schemas/ps2recomp-output.schema.json` — hash-only PS2Recomp generated-output inventory.
- `schemas/ps2-analyzer-output.schema.json` — PS2 analyzer TOML inventory plus semantic input/output path validation.
- `schemas/ps2-ghidra-map.schema.json` — versioned PS2Recomp Ghidra CSV import with function ranges and ELF/map hashes.
- `schemas/dolrecomp-output.schema.json` — recursive, hash-only inventory for generated GameCube/Wii C output.
- `schemas/xenonrecomp-output.schema.json` — hash-only inventory for generated Xbox 360 C++ output (fixed headers/mapping plus ppc_recomp units).
- `schemas/ghidra-function-export.schema.json` — validated headless function-export inventory (Name,Start,End,Size CSV, completeness sentinel gated in the adapter).
- `schemas/pilot-ledger.schema.json` — per-capability pilot evidence ledger (L0-L6, MEASURED/BLOCKED_PROVEN/UNMEASURED) referenced by registry pilot claims.
- `schemas/recomp-chain.schema.json` — downstream host-build/boot/parity/PERF evidence chain bound to a codegen tool-run; validator computes the defensible level.
- `schemas/class-profiles.schema.json` — Electron/.NET/Win32 class profiles.
- `schemas/scenario.schema.json` — verification scenario steps.
- `schemas/localization.schema.json` — localization contract, chunks, coverage.
- `schemas/checkpoints.schema.json` — named visual/parity checkpoints.
- `schemas/memory-entry.schema.json` — cross-port memory entry with provenance.
- `schemas/path-registry.schema.json` — shape of the path registry below.
- `schemas/recipegame.schema.json` — export recipe consumed by portify-pack (external consumer).
- `schemas/recomp-progress.schema.json` — recompilation progress tracker.

## Registries (`patterns/`)

- `patterns/path-registry.json` — 13 path families + `pivot-delta`, axes, maturity, `code_origin_compat` verdicts. Single source for path ids everywhere; generated doc blocks regenerate via `scripts/generate-path-docs.mjs`, never hand-edit.
- `patterns/tool-registry.json` — pinned tools, capabilities, integrity/catalog identity.
- `patterns/runtime-registry.json` — version-pinned engine runtimes/shells matched by `runtime`.
- `patterns/class-profiles.json` — class-profile definitions doctor evaluates.
- `patterns/soc-tiers.json` — SoC tiers and provisional frame-time budgets (provisional until calibration entries prove otherwise; never auto-flipped).
- `patterns/failure-patterns.json` — living failure-pattern library matched against symptoms.
- `patterns/mobile-gpu-quirks.json` — GPU/driver quirk database (entries need reporter data; do not invent quirks).
- `patterns/recomp-ecosystem.json` — recompilation ecosystem platforms and maturity.

Ghost: `patterns/promoted.json` does not exist until an approved `promote apply --to pattern` writes a proposal for PR review. Do not create it by hand.

## If you change this

- Hits: schema changes hit existing user projects (migration or honest refusal via [`lib/migrate.mjs`](../../lib/migrate.mjs)), validators in `lib/schema.mjs`, fixtures, and SPEC. Registry changes hit every derived verdict and generated doc block. Adding a file here without naming it on this card fails the structure gate — deliberately.
- Does not hit: playbook prose, unless the change alters a rule a playbook states; then the playbook is part of the same change.

## Surfaces

Code loads these at runtime; agents read the path registry to choose a path; external consumers read `recipegame` output. See: [../../references/paths.md](../../references/paths.md), [../effects/CONTEXT.md](../effects/CONTEXT.md).
