---
status: verified
verified_at: 2026-12-25
verified_against: 859bfd4 (v3.11.0 tree)
---

# Process: doctor → plan (feasibility into typed contracts)

Input: a port project (maybe just scaffolded) plus optionally the user's legal source copy. Output: a feasibility verdict receipt and a plan whose declarations match inspected evidence — or typed blockers that escalate to Frontier instead of a hopeful guess.

## Movement

1. `init` scaffolds contracts when the project is new ([`commands/init.mjs:345`](../../commands/init.mjs)); existing projects keep their contracts and are migrated, not overwritten.
2. `doctor` probes the source (engine/format/ABI/container/class profiles) via the `lib/probes.mjs` facade (format families in `lib/probes/`) and siblings; unreadable or absent source caps the verdict — doctor without `--source` cannot claim more than CONDITIONAL.
3. Feasibility derives from blockers and registry verdicts, not from a hand list: code-origin verdicts come from `patterns/path-registry.json` ([`lib/paths.mjs:62`](../../lib/paths.mjs)), feasibility from [`lib/frontier.mjs:201`](../../lib/frontier.mjs). Device evidence (Bifrost report, tier) can lower feasibility, never raise it.
4. Encrypted/unlicensed inputs are `BLOCKED_PROVEN` with proof type `missing_input`; other blockers are `FRONTIER` with ranked paths. `infeasible` is never emitted.
5. The agent writes/updates `port-plan.json` declarations to match the verdict; `validate` refuses contracts that contradict schema, registry, or version floor.

Consumes: [../objects/port-contracts.md](../objects/port-contracts.md), [../objects/contracts-and-registries.md](../objects/contracts-and-registries.md). Produces: doctor receipt ([../objects/receipts.md](../objects/receipts.md)), plan declarations, or blockers for [frontier-experiment.md](./frontier-experiment.md).

## If you change this

- Hits: probe accuracy claims (a probe proves only what it inspected — PE imports are not runtime behavior), blocker taxonomy, ranked-path output, doctor receipt check ids. A new probe needs a sabotage test with the input class that used to slip through.
- Does not hit: matrix gates. Feasible ≠ playable; every gate still starts `not_run`.

See: [`commands/doctor.mjs:17`](../../commands/doctor.mjs), [../../references/paths.md](../../references/paths.md), [../../references/frontier.md](../../references/frontier.md).
