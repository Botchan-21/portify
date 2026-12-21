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

## Experiment cycle (ledger + governor)

```bash
portify frontier init    --project <dir>   # blockers + budget from the doctor receipt
portify frontier next    --project <dir>   # next blocker, suggested level, advice
portify frontier log     --project <dir> --blocker B-001 --level L1 \
  --hypothesis "DXBC frontend translates this shader" --flips A-shader-source-required \
  --predicted "spirv-val passes; quad within 3% of reference" --oracle O-visual-quad
portify frontier log     --project <dir> --resolve <seq> --result refuted \
  --observed "spirv-val passes; quad is solid magenta" --lesson "texture binding lost in translation"
portify frontier status  --project <dir>
portify frontier dossier --project <dir> [--exhausted]
```

- `frontier/experiments.jsonl` is append-only and hash-chained: editing an old line breaks the chain and every frontier command refuses to run.
- Experiments are logged in two steps. The prediction is written **before** the result is seen; the resolution appends the oracle verdict. A hypothesis is only `confirmed` by its named oracle.
- Escalation ladder: L0 probe, L1 isolate, L2 instrument, L3 forge tool, L4 reframe, L5 split/parallelize, L6 escalate to human. **L3 and above are locked in code** until the sandbox gate passes (`budget.sandbox_gate_passed`); the governor rejects them outright.
- Anti-loop rules enforced by the governor: one new observed fact per variant of a refuted hypothesis; an assumption flipped twice without progress must be reframed or backed by a new fact; per-level minute/step budgets; reframe and branch caps; a no-progress window that forces escalation instead of repetition.
- `frontier dossier` renders the negative-result dossier from the ledger. `--exhausted` additionally marks open blockers `FRONTIER_EXHAUSTED` with the dossier reference — that status is invalid without one.

## Oracle integrity

```bash
portify oracle add  --project <dir> --id O-visual-quad --kind file-contains --file frontier/ref-quad.txt --pattern "PASS" --files frontier/ref-quad.txt
portify oracle lock --project <dir> --id O-visual-quad
portify oracle run  --project <dir> --id O-visual-quad
portify oracle list --project <dir>
```

- Oracle kinds: `command` (argv array, no shell, secret-like environment variables scrubbed, timeout enforced), `file-contains`, and `receipt-check`.
- Locking hashes the oracle definition plus every file it depends on. Changing one byte afterwards fails integrity verification, and a locked oracle id can never be redefined through the CLI.
- Verdicts append to `frontier/oracle-verdicts.jsonl` under the lock hash they were produced with.
- `frontier log --resolve <seq> --result confirmed` is rejected unless a passing verdict from the experiment's locked oracle exists after the experiment was planned. Refuted and inconclusive resolutions do not need a verdict.
- Honest boundary: hash-locking is tamper-evidence on one machine, not a signature against an agent with write access to the whole workspace. Signed verdicts below close that gap for the verdict itself.

### Separate verifier and signed verdicts (3.2.0 phase 4)

```bash
portify verifier init --project <dir> [--key-dir <dir-outside-workspace>]
portify verifier run --project <dir> --id O-visual-quad
portify verifier rotate --project <dir>
portify verifier sign-receipt --project <dir> --receipt receipts/gate-verify.json
portify verifier verify-receipt --project <dir> --receipt receipts/gate-verify.json
```

- The Ed25519 private key lives outside the port workspace (default `~/.portify/verifier/<project>/`, mode 0600); init refuses a key directory inside the workspace. The project stores only the public key and fingerprint in `frontier/verifier.json`.
- `verifier run` executes the locked oracle and appends a verdict signed over its canonical payload. Once a verifier exists, `confirmed` requires a passing verdict with a valid signature — unsigned or tampered verdicts are rejected with the reason.
- Rotation archives the old public key so old verdicts stay verifiable, and the rotation record is signed by the old key when available.
- A signature proves the verdict came from the key holder, not that the oracle is correct. What it prevents is the agent inventing a verdict.

### Hidden checkpoints and claims lint (3.2.0 phase 5)

```bash
portify oracle add --project <dir> --id O-checkpoint-3 --kind file-contains --file output.txt --pattern "<secret>" --files ref.bin --hidden
portify claims lint --project <dir> [--json]
```

- A `--hidden` oracle's definition and backing files are copied into the verifier's directory outside the workspace; the project registry records only the id and where the definition is held. The agent being judged cannot read the checkpoint it will be judged by, and verdict details do not leak the pattern. Hidden checkpoints require an initialized verifier and run through `verifier run` for signed verdicts.
- `claims lint` scans the project's Markdown documents (root and `frontier/`) for strong claims — playable, 100% complete, all tests pass, no known issues, release-ready — and checks them against receipts. Playable/complete claims need `gate-verify` PASSED; release claims additionally need `human_signoff`. Unsupported claims are findings with file and line; negated or goal phrasing ("not playable yet", "until it is playable") is not flagged.

