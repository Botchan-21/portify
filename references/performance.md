# Performance Gate (PERF) Playbook — v3.6.0

Load this when a port renders correctly but runs slowly, when `portify verify`
fails `health.perf`, or when declaring a frame-time budget in `port-plan.json`.

## Why this gate exists

A user report showed a Switch port running at 3.0 FPS (333 ms/frame, PANVK
driver, RAM inside its safe limit) that still passed automated verification:
`frame_p99_ms` was parsed from heartbeats but never gated, the template SDK
never emitted it, and SOAK — the only gate that could have caught it — is
filled manually. PERF is the ninth matrix gate (matrix schema 1.2 since v3.11.0, with per-gate device provenance) and is
**enforced by default**. There is no warn-by-default transition period.

## Telemetry semantics

- Call `portify_record_frame(ctx)` from `templates/sdk/portify_pal.h` once per
  present, on the render thread. It keeps a ring buffer of the last 240 frame
  durations (microsecond monotonic clock; QueryPerformanceCounter on Windows,
  `CLOCK_MONOTONIC` elsewhere).
- Once at least 30 frame durations are recorded, `portify_report_health()`
  adds `frame_p99_ms` (99th percentile over those <=240 most recent frames)
  and `frame_avg_ms` to the heartbeat. Below 30, both fields are omitted —
  never emitted as 0 — so missing data stays honestly missing.
- The gate aggregates across heartbeats: **median** `frame_p99_ms` over
  gameplay heartbeats of the active run, with `boot`/`loading`/`splash`
  states excluded and the worst sample named in the message. One loading
  hitch does not fail a healthy port; a genuinely slow port shows up in the
  median. Fewer heartbeats than `min_samples` (default 5) fails as
  insufficient in enforce mode.

## Budget resolution

Budget is game x tier, not tier alone. Precedence per field:

1. CLI: `--perf-p99-ms <n>`, `--perf-mode enforce|warn`
2. `port-plan.json` `performance` block: `target_tier`, `target_fps`,
   `p99_ms_max`, `min_samples`, `mode`, `not_applicable_reason`
3. Target tier `perf_budget` in `patterns/soc-tiers.json`
4. `tier-4gb-mid` default, named as "tier not declared" in the message

A declared game `target_fps` without `p99_ms_max` derives a budget of 1.5
frame intervals (30 FPS -> 50 ms, 60 FPS -> 25 ms), so a 30 FPS title is not
failed by a flagship budget. Tier defaults are **provisional** until
calibrated on real devices: 1 GB tier 30 FPS/p99<=66 ms, 2 GB and 4 GB tiers
30/50, flagship 60/25, `min_samples` 5. They live in JSON precisely so
calibration is a data change, not a code change.

## Modes and opt-out

- `enforce` (default): over budget, missing telemetry, invalid telemetry
  (`frame_p99_ms=abc`/`=0`), or too few samples fail verification and write
  PERF `fail` with the measured numbers and the budget source.
- `warn` (explicit only, plan or `--perf-mode warn`): failures downgrade to
  `warn`, the receipt is INCOMPLETE (never PASSED), and the PERF gate is not
  rewritten. For local diagnosis, not for shipping claims.
- No mode `off`. Opting out requires a written
  `performance.not_applicable_reason` (e.g. a turn-based title where frame
  pacing is not a playability factor); the check becomes `skip`, leaves the
  required list, and PERF is written `not_applicable` quoting the reason.
  Blank reasons are rejected by the schema.

Lane rules: Android lanes (`adb`/`avd`) always evaluate health + PERF — a
missing heartbeat fails instead of being silently skipped. The PC lane only
enforces PERF when the plan declares `performance` or `--require-perf` is
passed; SoC budgets do not apply to PC by default. Headless enforces with
`--require-perf --health-log <file>`.

## Reading a PERF failure

The message always carries numbers: median, worst, sample count, budget, tier,
and budget source. Distinguish the causes:

- **Missing telemetry**: old `portify_pal.h` or `portify_record_frame()` never
  called. Update the header (existing projects copy it manually; `portify
  init` already ships the new one) and record per present.
- **Invalid telemetry**: non-numeric or zero `frame_p99_ms`; same fix.
- **Insufficient samples**: run longer or lower `min_samples` deliberately.
- **Median over budget**: the port is actually slow on that tier. Profile
  before touching the budget; raising `p99_ms_max` to silence the gate
  without evidence is exactly the failure this gate exists to prevent.

## PERF vs SOAK

PERF proves sampled frame-time against a budget. SOAK remains the manual
30-minute FPS + thermal torture item and is never written by the perf check.
A PERF pass does not prove thermal stability; a SOAK pass without PERF
evidence no longer makes a port `playable_ok`.

## Driver rollback rule

Custom Vulkan drivers (Turnip/PanVK) get two rollback triggers: failing
before the first presented frame, and running but slow — median
`frame_p99_ms` sustained over the tier budget across gameplay heartbeats
while an alternative driver exists. Offer rollback to the stock driver,
remember the choice per title, and never flip silently. This is shell
runtime behavior each port implements; Portify supplies the frame-time
evidence. `DriverSelector.kt` in the BYOR shell template is currently a
Turnip-only stub without persistence — generalizing it is separate shell
work, not done in 3.6.0.

## Calibration and open data

Budget numbers are provisional. Before treating them as calibrated, collect
from real devices: model/SoC/RAM, `PortifyHealth` logs with `frame_p99_ms`,
and the same title on stock vs custom drivers. The Mali performance quirk
entry for `patterns/mobile-gpu-quirks.json` is deliberately **not** written
yet: the triggering report did not include device model, SoC, or logs, and
quirk entries are never invented. The overlay metrics in that report
("Replay", "Stage 62 SAFE") are not in this repo and their meaning is
unconfirmed.
