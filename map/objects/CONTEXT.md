# map/objects/ — noun cards catalog

One card per durable noun an editor asks about, clustered by how the question is asked, not by folder layout. Each card: one sentence, why this shape, shape with `path:line` citations, connections, Hits / Does-not-hit, surfaces. A new card must be named here in the same change or `npm run check:structure` fails.

## Project state (what a port project holds)

- `port-contracts.md` — `port-plan.json` / `port-profile.json` / `controls.json`: the typed contracts every verb reads.
- `verification-matrix.md` — the 9-gate matrix, per-gate provenance, `playable_ok`, human signoff.
- `receipts.md` — gate receipts: named checks, digests, version stamps, exit-code honesty.

## Frontier and trust (how blocked work stays honest)

- `frontier-ledger.md` — blockers + hash-chained experiment ledger + governor.
- `oracle-and-verifier.md` — locked oracles, signed verdicts, sandbox gate evidence.
- `evidence-and-tools.md` — evidence bundles (T0/T1/T2) and the pinned auditable tool registry.

## Factory data (what ships in this repo)

- `contracts-and-registries.md` — every `schemas/*.json` contract and `patterns/*.json` registry, and which code owns each.
- `shells-and-templates.md` — shell templates, controls/SDK/cooker/publishing payload, conformance fixture.
