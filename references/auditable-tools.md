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

### N64Recomp code generation (experimental adapter)

N64Recomp can be run locally after the user installs a binary built from the
audited upstream source. Portify never downloads it. Set
`PORTIFY_N64RECOMP_EXECUTABLE` or pass `--executable`, then run:

```sh
portify tools run --tool n64recomp \
  --capability n64-static-recomp-codegen \
  --input /path/to/n64recomp.toml \
  --project /path/to/port-project --json
```

The config must select exactly one upstream mode (MIPS ELF, or symbols plus a
z64-order ROM), and point to an existing empty output directory. Portify hashes
the config, mode inputs, and each generated file; it rejects a successful
process exit if the inventory contains no C source. The run is capped at T1:
the executable hash is recorded, but Portify does not prove that this binary
was built from the pinned source commit. Generated C is not compiled, linked
to a runtime, or treated as a playable port. A real local run and downstream
host build/runtime/parity evidence are still required.

### PS2Recomp and Ghidra handoff

The pinned PS2Recomp source provides `ps2_recomp <config.toml>` and a Ghidra
Java exporter (`ps2xRecomp/tools/ghidra/ExportPS2Functions.java`). That
exporter uses Ghidra Save dialogs for its TOML and CSV outputs, so it is a
manual GUI stage rather than a headless command Portify should invoke. Its
TOML points to the ELF, generated-output directory, and Ghidra CSV map. Create
the declared output directory as empty before code generation, then run:

```sh
portify tools run --tool ps2recomp \
  --capability ps2-static-recomp-codegen \
  --input /path/to/ps2recomp.toml \
  --project /path/to/port-project --json
```

Portify checks ELF32/little-endian/MIPS identity, required `[general]` paths,
the Ghidra-map header (`Name,Start,End,Size`), and the empty output directory.
Relative paths are interpreted from the runner working directory, matching
the pinned recompiler's process-relative path handling; the upstream Ghidra
script emits absolute paths. The tool-run hashes the TOML, ELF, optional CSV,
and each generated C++ file. Trust is capped at T1 because the local binary is
not tied to the pinned source commit. The upstream fallback `ps2_analyzer` is
heuristic for symbol-poor binaries; Ghidra-derived function boundaries are
preferred. Use the fallback only when a reviewed map is unavailable:

```sh
portify tools run --tool ps2x-analyzer \
  --capability ps2-elf-analyzer-fallback \
  --input /path/to/game.elf --output /path/to/generated-config.toml \
  --project /path/to/port-project --json
```

The output path must not already exist. Before reporting success, Portify
checks the generated TOML's `[general]` input/output paths, requires its input
to resolve to the same ELF supplied to the analyzer, and requires an existing
empty non-symlink output directory. It hashes the ELF and TOML but does not
claim the heuristic config is complete or reviewed; inspect and correct it
before passing it to PS2Recomp. The bounded TOML check is not a replacement
for PS2Recomp's complete parser.

The Ghidra CSV handoff is normalized under the
`ps2-ghidra-function-map` schema. Portify checks the exact header, row shape,
32-bit addresses, positive ranges, size consistency, duplicate names/ranges,
and overlaps; its import record binds the map hash to the ELF hash supplied at
that point. The CSV itself contains no ELF identity, so this is not proof that
Ghidra analyzed that exact ELF. Neither route validates GS/VU/IOP coverage or
a playable runtime.

### DolRecomp DOL/REL/RPX adapters

The pinned DolRecomp build supports GameCube/Wii DOL inputs plus separate REL,
Wii U RPX, disc-extraction, and LLVM-native workflows. Portify wires DOL,
REL single/batch, and RPX code generation, with explicit GameCube versus Wii
CPU selection; disc extraction and LLVM-native modes remain unwired:

```sh
portify tools run --tool dolrecomp \
  --capability gamecube-static-recomp-codegen \
  --input /path/to/main.dol --output /path/to/new-output-root \
  --project /path/to/port-project --json

portify tools run --tool dolrecomp \
  --capability wii-static-recomp-codegen \
  --input /path/to/main.dol --title-id SUKE01 \
  --output /path/to/new-output-root \
  --project /path/to/port-project --json
```

Portify checks DOL section offsets/sizes against the file, text alignment,
entry-point membership, and 32-bit address bounds before execution. The output
root must not already exist; the pinned tool creates its tree there. Output
inventory is recursive, hashes regular files, refuses symlinks/non-regular
entries, and requires generated C and header files. REL single/batch and
Wii U RPX (espresso, ET_RPL) are separate capabilities with their own input
contracts; disc extraction, optional LLVM/ModernGekko native modules, host
compilation, runtime integration, and Dolphin parity remain separate gates.
Wii capabilities pass `--cpu broadway` and require the `<TITLEID>_generated`
output layout: upstream silently falls back to GameCube/titleless mode when
its local titles database is missing (observed in the 2026-12-25 synthetic
pilot, where the fallback run is now rejected), and the adapter never runs
`--setup` (network download + installer offer). Trust is capped at T1
because the local executable is not attested to the pinned source commit
unless the user built it from that pin, as in the recorded synthetic pilot.

