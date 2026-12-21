# Playbook: Auditable external tools and evidence (v3.9.0)

This document is the 3.9.0 feature playbook plus the phase 0 audit record
that locked the baseline, upstream pins, command names, fixture corpus, and
honest limits before code was written.

## Approved scope

- 3.9.0 is the auditable tool/evidence core: pinned registry, resolver,
  runner, T0/T1/T2 evidence trust, optional REA adapter, Electron/.NET class
  profiles, and N64Recomp preflight.
- No new verification-matrix gate is added. `tool-health`,
  `evidence-complete`, and `provenance` become conditional receipt checks in
  `doctor`/`verify`; the nine-gate matrix and `playable_ok` semantics stay
  unchanged.
- Registry data follows repository convention under `patterns/`
  (`patterns/tool-registry.json`, `patterns/class-profiles.json`), not a
  second top-level registry tree. `frontier/tools.json` remains reserved for
  forged project tools.
- T2 means Portify executed a pinned tool through the auditable runner and
  recorded provenance. T2 may be unsigned; signed T2 is required only when a
  project/verifier policy asks for it.
- Portify does not download tools as a side effect of a gate. In particular,
  `npx -y rea-agents@...` is not a T2 execution path.
- CI uses synthetic fixtures and fake tools. Real pilots use lawfully owned
  inputs outside CI and are required before maturity labels rise.
- Integrity metrics block the release. Pilot outcome metrics without a real
  corpus remain `UNMEASURED`, never silently PASS.
- MCP is read-only in 3.9.0: discovery and evidence verification only.
  Importing bundles and running tools stay on the CLI.
- DS/3DS remain experimental and are not default recommendations.
- Merge and GitHub Release publication remain separate decisions.

## Baseline

Phase 0 starts from `origin/main`
`0dcb42f8a0d2633a6bb0d72332812fe7bc852afa`, also tagged `v3.8.0`.
The local baseline was re-run on Linux x64 with Node v24.22.1:

- `npm test`: 71/71 passed.
- `npm run selftest`: 48/48 passed.
- `npm run replay`: 25/25 passed.

Machine-readable copies live in `metrics/baseline.json` and
`metrics/thresholds.lock`.

## REA pin

REA is optional. Portify core remains Node 20+ and zero-dependency; REA is
only one possible evidence producer.

Verified pin for phase 0:

| Field | Value |
| --- | --- |
| Package | `rea-agents` |
| Version | `7.2.0` |
| License | MIT |
| Repository | `https://github.com/morluto/rea` |
| Tarball | `https://registry.npmjs.org/rea-agents/-/rea-agents-7.2.0.tgz` |
| Integrity | `sha512-cI5q3PhNHIhvpKtY3tqkIDcdfo79S2gcM3xtzzkkz1YYqEyfk7uvu20niLCqvMqyS4Eel03cEfxzg3xj8Ku4pg==` |
| Shasum | `1f95845f3b0074e257e7264658f7f6e2af0f739a` |
| Node engines | `^22.23.4 \|\| ^24.22.1 \|\| >=26.12.1` |
| Binaries | `rea`, `rea-agents` -> `scripts/rea.mjs` |

The tarball was downloaded into a temporary audit directory, its SHA-512 was
recomputed and matched the registry integrity value, and selected package
files were inspected. The package was not installed into Portify and no
`rea setup`, `rea update`, or `rea uninstall` command was run.

Catalog identity recorded in the pinned package:

```json
{
  "counts": {
    "cli_commands": 231,
    "mcp_tools": 288,
    "mcp_prompts": 6
  },
  "digests": {
    "tools_sha256": "874ed7bd071851837ced2a47326d4feae70d89a398e7cc1f05a3e6fdab13af45",
    "prompts_sha256": "60078bd8ef8bd152b51440e7579fba2059beec18fec5148dd0ec10ef013213fe",
    "combined_sha256": "a50c4c865b64c20086b3d8fbd7386d051bf2c4946c003bc17ac488365febfc38"
  }
}
```

The same identity appears as `server_identity.catalog` in
`rea providers --json` and `rea capabilities --json`, and as
`identity.catalog` in `rea doctor --provider ghidra --json`. Portify must
record the whole counts/digests object, not invent a single
`catalog_digest` field that the pinned CLI does not emit at top level.

### Core REA commands

Only these REA commands are in the 3.9.0 Core allowlist:

| Capability | CLI | Observed output shape |
| --- | --- | --- |
| Provider discovery | `rea providers --json` | Object with `capabilities`, `analysis_provider_binding`, and `server_identity.catalog` |
| Capability discovery | `rea capabilities --json` | Same discovery object shape as `providers` in the pinned build |
| Provider health | `rea doctor --provider <id> --json` | Object with `healthy`, `environment_healthy`, `scope_checks`, `checks`, and `identity.catalog`; missing Ghidra exits 1 with a written remediation |
| Electron/JavaScript | `rea analyze-javascript-application <path> --json` | Object with `summary`, `evidence_bundle`, and `delivery`; progress records go to stderr |
| Artifact inventory | `rea inspect-artifact <path> --json` | Evidence record with `evidence_id`, `evidence_format: 2`, `operation: "inspect_artifact"`, subject hash, provider, limitations, and normalized result |
| Managed artifact | `rea inspect-managed-artifact <path> --json` | Evidence record for a valid PE/CLI assembly; invalid input exits 1 with typed `code`, `category`, `message`, `remediation`, and `details` |

