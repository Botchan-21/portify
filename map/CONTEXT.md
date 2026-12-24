# map/CONTEXT.md — how to walk the system map

The subject tree stays the source of truth; this map cites it and never becomes a second spec. Start at [AGENTS.md](./AGENTS.md) for routing, or jump straight to [effects/CONTEXT.md](./effects/CONTEXT.md) if you already know what you are changing.

## Universes

- **Live** — wired and in force: all of `bin/ commands/ lib/ schemas/ patterns/ templates/ references/` plus the catalog layer (`AGENTS.md`, `CONTEXT.md`, this map). Cards describe live nouns only.
- **Leftover** — present, no longer the main path: `metrics/pilot-*.json`, `references/dogfood-3.4.0.md`, `examples/demo-port/receipts/`. Provenance, not implementation targets.
- **Ghost** — named, not wired until a run creates it: `patterns/promoted.json`, per-project `frontier/` state, `docs/history/recovery-ct-v3.0.0.md`. Do not implement against ghosts.

## Name collisions (product word ≠ file word, stated once)

- `REFERENCES.md` (lineage essay) vs `references/` (playbook shelf).
- "Gate" means three things: a matrix gate (`BOOT`…`PERF`, [objects/verification-matrix.md](./objects/verification-matrix.md)), a receipt check inside a lane run ([objects/receipts.md](./objects/receipts.md)), and the sandbox gate evidence that unlocks Frontier L3+ ([objects/oracle-and-verifier.md](./objects/oracle-and-verifier.md)). Cards say which one they mean.
- "Memory" means cross-port memory (`lib/memory.mjs`, tiers T1–T3) and also the per-project `MEMORY.md` stamped from `templates/MEMORY.template.md`. Different stores, different rules.
- "Template" means shell/template payload under `templates/` and also the conformance fixture under `templates/conformance/`. See [objects/shells-and-templates.md](./objects/shells-and-templates.md).
- `lib/probes.mjs` and `commands/verify.mjs` are facades/orchestrators: probe implementations live in `lib/probes/`, verify lanes in `commands/verify/`. Editing the facade alone changes no behavior.

## One home per fact (document layer)

| Fact | Home | Everywhere else |
| --- | --- | --- |
| Agent protocol + invariants | `SKILL.md` | Summary or link |
| Contract/schema detail | `SPEC.md` + `schemas/*.json` (schema wins) | Summary or link |
| Front door + quickstart | `README.md` | — |
| Walkthrough | `docs/TUTORIAL.md` | — |
| Lineage/attribution | `REFERENCES.md` | — |
| Release history + honest limits | `CHANGELOG.md` + latest `metrics/pilot-*.json` | README "New in…" is a summary, not the record |
| Playbook/command/module catalogs | `references/CONTEXT.md`, `commands/CONTEXT.md`, `lib/CONTEXT.md`, `llms.txt` | Held honest by `npm run check:structure` |
| Path-family count and table | `patterns/path-registry.json` | Generated blocks only; held by the path-consistency control |
| Version string | `package.json` + `commands/_shared.mjs` | Headers held by the selftest version-sync control |
| Change impact | This map | — |

Known unenforced duplication: feature prose repeated across `README.md`, `CHANGELOG.md`, and the owning `references/*.md` playbook. The rule above assigns the home; the structure gate cannot yet prove prose stayed summary-sized. Treat README feature claims as pointers and verify against the playbook/changelog before citing them.

## Check

`npm run check:structure` (catalog completeness + link resolution), then the walk test: from `../AGENTS.md`, reach the right card in two hops; from a card, reach source in one; entry + hub + one card stays a small load, not a tree slurp.
