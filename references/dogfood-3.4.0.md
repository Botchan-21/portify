# Dogfood notes (v3.4.0 phase 2)

The full frontier ladder exercised end to end on Ubuntu/Linux in CI:
init, doctor, frontier init, L1 experiment, locked oracle, verifier
init/run with a signed verdict, sandbox policy, escape test, L3
experiment under gate evidence where the backend proves itself,
promotion candidate, human-approved promotion to cross-port memory, and
a memory suggestion in a second project. The regression test
`v3.4.0 phase 2: dogfood ladder` is the executable record; this file is
the friction log.

## Friction found

- **Path family location.** Promotion initially read the selected path
  from `port-profile.json`; it lives in `port-plan.json`. Fixed in
  3.3.0 phase 3, recorded here because it is exactly the kind of
  assumption a real project surfaces and a fixture does not.
- **Policy hash mirrors.** Gate evidence expired immediately when the
  policy flag mirroring the evidence changed the hashed policy. The hash
  now excludes the mirror fields (`sandbox_gate_passed`, `backend`).
- **Backend honesty in CI.** A green escape test means little without
  naming the backend that ran. `sandbox doctor` now reports
  `backend_version`, and the dogfood test records which backend proved
  the gate or honestly refused.
- **HOME inside bwrap.** The scrubbed environment carried the host HOME
  into a sandbox where that path does not exist. The bwrap backend now
  sets `HOME=/tmp` inside the confinement.

## Backlog from dogfood

- A single `portify frontier run-ladder` style guided sequence is
  tempting but deliberately not built: each step's refusal is the point,
  and a wrapper that hides refusals would weaken the system it demos.
- Windows gate proof remains pending a working evox-1; nothing in this
  dogfood claims otherwise.
