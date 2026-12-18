# Changelog

## 3.1.0 — Frontier Mode

Portify no longer stops at `infeasible` exactly where the problem gets
interesting. A blocker is now `FRONTIER` (no known route, impossibility not
proven), `BLOCKED_PROVEN` (typed proof required: `legal`, `missing_input`,
or `physical`), or `FRONTIER_EXHAUSTED` (budget spent, negative-result
dossier mandatory).

### Added

- **Path registry** (`patterns/path-registry.json`): single source of truth
  for 13 path families + the `pivot-delta` modifier, across five axes
  (execution, services, content, provenance, maturity). Five new families:
  `compat-layer`, `managed-vm-relocation`, `oracle-guided-reimpl`,
  `guest-os-virtualization`, `remote-stream`. `portify paths list|rank`;
  generated docs table with selftest drift detection.
- **Doctor v2**: feasibility is `feasible` / `conditional` / `frontier` /
  `blocked_proven` / `frontier_exhausted` (legacy `infeasible` still read,
  never emitted). Doctor receipts carry `blockers[]` with typed proofs and
  `ranked_paths[]` showing every living route.
- **Frontier experiment cycle**: `portify frontier init|next|log|status|dossier`.
  Append-only hash-chained ledger (`frontier/experiments.jsonl`), prediction
  written before the result, anti-loop governor (one new observed fact per
  variant, structural-distance rule, no-progress window), per-level budgets
  L0–L6 with **L3+ locked in code** until the sandbox gate passes, and
  generated negative-result dossiers.
- **Oracle integrity**: `portify oracle add|lock|run|list`. Oracles are
  hash-locked with every file they depend on; verdicts append under the lock
  hash; a hypothesis is only `confirmed` by a passing verdict from its
  locked oracle.
- **Sandbox policy/audit**: `portify sandbox policy|audit` — versioned
  policy (egress/DNS deny, oracle mount `none`, research/experiment phase
  split), workspace secret scan, honest unpassed gate.
- **Playbooks**: `references/frontier.md`, `references/compat-layer.md`,
  `references/oracle-guided-reimpl.md`; SKILL invariants #7 (Oracle
  Integrity) and #8 (Containment).
- Optional `path_composition` in `port-plan.json` for composed routes;
  `selected_path` stays a string for compatibility.

### Deliberately deferred

- Sandbox isolation backend and signed receipts with verifier separation:
  3.2.0. L3+ stays locked until the gate is proven with escape tests.
- Cross-port memory promotion (`portify promote`) and Frontier Bench: 3.3.0,
  after the ledger has real usage and a measured baseline.

## 3.0.1

- Touch-first input paradigms and pinch-to-zoom; direct import by default
  with on-demand cooker.
