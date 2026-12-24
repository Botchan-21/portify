---
status: verified
verified_at: 2026-12-25
verified_against: 859bfd4 (v3.11.0 tree)
---

# Receipts — `receipts/gate-*.json` named-check verdicts

One JSON file per gated run (`gate-doctor.json`, `gate-verify-headless.json`, …) carrying named checks with pass/fail/warn/skip status, the producing CLI version, and a content digest; the receipt is the evidence a matrix gate points at.

## Why this shape

Verdicts must survive the terminal scrollback and be checkable by someone who was not there. Named checks make failures addressable ("`verify.container-index` failed because the sparsepck index is stale", not "verify failed"), the version stamp makes mixed-version receipt sets detectable, and the digest makes quiet edits detectable. `INCOMPLETE` is a first-class verdict with its own exit code (3) so "could not check" can never be read as "checked and passed".

## Shape

- Writer and digest: [`commands/_shared.mjs:268`](../../commands/_shared.mjs) (`writeReceipt`), [`commands/_shared.mjs:260`](../../commands/_shared.mjs) (`computeReceiptDigest`); mixed-version warning at [`commands/_shared.mjs:278`](../../commands/_shared.mjs).
- Contract: [`schemas/receipt.schema.json`](../../schemas/receipt.schema.json); object validation [`lib/schema.mjs:392`](../../lib/schema.mjs).
- Exit-code mapping lives in the dispatcher header: [`bin/portify.mjs:7`](../../bin/portify.mjs) (0 PASSED / 1 FAILED / 2 usage / 3 INCOMPLETE).
- Receipts can be verifier-signed and evidence-attached; see [oracle-and-verifier.md](./oracle-and-verifier.md) and [evidence-and-tools.md](./evidence-and-tools.md).

## Connected to

- Owns: one run's named checks and verdict.
- Owned by: the verb that ran; stored in the port project.
- Joins: [verification-matrix.md](./verification-matrix.md) (gates cite receipts), claims lint (prose must be receipt-supported).
- Looks like but is not: the matrix (accumulated verdicts across runs) or a log file (unstructured, unversioned, not evidence).

## If you change this

- Hits: `_shared.mjs` writer + receipt schema + every reader (report/dashboard, evidence attachment, claims support, template receipt import digest recomputation). Renaming a check id breaks downstream matching by name — treat check ids as stable API and add new ids instead.
- Does not hit: gate semantics in `lib/matrix.mjs`; a receipt format change does not change what `playable_ok` requires.

## Surfaces

Humans and agents audit runs from receipts; CI smoke checks demo receipts; imported template-conformance receipts are digest-verified before trust. See: [`schemas/receipt.schema.json`](../../schemas/receipt.schema.json), [../../references/evidence-trust.md](../../references/evidence-trust.md).
