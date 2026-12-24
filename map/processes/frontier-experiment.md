---
status: verified
verified_at: 2026-12-25
verified_against: 859bfd4 (v3.11.0 tree)
---

# Process: one Frontier experiment (predict → contained run → oracle resolve)

Input: a typed blocker no proven path clears. Output: a ledger entry resolved `confirmed` / `refuted` / `inconclusive` by a locked oracle, or an honest dossier when the budget exhausts.

## Movement

1. `frontier log` plans the experiment before it runs: hypothesis, assumption flipped, predicted outcome, oracle id, level L0–L6. The governor ([`lib/frontier-ledger.mjs:147`](../../lib/frontier-ledger.mjs)) refuses over-budget, repeated, or under-evidenced proposals; L3+ additionally requires valid sandbox gate evidence.
2. The oracle is locked before the run ([`lib/oracle.mjs:214`](../../lib/oracle.mjs)); hidden checkpoints stay with the verifier so the experimenter cannot tune to them.
3. Execution at L3+ happens only inside the proven sandbox backend; no backend means refusal, never host fallback. Tools used must be registered by hash (`frontier tool register`).
4. `frontier log --resolve` records observed vs predicted; `confirmed` is accepted only through the confirmation gate ([`lib/oracle.mjs:390`](../../lib/oracle.mjs)) — a passing locked oracle after the plan, signed when a verifier exists.
5. `frontier next` ranks the next move from ledger state; `frontier dossier` renders the exhaustion case. `FRONTIER_EXHAUSTED` without a dossier is invalid.

Consumes: [../objects/frontier-ledger.md](../objects/frontier-ledger.md), [../objects/oracle-and-verifier.md](../objects/oracle-and-verifier.md). Produces: resolved ledger entries; confirmed ones become promotion candidates ([promote-to-memory.md](./promote-to-memory.md)).

## If you change this

- Hits: governor rules change what every blocked port may attempt; confirmation rules change what "proven" means retroactively for stored ledgers. Bench scenarios (`lib/bench.mjs`) must still refuse the rigged cases.
- Does not hit: proven-path ports. Frontier machinery must never become a toll booth on the normal doctor→verify road.

See: [../../references/frontier.md](../../references/frontier.md), [../../references/sandbox-backends.md](../../references/sandbox-backends.md), [../../references/proof.md](../../references/proof.md).