XenonRecomp/XenonAnalyse (Xbox 360) and Ghidra headless export are wired
with contracts verified from upstream source at their pins. Both Xenon
binaries print usage and exit 0 on missing arguments, so outputs are
validated, never the exit code alone; Xenon config paths must be
config-dir-relative, all eight rest/save register addresses are
preflight-required (upstream continues with 0), and `patched_file_path` is
refused because a stale patched XEX silently replaces the declared input.
The Ghidra adapter runs `analyzeHeadless` with Portify's embedded export
script on a throwaway project deleted in-session, probes the JDK pairing
(12.1 needs JDK 21, 12.2+/pin needs JDK 25), and validates the
`Name,Start,End,Size` CSV; `End = Start + body size` is a contract
convention, not proof of a contiguous body.

| Tool | Pin observed | License/status | 3.9.0 treatment |
| --- | --- | --- | --- |
| N64Recomp | `598ce2080004a5672d604dceadbda436045307b7` | MIT. Pinned upstream accepts either ELF input or a symbols-file-plus-ROM mode; the TOML entrypoint is optional, `output_func_path` is required, and RSP overlay support is incomplete. Code output requires a separate runtime. | Core experimental codegen adapter with mode-specific preflight and hashed output inventory; generated C is not a host build, runtime, or playable claim. Pilot-verified in 3.12.1 on self-written MIT homebrew, both modes (metrics/pilot-3.12.1.json); binary-to-commit attestation for user-installed tools remains outstanding. |
| Ghidra | `c5dfd33d93f7368e8a8b569c18a5d33af834e4f8` | Apache-2.0 headline with per-module third-party licenses and GPL-3 standalone programs under `GPL/`; pin is a development commit, not a release; JDK 25 at pin. | Extended experimental headless function-export adapter (embedded script, throwaway deleted project, validated CSV); analysis evidence only, no decompiler-output or matching-source claim. Pilot-verified in 3.12.1 with official Ghidra 12.2 + JDK 25 on PS2Grid.elf (not a build of the pinned dev commit; metrics/pilot-3.12.1.json). |
| PS2Recomp | `d21b8ac6cdb50e76e9f5417619cc07d5b4b4dac9` | License unverified beyond bare GPLv3 text at pin (no grant/SPDX/README section; only-vs-or-later unknown — audited 2026-12-25, downgraded from a claimed verified GPL-3.0-only). Separate `ps2_analyzer`/`ps2_recomp` binaries plus a Ghidra exporter; config paths are CWD-relative verbatim. | Pilot-verified in 3.12.1 on PS2Grid.elf (408/525 recompiled, 117 stubs; L3 host-build-with-stubs + L4-smoke chain slice, parity/PERF UNMEASURED; metrics/pilot-3.12.1.json). Analyzer is heuristic; no playable claim or binary-to-commit attestation. |
| DolRecomp | `02e27aca1c408cfcb2a4079a3a5b5ab3ae39d340` | GPL-3.0-or-later evidenced by SPDX headers in some sources, zero GPL-only hits, but bare GPLv3 `LICENSE` and many headerless files (per-file coverage unproven). Wii U support early/WIP; LLVM backend needs LLVM 19/20. | Pilot-verified DOL + REL single/batch + RPX codegen adapters; homebrew pilots measured 2026-12-25 including Wii layout (metrics/pilot-3.12.1.json); REL input self-built, Wii title ID operator-declared with hash-bound titles.txt. Disc/LLVM/runtime remain out of scope. |
| XenonRecomp | `ddd128bcca99fe8bfbb99bea583c972351fa6ace` | MIT. Converts Xbox 360 executables to C++; explicitly provides no runtime, exceptions unsupported, MMIO unimplemented. | Pilot-verified XenonAnalyse jump-table + XenonRecomp codegen adapters; measured 2026-12-25 on a self-built unencrypted homebrew XEX (third-party candidates encrypted, not decrypted; 573 unrecognized instructions; metrics/pilot-3.12.1.json). |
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

`portify runtime setup --engine <name>` displays official vendor download,
license, version, and target requirements from `patterns/runtime-registry.json`.
It is manual guidance only: it never downloads, installs, or accepts terms.
`portify runtime profile --engine <unity-mono|unity-il2cpp|unreal-4|unreal-5|gamemaker-yyc|unknown-pc> --artifact source-project|packaged-pc [--engine-version <exact>] [--editor-path <path>]`
resolves the route verdict from the registry `engine_profiles` (schema 1.1):
packaged PC builds are `blocked` for engine-runtime-swap, a source project
without its exact engine version is `incomplete` (latest is not a substitute),
and editor discovery is a read-only existence check via `--editor-path` or the
profile env vars — existence does not prove editor version or installed target
modules. Exit codes: 0 conditional, 1 blocked, 3 incomplete. Note the exact
version flag is `--engine-version`; bare `--version` prints the Portify CLI
version.
For Unity and Unreal, a packaged desktop build is not transformed into a
mobile/ARM64 build by installing the editor; target builds require the matching
project source and target modules, while binary-only packages need a separate
proven path. The PS2Recomp Ghidra CSV import has a versioned, fixture-tested
contract, and the headless Ghidra export adapter produces that same CSV shape
from a throwaway project; unlike the manual GUI handoff, the headless run
binds the exact input binary hash in its tool-run receipt. PS2Recomp's CLI
paths are experimental and fixture-backed, but do not imply a complete
runtime or real-game pilot.