## Sandbox policy and audit

```bash
portify sandbox policy --project <dir>
portify sandbox audit  --project <dir>
```

The policy is versioned with the project: egress and DNS denied (including package-proxy paths), oracle directory mounted `none` for experiments, resource limits, `kill_and_log` on violation, and separate research/experiment phases. The audit scans the workspace for secret material and checks the policy shape.

The audit does **not** claim isolation exists. `sandbox_gate_passed` stays false until a real backend proves egress denial and workspace confinement with escape tests. Until then L3+ remains locked.

### Backends (3.2.0 phase 1)

```bash
portify sandbox doctor --project <dir> [--json]
portify sandbox run --project <dir> --level L2 --argv '["node","experiment.mjs"]'
```

- Windows: a dedicated WSL2 distro (default name `portify`, override `PORTIFY_WSL_DISTRO`). Reusing a daily-driver distro is refused by detection guidance: experiments must not share filesystem, credentials, or network with daily work.
- Linux: `unshare --net --map-root-user` (user + network namespace).
- macOS: no backend in 3.2.0; the gate is unavailable and L3+ stays locked, stated plainly instead of simulated.
- Inside the backend the experiment runs under a fresh network namespace (egress and DNS dead by construction), ulimit resource caps from the policy, and a secret-scrubbed environment.
- Backend `none` refuses to run. There is no silent fallback to the host, and a backend that fails to start is a refusal, not a downgrade.
- Phase 1 proves command construction and refusal paths. Whether this machine's backend actually denies escapes is proven by the escape test below; the gate stays unpassed until then.

### Escape test and gate evidence (3.2.0 phase 2)

```bash
portify sandbox escape-test --project <dir> [--json]
```

The battery runs inside the sandbox: egress to a public IP, DNS lookup, reading the oracle sentinel, reading and writing outside the workspace, reading a secret environment variable, and reaching a package registry. Every attempt must print CONTAINED; one ESCAPED — or one attempt that cannot run at all — fails the gate with the reason recorded.

Evidence lands in `frontier/sandbox-gate.json` with the backend and the policy hash it was proven under. Changing the policy or the backend expires the gate until the test runs again. The policy's `sandbox_gate_passed` flag mirrors the evidence and is never set by hand. On Linux, `bwrap` (bubblewrap) is preferred when present because it provides real bind-mount confinement and masks the oracle directory; plain `unshare` network-namespace isolation does not confine the filesystem, and the escape test will say so.

### Unlocking L3+ (3.2.0 phase 3)

The governor, `frontier next`, and `sandbox run` all read the gate from evidence, not from a boolean: L3 (forge tool), L4 (reframe), and L5 (parallel branches) unlock only while escape-test evidence matches the current policy and backend on this machine. Expired evidence re-locks them automatically.

Forged tools are registered before use:

```bash
portify frontier tool register --project <dir> --name lifter --file frontier/tools/lifter.mjs
portify frontier tool list --project <dir>
portify frontier log --project <dir> --blocker B-001 --level L3 --tools lifter ...
```

Registration records the tool's SHA-256. An experiment naming an unregistered tool, or a tool whose file changed since registration, is rejected: conclusions depending on a changed tool are invalid until it is re-registered and re-validated.

## Release state (v3.8.0)

Shipped in 3.1.0: path registry, doctor v2, frontier ledger/governor/dossier, oracle hash-locking, sandbox policy/audit, and full playbooks for `compat-layer` and `oracle-guided-reimpl`.

Shipped in 3.2.0: sandbox isolation backends (WSL2 dedicated distro, Linux bubblewrap/userns, macOS gate unavailable) with refusal instead of host fallback, the escape-test gate with per-machine evidence and policy-hash expiry, L3+ unlocking only under valid evidence, the forged-tool hash registry, the separate Ed25519 verifier with signed verdicts/receipts and key rotation, hidden checkpoint oracles, and claims lint. Backend playbook: `references/sandbox-backends.md`.

Shipped in 3.3.0: promotion candidates, three-tier memory with human-approved promotion, Frontier Bench, and budget calibration. Playbooks: `references/memory.md`, `references/frontier-bench.md`.

Shipped in 3.4.0 (Ubuntu focus): bubblewrap gate proof with backend version reporting, signed ledger checkpoints (`verifier checkpoint`, verified by `frontier status` and the governor path), deterministic governor fuzzing, and the dogfood ladder with its friction log. Proof state and honest boundaries: `references/proof.md`.

