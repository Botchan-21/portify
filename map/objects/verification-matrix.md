---
status: verified
verified_at: 2026-12-25
verified_against: 859bfd4 (v3.11.0 tree)
---

# Verification matrix — `verification-matrix.json`, 9 gates, `playable_ok`

The per-project verdict ledger: nine gates (`BOOT VISUAL INPUT AUDIO VIDEO LIFECYCLE PARITY SOAK PERF`), each with status, reason, receipt pointer, and device provenance; `playable_ok` is recomputed from gates plus human signoff, never set directly.

## Why this shape

A port is "done" exactly when this file says so, so the file must be hard to lie to: gates start `not_run`, `playable_ok` starts false, BOOT+PERF passes require physical-device provenance, legacy matrices without provenance read as `unknown` and lapse `playable_ok` until re-proven, and the CLI cannot grant signoff. Each tightening came from a field port that passed a weaker shape and failed on a real device.

## Shape

- Gate set and schema version: [`lib/matrix.mjs:10`](../../lib/matrix.mjs); default matrix with signoff block: [`lib/matrix.mjs:17`](../../lib/matrix.mjs).
- Physical-provenance gates and the recomputation rule: [`lib/matrix.mjs:57`](../../lib/matrix.mjs), [`lib/matrix.mjs:76`](../../lib/matrix.mjs).
- Updates go through [`lib/matrix.mjs:129`](../../lib/matrix.mjs) (`updateMatrix`) so staleness (commit/APK sha drift) is annotated, not silently carried: [`lib/matrix.mjs:94`](../../lib/matrix.mjs).
- Contract: [`schemas/matrix.schema.json`](../../schemas/matrix.schema.json). Manual inspection/signoff verb: [`commands/matrix.mjs:8`](../../commands/matrix.mjs).

## Connected to

- Owns: gate verdicts and the `playable_ok` derivation.
- Owned by: the port project; written by verify lanes and the `matrix` verb.
- Joins: [receipts.md](./receipts.md) (each gate points at its evidence receipt), [port-contracts.md](./port-contracts.md) (plan expectations decide what gates must prove).
- Looks like but is not: a receipt (one run's checks) or the dashboard (a rendering of this file, not a source).

## If you change this

- Hits: `lib/matrix.mjs` + schema + verify-lane evidence stamping + `commands/validate.mjs` gate-drift list + claims lint support rules + migration for existing matrices. Adding a gate lapses every existing `playable_ok` until that gate is proven or declared `not_applicable` with reason — that is intended, and the changelog must say so.
- Does not hit: doctor feasibility (a plan can be feasible with every gate `not_run`) or Frontier blockers (a different ledger for a different question).

## Surfaces

Agents and humans read it to answer "is this port done"; `report` renders it; claims lint refuses prose the matrix does not support. See: [`lib/matrix.mjs`](../../lib/matrix.mjs), [../../references/testing-lanes.md](../../references/testing-lanes.md).