`inventory_artifact` is an MCP/substep operation name, not the CLI command
Portify should invoke. The CLI command is `inspect-artifact`.

Phase 0 smoke checks used synthetic inputs only: a tiny Electron directory, a
ZIP artifact, and a deliberately invalid managed artifact. They prove command
names and output envelopes for the pinned build. They do not prove a real
Electron, .NET, or game pilot.

## Upstream status

| Tool | Pin observed | License/status | 3.9.0 treatment |
| --- | --- | --- | --- |
| N64Recomp | `598ce2080004a5672d604dceadbda436045307b7` | MIT. Metadata currently comes from an ELF produced by disassembly/decompilation; TOML options are not fully documented; RSP overlays are not supported. A separate runtime is required. | Core descriptor/preflight only; no BETA claim without ELF, runtime, and real pilot. |
| DolRecomp | `02e27aca1c408cfcb2a4079a3a5b5ab3ae39d340` | GPL-3.0. GameCube/Wii CPU recompiler; graphics/audio/input/runtime remain the host's responsibility. Wii U support is early/WIP. | Extended; descriptor research only in 3.9.0. |
| XenonRecomp | `ddd128bcca99fe8bfbb99bea583c972351fa6ace` | MIT. Converts Xbox 360 executables to C++; explicitly provides no runtime. | Extended; descriptor research only in 3.9.0. |
| ndsrecomp | `84228e8a2ac280147243ad2b2356f9e46bdd4021`, v0.6.11 | Very early pre-alpha developer snapshot. Licensing is mixed by component/artifact, including PolyForm Noncommercial, MIT, and GPL-3.0-or-later runner obligations through melonDS. | Experimental only; no default recommendation and no single-license descriptor. |
| 3dsrecomp | `d143f2c51834bd89f32c0ac79465f1855d7d6f8e` | README says WIP; unhandled code falls back to the Zakuro interpreter. The audited repository root had no `LICENSE` file and GitHub showed no repository license, despite downstream projects describing it as MIT. | Experimental only; provenance gate must block a license claim until the pinned upstream license is verified. |

Embedded-emulator and compat-layer tools named in existing catalogs
(melonDS, Azahar, Dolphin, PCSX2, Box64/FEX, Wine, DXVK/VKD3D) are not
STABLE integrations in 3.8.0. They have path/playbook coverage, but no pinned
tool descriptor, adapter, tool-run receipt, pilot, or adapter sabotage suite.
Their adapter maturity starts as `PLANNED` in 3.9.0.

## Synthetic fixture corpus

Phase 1 tests should generate fixtures in temporary directories rather than
committing copyrighted or opaque binaries:

- Electron/ASAR: minimal `package.json`, main/preload/renderer scripts, IPC
  boundary, and a fake native `.node` addon marker.
- .NET/CLR: generated minimal PE/CLI metadata fixture plus invalid/truncated
  PE and native-boundary cases. A CLR header alone must not be treated as
  proof that the whole target is portable managed code.
- Artifact inventory: ZIP/APK-like archives with stored/deflated entries,
  duplicate names, traversal names, symlink entries, and oversized metadata.
- N64: synthetic ROM magic/byte-order cases, minimal ELF metadata fixture,
  valid/invalid TOML, missing ELF, missing runtime, and RSP-overlay unknown.
- REA: fake executable emitting pinned-shape JSON for success, typed failure,
  malformed JSON, oversized output, catalog drift, and secret-bearing argv/env.
- Evidence: valid bundle, wrong artifact hash, edited bundle, unsupported
  negative claim, forged trust/signature/gate fields, replaced artifact, and
  contradictory spot-check.

No ROM, decrypted executable, commercial asset, or generated game code belongs
in this corpus.

## Honest limits

- A signature proves the key holder signed a payload; it does not prove the
  payload is true.
- If the editing agent and Portify run as the same OS user, a verifier key
  outside the workspace is custody separation, not a hard security boundary.
- REA Evidence IDs and catalog digests identify REA records/catalogs. They do
  not replace Portify's own trust calculation.
- Synthetic fixture success proves contracts and refusal paths. It does not
  prove boot, parity, performance, soak, or playability.
- Literature marked `UNCHECKED` in the source design remains context only and
  must not justify implementation decisions.

## Using the registry and runner

```bash
portify tools list --json
portify tools resolve --capability artifact-inventory --json
portify tools preflight --tool rea --executable <path-to-rea> --json
portify tools run --tool rea --capability artifact-inventory --input <path> --project . --json
```

Descriptors in `patterns/tool-registry.json` declare argv arrays, exact pins,
licenses, platforms, effects, timeouts, and output caps. The runner refuses
shell strings, package-runner executables such as `npx`, forbidden effects
(network, system mutation, target execution, runtime capture), and
setup/update/uninstall capabilities. It scrubs the environment to an
allowlist, redacts secrets, hashes executable/input/stdout/stderr, and stores
`evidence/tool-runs/<run_id>.json`.

REA is optional and must be installed explicitly by the user. Its Node engine
range is narrower than Portify core: core stays Node 20+, REA 7.2.0 requires
`^22.23.4 || ^24.22.1 || >=26.12.1`. Catalog drift caps new REA evidence at
T1. Electron/.NET profiles and N64 preflight are contract pilots: they name
unknowns and do not claim BETA/STABLE without a real pilot. DS/3DS descriptors
remain planned/experimental with mixed or unverified licensing recorded, not
simplified.