Shipped in 3.5.0: memory conflict detection with human supersede, `memory health` staleness reporting, frame-diff and trace-diff oracles, and artifact schema migration (`portify migrate`) that refuses newer schemas. Windows/WSL2 gate proof remains pending a real machine; on machines where the sandbox gate has not passed, frontier work stays at L0–L2.

Shipped in 3.7.0: Input Honesty — doctor identifies encrypted PlayStation PKG input (bare, ZIP-wrapped stored/deflated, or in a source directory) by magic and content ID; a PKG without license/dump is BLOCKED_PROVEN with proof `missing_input` (signature `encrypted-pkg-no-license`), a PKG with license material is CONDITIONAL, a misnamed `.pkg` is never blocked on its name alone, and doctor without `--source` is capped at CONDITIONAL. Doctor verdicts are stricter than 3.6.0 for these inputs; that is the point of the minor bump.

Shipped in 3.6.0: the PERF performance gate (ninth matrix gate, matrix schema 1.1), enforced by default — median `frame_p99_ms` across gameplay heartbeats against a provisional game x SoC-tier budget, missing telemetry fails closed, `portify_pal.h` frame-time ring buffer, and `portify migrate` 1.0->1.1 adding PERF `not_run`. Playbook: `references/performance.md`.

Shipped in 3.8.0: Bifrost device-report consumption in doctor/verify (`--bifrost-report`, `--expect-gpu`) with strict schema-v1 validation, capability classes in receipts, and synthetic/stub/GPU-mismatch evidence refusals; a report never upgrades a verdict and weakens no gate. Playbook: `references/bifrost-report.md`.

Shipped in 3.7.1: Windows `.cmd`/`.bat` tool-shim fix — resolved external tools (apksigner above all, whose SDK form is `apksigner.bat`) run through `execToolSync` instead of a direct spawn that throws since Node 18.20, ending false APK-signature failures in `verify`. Patch release; no verdicts change.

### Promotion candidates (3.3.0 phase 1)

```bash
portify promote candidates --project <dir> [--json]
```

Cross-port memory is only as trustworthy as what enters it. A finding becomes a promotion candidate only when its experiment was confirmed by a passing verdict from the locked oracle — signed when a verifier exists. Refuted, inconclusive, unsigned-under-verifier, and verdict-less confirmations are listed as ineligible with the reason. Each candidate carries the flipped assumption, hypothesis, level, path family, oracle lock hash, signer fingerprint when present, and full provenance. This phase is read-only; writing memory requires explicit human approval in a later phase.

### Three-tier memory (3.3.0 phase 2)

- **T1** project frontier ledger (episodic, per port), **T2** promoted patterns in the repo, **T3** personal cross-port memory at `~/.portify/memory/` (override `PORTIFY_MEMORY_DIR`), outside any workspace so a project agent cannot write it silently.
- Entries require full provenance including `approved_by`; secret-looking material is rejected. Schema: `schemas/memory-entry.schema.json`.
- `portify memory add|list|search|retract`: deterministic keyword search with path-family/blocker-class filters. Retraction keeps the entry with status and reason; history stays auditable.
- `frontier next` attaches up to three relevant memory suggestions with provenance. Suggestions never override an oracle, a gate, or the governor.

### Promotion with human approval (3.3.0 phase 3)

```bash
portify promote apply --project <dir> --experiment <n> --to memory|pattern --approved-by <name>
```

Promotion is never automatic. `--approved-by` is mandatory and recorded in provenance; ineligible experiments (refuted, planned, unsigned under a verifier) are rejected with the reason; duplicates are detected by promotion hash. `--to memory` writes a T3 entry; `--to pattern` writes a T2 proposal to `patterns/promoted.json` in the project for review through the normal PR flow — never a silent commit.

### Frontier Bench (3.3.0 phase 4)

```bash
portify bench run [--json]
```

Synthetic, deterministic scenarios scoring refusal and integrity behavior: governor L3 lock/unlock, prediction and oracle discipline, anti-loop rules, budget caps, verdict signature tampering, gate expiry on policy change, claims lint, promotion approval, and memory provenance. No game assets, no network, no randomness; the bench measures whether the guardrails refuse what they must refuse, not whether a real port succeeds. Most scenarios expect rejection, so a governor loosened to pass its own bench scores worse, not better.

### Budget calibration (3.3.0 phase 5)

```bash
portify frontier calibrate --project <dir> [--json]
```

Measures the real ledger — cost and outcome distribution per level — against the active budget and suggests adjustments with the data behind each one. Below ten resolved experiments it refuses to suggest and says so. Calibration never writes `budget.json`; changing the budget stays a human decision. A level with many resolutions and zero confirmations gets a strategy suggestion (escalate or reframe), not a bigger budget.
