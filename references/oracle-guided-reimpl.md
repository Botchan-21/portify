# Playbook: oracle-guided-reimpl

Reimplement behavior from black-box observation: the original (on its home platform, or via `remote-stream`) is the oracle, and the port is written until its observable behavior matches. No original code is copied; traces, frames, and state dumps are the specification.

## When this path fits

- Binary-only title where recompilation and runtime swap are both closed, but the original still runs somewhere observable.
- Behavior is the product: deterministic logic, turn-based or grid-based gameplay, puzzle rules, save formats, protocol/state machines.
- A clean-room result is required for legal or distribution reasons.
- Subsystems of a larger port: one opaque module (AI, physics step, RNG, file format) reimplemented against traces while the rest follows another path. Record the composition in `path_composition`.

## When it does not

- The original cannot be run or observed lawfully. No oracle, no path.
- Behavior is dominated by continuous physics/rendering nuance that traces cannot pin down at the required fidelity; expect `FRONTIER`, not a schedule.
- Source or a decompilation exists: `decomp-reimpl` is cheaper and more faithful.

## Legal boundary

Observation is allowed; copying is not. Traces record inputs, outputs, timing, and state — never extracted code, assets, or decrypted content. Keep the observation log (`frontier/` ledger + trace index) so the clean-room claim is auditable. DRM that prevents observation is `BLOCKED_PROVEN (legal)` for this path.

## Workflow

1. **Define the observable surface.** List what must match: state transitions, numeric outputs, save bytes, frame composition, audio cues, timing. Anything not on the list is free to differ; anything on it needs an oracle.
2. **Capture traces.** Scripted input sequences against the original, recording state dumps at checkpoints. Prefer small, deterministic scenarios that split the hypothesis space: one mechanic per trace.
3. **Lock the oracles.** Each trace becomes a locked oracle (`portify oracle add` with the trace files, then `lock`) before implementation starts. The implementer never edits traces.
4. **Hypothesis loop.** For each subsystem: state the rule as a falsifiable hypothesis, predict trace outcomes, implement the smallest version, run the oracle. Log every cycle in the frontier ledger with the assumption flipped.
5. **Differential fuzzing.** Generate input sequences neither side has seen; any divergence is a new trace and a new hypothesis. Shrinking a failing sequence to a minimal reproducer is L1 work.
6. **Coverage accounting.** Track which mechanics have locked oracles, which are inferred, and which are unobserved. Unobserved is `FRONTIER`, never silently assumed.

## Oracles

- `O-trace-<mechanic>`: replaying the scripted inputs reproduces the recorded state dumps exactly (or within the recorded tolerance for floats).
- `O-save-roundtrip`: a save written by the reimplementation loads in the original and vice versa, if format compatibility is on the observable surface.
- `O-fuzz-<seed>`: differential fuzz run with a pinned seed shows zero divergence.

A subsystem is done when its oracles pass under lock and fuzzing stops finding divergence at the agreed budget — not when it "looks right".

## Known blockers and frontier hooks

- Hidden state (RNG seeded from clock, uninitialized memory): pin what can be pinned; what cannot becomes a documented tolerance or a `FRONTIER` blocker with the assumption named.
- Timing-dependent behavior: record timing in traces; decide explicitly whether frame-perfect timing is on the observable surface.
- Undocumented file formats: header/structure inference is L0–L2 frontier work; every field claim needs a trace that would falsify it.

## Exit criteria

Every mechanic on the observable surface has a locked, passing oracle; the coverage account shows no unobserved mechanic silently assumed; and the clean-room log is complete. `PLAYABLE_OK` still requires `human_signoff`.
