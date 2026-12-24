---
status: verified
verified_at: 2026-12-25
verified_against: 859bfd4 (v3.11.0 tree)
---

# Frontier ledger — blockers + hash-chained experiment log

The per-project `frontier/` state for ports no proven path fits: typed blockers (`FRONTIER` / `BLOCKED_PROVEN` / `FRONTIER_EXHAUSTED`) and an append-only, hash-chained ledger of experiments whose prediction is written before the result.

## Why this shape

When feasibility fails, the failure mode is an agent guessing in circles and reporting motion as progress. The ledger forces the opposite: a blocker must name its proof type (legal / missing_input / physical) to count as proven-blocked, each experiment declares the assumption it flips and the predicted outcome before running, a governor enforces level/budget discipline (L3+ stays locked until sandbox gate evidence exists), and `confirmed` can only come from a locked oracle verdict. The hash chain makes retro-edited predictions detectable.

## Shape

- Blocker taxonomy and feasibility derivation: [`lib/frontier.mjs:11`](../../lib/frontier.mjs), [`lib/frontier.mjs:201`](../../lib/frontier.mjs); contract [`schemas/blockers.schema.json`](../../schemas/blockers.schema.json).
- Ledger load/parse/verify chain: [`lib/frontier-ledger.mjs:50`](../../lib/frontier-ledger.mjs), [`lib/frontier-ledger.mjs:91`](../../lib/frontier-ledger.mjs); governor [`lib/frontier-ledger.mjs:147`](../../lib/frontier-ledger.mjs); append/resolve [`lib/frontier-ledger.mjs:240`](../../lib/frontier-ledger.mjs), [`lib/frontier-ledger.mjs:268`](../../lib/frontier-ledger.mjs).
- Verb surface: [`commands/frontier.mjs:85`](../../commands/frontier.mjs). Budget contract: [`schemas/frontier-budget.schema.json`](../../schemas/frontier-budget.schema.json).

## Connected to

- Owns: blocker state and experiment history for one project.
- Owned by: the port project (`frontier/`); this repo owns the machinery.
- Joins: [oracle-and-verifier.md](./oracle-and-verifier.md) (confirmation gate), [../processes/frontier-experiment.md](../processes/frontier-experiment.md), [../processes/promote-to-memory.md](../processes/promote-to-memory.md) (only confirmed experiments are promotable).
- Looks like but is not: the verification matrix (product verdicts) or cross-port memory (lessons after promotion; the ledger is one project's raw history).

## If you change this

- Hits: ledger entry shape is hash-chained history — changing it invalidates verification of existing project ledgers unless `verifyLedger` and migration handle both shapes. Governor changes hit bench scenarios and the sandbox unlock rule.
- Does not hit: doctor's feasibility values for proven paths; Frontier is the escalation when those run out, not a replacement verdict.

## Surfaces

The agent running a blocked port, and the human reading the dossier when Frontier exhausts. See: [../../references/frontier.md](../../references/frontier.md), [../../references/proof.md](../../references/proof.md).
