# CONTEXT.md — Portify in one screen

Portify is three things at once, and the structure serves all three:

1. **An installable Agent Skill** — `SKILL.md` at the root with `references/`, `assets/`, and `scripts/` shelves, per Agent Skills convention.
2. **A deterministic CLI product** — `bin/portify.mjs` dispatching to `commands/`, logic in `lib/`, data contracts in `schemas/` + `patterns/`, zero npm dependencies, Node 20+.
3. **A repo agents edit** — cataloged ICM-style (Interpretable Context Methodology): [AGENTS.md](./AGENTS.md) routes, this file maps, each working folder carries a `CONTEXT.md` contract, and [map/](./map/AGENTS.md) answers "what moves if I change X".

Deliberate deviation from textbook ICM: no numbered stage folders (`01_…`, `02_…`) and no `_shared/`/`_tools/` renames. The porting sequence already lives as the stage protocol in [SKILL.md](./SKILL.md), the factory shelves already exist under their conventional names, and runtime paths are referenced by code and by consumers outside this tree. Renumbering would break the skill install and the CLI to buy tidiness. The catalog layer is where ICM pays here, so that is what was built (v3.11.1).

## The tree

| Area | Role | Contract / catalog |
| --- | --- | --- |
| `AGENTS.md`, `CLAUDE.md`, `llms.txt` | Catalog: routing only, no payload (`CLAUDE.md` is a one-line pointer) | — |
| `SKILL.md` | Contract: stage protocol + 9 invariants for the agent running a port | — |
| `SPEC.md`, `README.md`, `docs/TUTORIAL.md`, `REFERENCES.md` | Factory documents: specification, front door, tutorial, lineage essay | One home per fact; see [map/](./map/AGENTS.md) |
| `references/` | Factory shelf: 27 playbooks, load one on demand | [references/CONTEXT.md](./references/CONTEXT.md) |
| `schemas/`, `patterns/` | Factory data: JSON contracts + registries (paths, tools, runtimes, tiers) | [map/objects/contracts-and-registries.md](./map/objects/contracts-and-registries.md) |
| `templates/`, `assets/` | Factory payload copied into port projects (shells, controls, SDK, dashboard) | [map/objects/shells-and-templates.md](./map/objects/shells-and-templates.md) |
| `bin/`, `commands/`, `mcp/` | Runtime entry points; one command module per CLI verb | [commands/CONTEXT.md](./commands/CONTEXT.md) |
| `lib/` | Runtime logic: probes, gates, frontier, evidence, localization | [lib/CONTEXT.md](./lib/CONTEXT.md) |
| `scripts/`, `test/` | Checks: regression suite, sabotage selftest, corpus replay, structure gate | [test/CONTEXT.md](./test/CONTEXT.md) |
| `examples/demo-port/` | Product kept as fixture: a frozen demo project with receipts | Labeled fixture; not a live port |
| `metrics/` | Product: per-release pilot records (`UNMEASURED` stays `UNMEASURED`) | Historical; thresholds in `metrics/thresholds.lock` |
| `map/` | System map: object/process cards + change-impact index | [map/AGENTS.md](./map/AGENTS.md) |
| `docs/history/` | Archive: dead session notes kept for provenance, never current rules | — |

## The work that flows through it

A port run is a gated sequence (full protocol in [SKILL.md](./SKILL.md)): `doctor` feasibility → typed contracts (`port-plan.json`, `port-profile.json`, `controls.json`) → implementation along one of the 13 path families in `patterns/path-registry.json` → `verify` lanes writing receipts → 9-gate `verification-matrix.json` → human signoff. Blocked ports escalate to Frontier Mode (blockers, hash-chained experiment ledger, locked oracles) instead of guessing. Every step ends at a check whose verdict is a file: a receipt, a matrix gate, an oracle verdict. `skip`/`warn`/`INCOMPLETE` never read as `PASSED`.

## Universes

- **Live** — everything in the table above except the rows marked historical/fixture. Implement and cite against these.
- **Leftover** — `metrics/pilot-*.json` (per-release pilot state), `references/dogfood-3.4.0.md` (friction log, not current rules), `examples/demo-port/receipts/` (frozen demo verdicts). Read for provenance; do not implement against them.
- **Ghost** — named but not present until a run creates them: `patterns/promoted.json` (written only by an approved `promote apply --to pattern`), per-project `frontier/` state, and the archived `docs/history/recovery-ct-v3.0.0.md` (a completed v3.0.0 session note; it describes no current behavior).

## Status lives on disk

Current version: `package.json` + `commands/_shared.mjs` `VERSION` (kept in sync by the selftest version-sync control). Release history and honest limits: [CHANGELOG.md](./CHANGELOG.md). What is proven vs `UNMEASURED`: the latest `metrics/pilot-*.json`. Catalog honesty: `npm run check:structure` fails if a shelf item is missing from its catalog or a catalog link stops resolving.
