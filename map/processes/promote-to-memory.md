---
status: verified
verified_at: 2026-12-25
verified_against: 859bfd4 (v3.11.0 tree)
---

# Process: promote a confirmed lesson to memory (human-approved, never automatic)

Input: a Frontier experiment resolved `confirmed` by a locked oracle. Output: either a cross-port memory entry (T3 store outside the repo) or a `patterns/promoted.json` proposal for PR review (T2), each stamped with provenance and the approving human.

## Movement

1. `promote candidates` lists only eligible experiments — confirmed, oracle-locked, signed when a verifier exists — with ineligibility reasons for the rest ([`lib/promote.mjs:47`](../../lib/promote.mjs)). This step is read-only.
2. A human approves per entry: `promote apply --approved-by <name>` is mandatory ([`lib/promote.mjs:140`](../../lib/promote.mjs)); there is no auto-promotion path and adding one is a design change, not a convenience flag.
3. Memory entries carry provenance and conflict rules: same assumption + same path family + different resolution is refused until a human supersedes or retracts ([`lib/memory.mjs:79`](../../lib/memory.mjs)); secret-like material and duplicates are rejected.
4. Later, `frontier next` may surface memory as a suggestion. Suggestions never override oracle, gate, or governor verdicts.
5. `memory health` reports active/superseded/retracted, conflicts, and stale entries; unhealthy exits non-zero.

Consumes: [../objects/frontier-ledger.md](../objects/frontier-ledger.md), [../objects/oracle-and-verifier.md](../objects/oracle-and-verifier.md). Produces: T3 memory entries or a T2 pattern proposal; the ledger itself is never rewritten by promotion.

## If you change this

- Hits: eligibility rules decide what the system is allowed to "learn"; loosening them poisons every future port that trusts memory. Entry shape changes hit the T3 store on user machines (`~/.portify/memory/`), which this repo cannot migrate by shipping code alone.
- Does not hit: per-project `MEMORY.md` stamped from templates — a different store with no promotion rules.

See: [../../references/memory.md](../../references/memory.md), [`schemas/memory-entry.schema.json`](../../schemas/memory-entry.schema.json).
