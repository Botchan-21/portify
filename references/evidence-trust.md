# Playbook: Evidence trust (T0/T1/T2)

Portify computes trust; producers do not declare it. A bundle that carries
`trust_level`, `signature`, `gate_status`, `passed`, or `playable_ok` from the
producer is rejected as forged trust metadata.

| Level | Meaning | What it can do |
| --- | --- | --- |
| T0 | Invalid, stale, tampered, forged, incomplete negative claim, failed spot-check, or unsupported schema | Nothing. It cannot raise feasibility, ranking, or any gate. |
| T1 | Imported bundle (M0/M1) whose subject hash matches and whose spot-checks pass | Supports a conditional decision and must be cited by Evidence ID. It cannot alone satisfy a required prerequisite in `verify`. |
| T2 | Portify ran a pinned tool through the auditable runner (M2) and recorded argv, executable/input/output hashes, exit status, and catalog identity where applicable | Satisfies only the specific prerequisite that tool actually checked. It does not prove playability. |

T2 may be unsigned when runner provenance is complete. `--require-signed`
applies project/verifier policy and downgrades unsigned T2. A signature proves
the key holder signed the canonical payload; it does not prove the payload is
true. If the agent and Portify run as the same OS user, key custody outside the
workspace is not a hard security boundary.

Negative claims ("X is absent") require a complete completeness record:
scope, included paths, excluded paths with reasons, and `complete: true`.
Otherwise the bundle is T0.

Structured claims in project documents must cite evidence:

```md
path_decision: compat-layer is selected. Evidence: ev_fixture_marker
```

The cited Evidence ID must exist in the evidence store at T1 or T2.

Commands:

```bash
portify evidence import --project . --bundle bundle.json --artifact <path> --json
portify evidence import-rea --project . --bundle rea-record.json --artifact <path> --json
portify evidence verify --project . --artifact <path> --json
portify doctor --project . --require-evidence <evidence-id>
portify verify --project . --require-evidence <evidence-id>
```

Evidence checks are conditional receipt checks, not a new matrix gate. The
nine-gate matrix, PERF enforcement, SOAK, and human signoff semantics do not
change. MCP exposes read-only discovery/verification only; import and tool
execution stay on the CLI.
