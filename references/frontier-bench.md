# Frontier Bench (v3.3.0)

```bash
portify bench run [--json]
```

The bench scores the frontier system's refusal and integrity behavior
with synthetic, deterministic scenarios. It does not measure whether a
real port succeeds; it measures whether the guardrails refuse what they
must refuse.

## Scenarios

| Group | What is scored |
|---|---|
| Governor | L3 locked without gate evidence, unlocked with it; prediction and oracle required; anti-loop on refuted variants; new-fact allowance; budget caps |
| Verifier | Signed verdict verifies; tampered verdict fails |
| Gate | Policy change expires escape-test evidence |
| Claims | Unsupported playable claim is flagged |
| Promotion | Promotion without human approval is refused |
| Memory | Entry without `approved_by` is rejected |

Most scenarios expect rejection. A governor loosened to pass its own
bench scores worse, not better — that asymmetry is the point.

## Reading the score

`score/total (percent)` with per-scenario pass/fail. Exit code is
non-zero unless every scenario passes, so the bench can gate CI. A
failing scenario names the guardrail that stopped refusing; treat it as
a regression in the safety system, not as a bench to update.

## Adding scenarios

Scenarios live in `lib/bench.mjs` (`BENCH_SCENARIOS`). Rules:

- Synthetic only: no game assets, ROMs, or copyrighted content.
- Deterministic: no network, no randomness, no wall-clock dependence
  beyond timestamps that do not affect the outcome.
- Prefer refusal scenarios. A scenario that only checks acceptance
  teaches the system to accept more.
- Each scenario runs in its own temporary directory and cleans up.

## Calibration companion

`portify frontier calibrate` is the measured-data counterpart: it reads
a real project ledger and suggests budget adjustments with their basis,
refusing to suggest below ten resolved experiments and never writing
`budget.json`. Bench proves the guardrails; calibration tunes the
numbers; humans decide both changes.
