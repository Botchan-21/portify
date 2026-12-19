# Proof state (v3.4.0)

What is proven, where, and what is not. This file exists so claims
about Portify itself obey the same discipline Portify enforces on ports.

## Proven on Ubuntu/Linux

- Sandbox gate: bubblewrap confinement (`linux-bwrap`) passes the
  escape-test battery in CI — egress, DNS, oracle sentinel,
  outside-workspace read/write, secret environment, package registry —
  with per-machine evidence in `frontier/sandbox-gate.json`.
- Plain user-namespace isolation (`linux-userns`) honestly fails the
  gate on filesystem confinement; it is not upgraded by optimism.
- Ledger checkpoints: verifier-signed anchors detect ledger rewrites;
  `frontier status` and the governor refuse on mismatch.
- Governor invariants hold under deterministic fuzzing in CI: L3+ lock,
  budget caps, prediction/oracle discipline, anti-loop, reframe and
  branch caps.

## Not proven

- **Windows/WSL2 gate.** The backend is implemented and its refusal
  paths are tested in CI. The gate has not yet passed on a real Windows
  machine with a dedicated `portify` distro. Until that evidence
  exists, L3+ on Windows stays locked in practice.
- **macOS.** No supported backend; gate unavailable by design.
- **Unsupervised frontier runs.** Containment, signed verdicts, memory,
  bench, and calibration are foundations. Run manifests, anomaly
  budgets, and wake conditions come before autonomy.
- **Kernel-level isolation.** Bubblewrap shares the host kernel. It is
  confinement against the experiment process, not a microVM and not a
  side-channel defense.

## Reading the evidence together

- `frontier/sandbox-gate.json` — this machine's escape-test proof.
- `frontier/ledger-checkpoints.jsonl` — signed anchors of the ledger.
- `frontier/oracle-verdicts.jsonl` — verdicts, signed when a verifier
  exists.
- `portify bench run` — guardrail scenarios, mostly expecting refusal.
- `portify frontier calibrate` — budget suggestions from real data.

No single artifact proves the system. The combination — gate evidence,
signed verdicts, anchored ledger, bench score, and claims that match
receipts — is the proof.
