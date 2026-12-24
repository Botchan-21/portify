---
status: verified
verified_at: 2026-12-25
verified_against: 859bfd4 (v3.11.0 tree)
---

# Oracle and verifier — locked checks, signed verdicts, sandbox gate

Three trust mechanisms that share one idea — the thing being judged cannot also be the judge: hash-locked oracles decide experiment confirmation, an Ed25519 verifier (private key outside the workspace) signs verdicts/receipts, and per-machine sandbox gate evidence unlocks Frontier levels L3+.

## Why this shape

An agent that can edit its own success criterion after seeing the result will eventually pass everything. Locking hashes the oracle definition and its backing files before experiments run; hidden checkpoints keep the definition with the verifier so the working agent cannot tune to it; signatures prove which key holder attested (not that the oracle was right — that limit is stated, not hidden); sandbox evidence is bound to backend + policy hash so a stale or borrowed "contained" claim expires instead of unlocking dangerous levels forever.

## Shape

- Oracle kinds, registry, lock, integrity, run, confirmation gate: [`lib/oracle.mjs:23`](../../lib/oracle.mjs), [`lib/oracle.mjs:214`](../../lib/oracle.mjs), [`lib/oracle.mjs:235`](../../lib/oracle.mjs), [`lib/oracle.mjs:278`](../../lib/oracle.mjs), [`lib/oracle.mjs:390`](../../lib/oracle.mjs).
- Verifier init (refuses keys inside the workspace), signing: [`lib/verifier.mjs:57`](../../lib/verifier.mjs), [`lib/verifier.mjs:94`](../../lib/verifier.mjs).
- Sandbox policy/backend/escape evidence: [`lib/sandbox.mjs`](../../lib/sandbox.mjs), [`lib/sandbox-backend.mjs`](../../lib/sandbox-backend.mjs), [`lib/sandbox-escape.mjs`](../../lib/sandbox-escape.mjs). No backend means refusal, never host fallback.
- Verb surface is one module per verb since v3.11.1 Phase C: [`commands/oracle.mjs`](../../commands/oracle.mjs), `commands/sandbox.mjs`, `commands/verifier.mjs` (plus claims/promote/memory/bench/migrate siblings).

## Connected to

- Owns: what counts as proof for an experiment, and who attested it.
- Joins: [frontier-ledger.md](./frontier-ledger.md) (confirmation gate reads verdicts), [receipts.md](./receipts.md) (sign-receipt/verify-receipt), [evidence-and-tools.md](./evidence-and-tools.md) (signed vs unsigned trust tiers).
- Looks like but is not: a matrix gate (product verdict) or the structure gate in `scripts/check-structure.mjs` (repo catalog honesty; unrelated mechanism, similar name).

## If you change this

- Hits: lock-hash composition invalidates every existing locked oracle if changed without versioning; key-location rules are a security boundary, not a preference; sandbox gate evidence shape changes re-lock L3+ on every machine until escape-test re-runs. Each needs a migration or an explicit re-lock/re-run story in the changelog.
- Does not hit: ordinary verify lanes — a port on a proven path never needs an oracle, a verifier, or a sandbox.

## Surfaces

Frontier runs, hidden-checkpoint holders, and anyone auditing why an experiment counts as confirmed. See: [../../references/frontier.md](../../references/frontier.md), [../../references/sandbox-backends.md](../../references/sandbox-backends.md), [../../references/proof.md](../../references/proof.md).
