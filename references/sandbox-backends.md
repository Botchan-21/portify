# Sandbox backends (v3.2.0)

Frontier experiments above L2 execute code the porting agent did not fully
trust when it wrote it — forged tools, lifted binaries, reframed harnesses.
They run inside an isolation backend, and the backend is only trusted after
the escape test proves it on that machine. This playbook covers choosing,
proving, and operating each backend.

## The contract

- **Refusal, never fallback.** If no backend is available, or the gate
  evidence is missing, stale, or failed, `sandbox run` and the frontier
  governor refuse L3+. Nothing silently downgrades to host execution.
- **Evidence, not installation.** `sandbox_gate_passed` mirrors
  `frontier/sandbox-gate.json`: backend, policy hash, timestamp, and every
  escape attempt with its result. Changing the policy or the backend
  expires the gate.
- **Egress deny includes DNS and package proxies.** A network namespace
  with no route out satisfies this by construction; a firewall rule that
  forgets DNS does not.

## Backends

### Windows — WSL2 dedicated distro

- Detection: `wsl.exe --list --quiet` must contain the dedicated distro
  (default name `portify`, override `PORTIFY_WSL_DISTRO`). A daily-use
  distro is never reused: it holds credentials, mounts, and history the
  experiment must not reach.
- Setup is the human's step, done once:
  `wsl --install -d Ubuntu` then export/import as `portify`, or
  `wsl --import portify <dir> <rootfs.tar>`. Portify never installs
  anything on the host by itself.
- Execution: `wsl.exe --distribution portify --cd <project> --exec unshare --net --fork sh -c <inner>`
  with ulimits and a scrubbed environment. For mount confinement inside
  the distro, install `bubblewrap` there; without it the escape test will
  report filesystem escapes honestly and the gate will not pass.
- Project path: keep the port workspace on a path the distro can reach;
  the escape test's outside-workspace sentinel is what decides.

### Linux — bubblewrap preferred, unshare fallback

- `bwrap` present → `linux-bwrap`: `--unshare-all`, read-only system
  binds, workspace bound at `/workspace`, oracle directory masked with an
  empty tmpfs, fresh `/proc` and `/dev`. This is the only backend that
  claims mount confinement.
- Only `unshare` → `linux-userns`: network namespace and resource limits,
  no filesystem confinement. The escape test fails the gate on
  outside-workspace reads. That is the correct outcome, not a bug:
  install bubblewrap to pass.

### macOS — gate unavailable

No supported backend. `sandbox doctor` reports `none` with the reason,
L3+ stays locked, and frontier work continues at L0–L2. This is stated
plainly rather than emulated with partial controls.

## Operating sequence

```bash
portify sandbox policy --project <dir>
portify sandbox doctor --project <dir>
portify sandbox escape-test --project <dir>
portify sandbox run --project <dir> --level L3 --argv '["node","experiment.mjs"]'
portify verifier init --project <dir>
portify verifier run --project <dir> --id O-checkpoint
```

Re-run the escape test after any policy change, backend change, OS
upgrade, or distro rebuild. Evidence from another machine proves nothing
about this one.

## Failure reading

| Escape attempt | Meaning when it escapes |
|---|---|
| egress-ip / dns-lookup / package-registry | Network namespace is not actually isolated; check backend construction |
| read-oracle-sentinel | Oracle directory is visible inside the sandbox; confinement missing |
| read/write-outside-workspace | No mount confinement (plain unshare, or WSL without bubblewrap) |
| env-secret | Environment scrubbing broken; treat as a Portify bug and report it |

One escape fails the gate. Fix the backend, re-run the whole battery;
never edit the evidence file by hand — its policy hash and attempt list
are checked, and hand-edited evidence is exactly what this system exists
to prevent.
