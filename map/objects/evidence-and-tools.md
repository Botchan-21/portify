---
status: verified
verified_at: 2026-12-25
verified_against: 859bfd4 (v3.11.0 tree)
---

# Evidence and tools — bundles, trust tiers, pinned tool registry

How external tool output becomes admissible evidence: tools are pinned in a registry with provenance, runs execute through an auditable runner (scrubbed environment, redaction, recorded digest), and results import as evidence bundles whose T0/T1/T2 trust is computed by Portify, never self-declared by the tool.

## Why this shape

Field feedback showed "the tool said so" collapsing into proof. The registry pins identity and version (a version pin alone does not prove package integrity, so integrity/catalog digests are recorded and drift is a named failure), the runner records what actually executed, and trust tiers separate "a file exists" from "a pinned tool produced it under audit" from "a verifier signed it". Unsigned T2 and signed T2 are different claims and stay labeled different.

## Shape

- Bundle identity/validation/trust assessment/import: [`lib/evidence.mjs:88`](../../lib/evidence.mjs), [`lib/evidence.mjs:92`](../../lib/evidence.mjs), [`lib/evidence.mjs:204`](../../lib/evidence.mjs), [`lib/evidence.mjs:341`](../../lib/evidence.mjs). Contract: [`schemas/evidence-bundle.schema.json`](../../schemas/evidence-bundle.schema.json).
- Registry load/validate/resolve/preflight: [`lib/tool-registry.mjs:18`](../../lib/tool-registry.mjs), [`lib/tool-registry.mjs:22`](../../lib/tool-registry.mjs), [`lib/tool-registry.mjs:144`](../../lib/tool-registry.mjs); data [`patterns/tool-registry.json`](../../patterns/tool-registry.json), contract [`schemas/tool-registry.schema.json`](../../schemas/tool-registry.schema.json), run record [`schemas/tool-run.schema.json`](../../schemas/tool-run.schema.json).
- Runner: [`lib/tool-runner.mjs`](../../lib/tool-runner.mjs); receipt attachment: [`lib/evidence-integration.mjs`](../../lib/evidence-integration.mjs); optional REA adapter [`lib/adapters/rea.mjs`](../../lib/adapters/rea.mjs) (unsupported Node runtime is an honest refusal, core stays Node 20+).
- Static recompiler adapters [`lib/adapters/n64recomp.mjs`](../../lib/adapters/n64recomp.mjs) and [`lib/adapters/ps2recomp.mjs`](../../lib/adapters/ps2recomp.mjs) validate platform-specific inputs and hash generated source output; neither claims host build/runtime/playability.
- The PS2 adapter exposes `ps2_analyzer` only as an experimental fallback; generated TOML is checked for required paths, matching ELF identity, and a safe empty output directory, not treated as reviewed Ghidra analysis.
- PS2Recomp's Ghidra CSV handoff is imported through a versioned contract that validates function intervals and records the CSV and supplied ELF hashes. This records the ELF supplied at import time; it does not prove which binary was loaded in Ghidra.
- DolRecomp is experimental for standalone GameCube/Wii DOL codegen only; DOL validation and recursive generated-file inventories do not cover REL/RPX or prove a runnable host port.

## Connected to

- Owns: admissibility and trust labeling of external evidence.
- Joins: [receipts.md](./receipts.md) (evidence refs attach to receipts), [oracle-and-verifier.md](./oracle-and-verifier.md) (signing raises trust), doctor/verify required-evidence checks.
- Looks like but is not: a Bifrost device report (device description with its own strict validator; never raises feasibility) or a playbook claim (prose, linted against receipts).

## If you change this

- Hits: bundle identity composition (existing bundle ids), trust computation (every stored bundle's tier), registry pin format (preflight on user machines), adapter mappings. Trust-rule changes are verdict changes: changelog must call them breaking if a previously admissible bundle drops a tier.
- Does not hit: core gates with no required evidence; evidence is additive proof, not a new matrix gate.

## Surfaces

Agents importing tool results, humans auditing provenance, CI proving catalog drift is caught. See: [../../references/auditable-tools.md](../../references/auditable-tools.md), [../../references/evidence-trust.md](../../references/evidence-trust.md).
