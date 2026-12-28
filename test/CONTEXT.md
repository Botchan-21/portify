# test/ — regression and sabotage checks

One job: prove the gates bite. Portify's value is refusing false passes, so tests are written sabotage-first: rig the input that used to slip through, watch the check fail by name, then fix until it passes for the right reason.

## Contract

- Inputs: the repo tree itself, temp projects built per test, and `test/fixtures/` (own legal fixtures only — synthetic media, no commercial game assets, ever).
- Process: the regression suite is split by domain (below) and run via `scripts/run-tests.mjs`, which discovers every `test/*.test.mjs` explicitly because `cmd.exe` does not expand test globs. Shared fixtures/helpers and re-exported imports live in `helpers.mjs`; a test file imports only what it uses. `commands/selftest.mjs` is the sabotage suite shipped in the CLI. `scripts/replay-corpus.mjs` replays the deterministic corpus and audits the offline dashboard HTML. `scripts/check-structure.mjs` holds the catalog layer honest.
- Outputs: pass/fail by named check. A mock proves wiring, never device truth: mock-adb results must stay labeled as such in docs and receipts, and no test may fake-green an emulator or physical-device claim.
- Check (the full gate, same as CI):

```bash
npm test
npm run selftest
npm run replay
npm run check:structure
```

## Rules for adding tests

- Name the test after the failure it prevents (`vX.Y.Z sabotage: …` for gate regressions), and assert the named check id and verdict, not just a non-zero exit.
- New gate behavior lands with its sabotage case red first against the old code, in the same change that turns it green.
- Windows is a first-class lane: `.bat`/`.cmd` shim execution, spaced paths, and `Path`/`PATH` casing have all broken here before; do not write POSIX-only assumptions into helpers.
- Add a test to its domain file; a new domain file must be named below in the same change or the structure gate fails. Shared helpers go in `helpers.mjs`, never copied between files.

## Files

- `helpers.mjs` — shared fixtures (temp projects, mock adb, PNG/ZIP/PKG/PE builders) and re-exported imports.
- `core-gates.test.mjs` — skill applicability/routing, onboarding order, gate honesty, verify lanes, trace, visual, localization basics.
- `doctor-probes.test.mjs` — doctor probes, patch-check, dashboard, templates, ELF, runtime, cook/init/recipe, MCP, controls.
- `frontier-trust.test.mjs` — path registry, frontier ledger/governor, oracle/sandbox/verifier, memory/promote/bench, dogfood.
- `perf-bifrost.test.mjs` — PERF gate phases, claims/docs sync, encrypted PKG, exec shims, Bifrost reports.
- `evidence-tools.test.mjs` — evidence bundles/trust, tool registry/runner, REA adapter, class profiles.
- `field-enforcement.test.mjs` — v3.10.0 field enforcement (localization gate, storage bridge, joystick, adb guard, publish-check).
- `container-index.test.mjs` — v3.10.1 container-index, smoke-boot, extractors, patch bundles, asset risk.
- `runtime-conformance.test.mjs` — v3.11.0 sabotage contracts + v3.11.1 structure gate.
