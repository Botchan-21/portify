# Frontier Mode Playbook (`portify`)

Load this playbook when `portify doctor` reports feasibility `frontier`, or when a blocker has no known resolution in `patterns/path-registry.json`.

## Status model

| Status | Meaning | Requirement |
| :--- | :--- | :--- |
| `feasible` / `conditional` | A known route exists (conditional = with explicit Gate 1 choices) | Doctor receipt |
| `blocked_proven` | Impossible, and proven | Every blocker carries a typed proof: `legal` (DRM/encryption without a lawful key), `missing_input` (user files absent), or `physical` (measured hardware limit). Without a proof record the validator rejects this status. |
| `frontier` | No known route, impossibility **not** proven | Blockers listed with `evidence_level` (`observed` / `inferred` / `assumed`) and `resolution_known: false` |
| `frontier_exhausted` | Budget spent without a route | A negative-result dossier is mandatory |

The bare word `infeasible` is a legacy receipt value. It is read as `blocked_proven` with `proof: "legacy"` and must be re-reviewed; doctor never emits it.

## Rules

1. **Never stop at the first blocker, and never report a bare `infeasible`.** A blocker without a typed proof is `FRONTIER`.
2. **Never silently break a declared constraint.** Relaxation still needs an explicit Gate 1 choice, exactly as before.
3. **Check the living routes first.** `portify paths rank --project <dir>` ranks every registry family for the game and marks which are closed by active blocker signatures. A blocker with `resolution_known: true` means the registry already holds a route — take it or record why not.
4. **Audit assumptions before touching code.** For each frontier blocker write what is assumed true, the evidence level, what changes if the assumption is wrong, and the cheapest experiment that could flip it.
5. **Legal blockers are terminal.** DRM or encryption without a lawful key is `BLOCKED_PROVEN` (`legal`). Do not attempt bypass, do not fetch leaked builds or stolen assets, and never commit copyrighted assets. The lawful exits are an unencrypted source the user owns or a DRM-free SKU.
6. **`remote-stream` is not a port.** It is a playable fallback and a reference-frame source for oracles; never claim local execution from streamed frames.

## Doctor v2 output

`receipts/gate-doctor.json` carries, in addition to the existing checks:

- `feasibility`: `feasible` | `conditional` | `frontier` | `blocked_proven` | `frontier_exhausted`
- `blockers[]`: `{ id, claim, assumed_because, evidence_level, resolution_known, status, signature, check_id, flipped_assumptions, proof, budget_ref }` (schema: `schemas/blockers.schema.json`)
- `ranked_paths[]`: every family with score, `alive` flag, `blocked_by` signatures, and reasons

## What lands next

The experiment ledger, budget governor, and oracle locking arrive in the following phases. Until then, frontier work is limited to assumption audits and cheap probes (L0–L2), recorded in `HANDOFF.md` with the blocker id, the assumption flipped, the prediction made before the result, and the oracle verdict.
