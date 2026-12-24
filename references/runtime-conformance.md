# Runtime Conformance & Device Truth (3.11.0)

3.11.0 answers one field complaint class: a port could look green while
nothing proved the runtime actually imported assets, took input, played
video, saved, or ran on the device class the claim implied. Every rule
below is fail-closed: `warn`/`skip`/`INCOMPLETE` never equals `PASSED`,
and `playable_ok` still needs every gate plus explicit `human_signoff`.
SOAK stays manual.

## Device fingerprint & per-gate provenance

Android verify lanes collect a device fingerprint from `getprop` (model,
SDK, ABI, page size, WebView version, emulator signals) and classify the
run as `physical`, `avd`, `headless`, or `unknown`. Empty/unreadable
properties classify as `unknown`, never guessed physical. The fingerprint
hash excludes the serial.

Matrix schema 1.2 stamps each gate with `device_class` and
`fingerprint_sha256`, bound to the run that produced the evidence (never
inherited from an earlier run). **`playable_ok` requires BOOT and PERF
passes with `physical` provenance**; other gates may be proven on an AVD.
A `not_applicable` gate with a written reason is exempt. Legacy matrices
without provenance migrate to `unknown` and `playable_ok` lapses until
BOOT+PERF are re-proven on a phone. Manual updates:
`portify matrix --set GATE=pass --device-class physical|avd|headless|unknown`
(default `unknown`; claiming `physical` is a recorded human attestation).

Honest limit: classification is only as good as getprop/serial signals.
It distinguishes emulator from phone; it does not prove the phone is the
one the claim names beyond the recorded fingerprint.

## 16 KB & dex-only honesty

- A project claiming `page_size_16kb` verified on an AVD with
  `PAGE_SIZE < 16384` now **fails** (`verify.avd-16kb-page`, required).
  An explicit non-claimant gets a warn labeled "16 KB runtime unproven".
  A physical 4 KB device run warns that it does not prove the claim.
- Headless APK inspection reports `verify.arm64-runtime`: a dex-only APK
  warns `dex-only: arm64 native runtime untested`; arm64 `.so` presence
  passes with the caveat that loading still needs a device lane.

## Scenario runner (`verify --scenario`)

```bash
portify verify --project <dir> --lane adb --package <pkg> \
  --scenario scenario.json [--scenario-assets <dir>] [--scenario-sha256 <hex>]
```

Declarative JSON steps (`schemas/scenario.schema.json`):
`push_fixture`, `launch`, `wait_for`, `tap`, `swipe`, `key`,
`assert_state`, `assert_frame`, `assert_asset_transport`, `assert_video`,
`force_stop`, `relaunch`, `assert_save_loaded`, `sleep`. Unknown steps
are schema errors, never ignored. `--scenario-sha256` hash-locks the
scenario file; a mismatch is a required failure. The receipt records
per-step status/duration and the scenario hash. Steps stop at the first
failure unless `continue_on_fail: true`. Timeouts cap at 120 s.

Gate evidence a passing scenario can write:

- **INPUT** — tap/swipe/key followed by a passing `assert_state`
  (state-before → asserted state recorded; if the states are identical
  this proves the expected state after input, not causation).
- **LIFECYCLE** — `assert_save_loaded` only counts after a force-stop +
  relaunch in the same scenario.
- **VIDEO** — `assert_video` needs `video_frames` advancing across at
  least two health samples covering `min_seconds` at nominal 30 fps.
- **VISUAL** — `assert_frame` decodes/classifies the screenshot;
  optional motion via mean-luma delta between asserted frames.
- **Asset transport** — `transport: "device"` parses `PortifyAsset`
  logcat lines (status 200/206, MIME, total size) emitted by the shell;
  `transport: "local"` checks the imported files and explicitly labels
  device transport unproven.

Headless lane runs local steps only; device steps fail by name.
Honest limit: a scenario proves the steps written. A weak scenario can
pass a broken game — write steps for import, input, save, and video.

## Behavior gates & GATE_BYPASS anti-gaming

Video/audio expectations derive from the plan
(`runtime_expectations.expects_video` / `expects_audio` /
`video_min_seconds`) or from detected media assets in the project.
`--expects-video`/`--expects-audio` may add an expectation;
`--no-video`/`--no-audio` subtracting a derived expectation requires a
non-empty `--expectation-reason`, which is recorded in the receipt.
Subtracting without a reason is a required failure and the expectation
stands.

When video is expected, the raw log is scanned for bypass evidence
(`GATE_BYPASS`, "video skipped", watchdog skip/release/timeout,
`VideoPlayer.isReady` timeout, `STUCK rs=0`). A bypass fails
`health.gate-bypass` and the VIDEO gate even if `video_frames` advanced —
a watchdog releasing a stuck player is not video playback. A declared
`video_min_seconds` additionally requires counter/scenario coverage.

## Template conformance

```bash
portify template conformance --template rpgmv-webview [--project <dir>] \
  [--lane headless|avd|adb] [--package <pkg>] [--serial <id>] \
  [--force-device] [--import-receipt <file>]
portify claims lint --templates
```

The repo ships its own legal HTML5 fixture
(`templates/conformance/rpgmv-webview-fixture/`): synthetic PNG, a
trailing-moov MP4 (the layout that breaks naive range serving), an OGG
tone, save/Continue via localStorage, named title/gameplay states. No
commercial assets, no RPG Maker runtime.

- **Headless** checks template files, fixture integrity, local asset
  transport through the real scenario runner, device-scenario schema,
  shim health-emitter presence, and claim markers. A headless pass is
  labeled exactly `PASSED (headless; runtime untested — AVD/physical
  conformance UNMEASURED)`.
- **Device lanes** run the fixture scenario on the installed shell,
  collect the fingerprint, and respect the foreground guard. Without a
  package/device the result is INCOMPLETE/UNMEASURED, never green.
- **Receipt import** recomputes the receipt digest; tampered/unsigned
  or wrong-template receipts are refused. Import proves the receipt was
  not edited after the run, not that the run was honest. This is the
  shipped CI path: there is deliberately **no AVD conformance CI job**,
  because it could not be proven to run; mocks never fake-green it.
- **Claims lint**: every strong claim line ("battle-tested", "proven",
  "guaranteed", "fully working", "100%", …) in `templates/shells/*/README.md`
  must carry `[test:<id>]` or `UNVERIFIED`.

The rpgmv-webview shim (v1.2) now emits the `PortifyHealth` telemetry
its own verify lane requires: `frame_p99_ms`/`frame_avg_ms` only after
≥30 measured frame deltas (omitted below that, never zero), draws,
audio/video counters only when actually reachable/measured. The
virtual-https intercept logs `PortifyAsset` transport lines.
**Real-device pilot: UNMEASURED.** Whether `<video>` preload/decode
works through virtual-https vs loopback is unresolved — the fixture's
trailing-moov MP4 exists so the first device conformance receipt decides
it; do not claim either transport works before that receipt.

## Win32 compat-layer profile & PERF adapters

`doctor --source <win32-game-dir>` runs a zero-dependency PE import
probe (MZ/PE, sections, import + delay-import directories, 8 MiB read
cap) and reports the `win32-compat-layer` class profile (experimental):
arch, executable, imports, graphics API (d3d12 > d3d11 > d3d10 > d3d9 >
vulkan > opengl), implied feature level, anti-tamper/platform markers
(section names and Steam/EOS/GOG imports).

Doctor feasibility compares proven game need against proven device
capability (Bifrost report GPU and/or declared `--tier`):

- d3d12 + known Mali-G5x target → `doctor.win32-compat-dx12` **fail**,
  recorded as a Frontier blocker at doctor time instead of on the phone.
- d3d12 + no proven capability → warn, conditional, unproven.
- d3d11/d3d10/d3d9 → warn, conditional via DXVK; descriptor-indexing
  support on the target driver is device-proven only.
- Anti-tamper markers warn by name.

A Bifrost report still **never raises** feasibility; proven need
exceeding proven capability may only lower it. Import evidence is not
runtime behavior: dynamic `LoadLibrary` can reach APIs the imports do
not name, and a d3d12 import does not prove device creation.

PERF for compat-layer ports needs measured evidence with provenance.
Declare in `port-plan.json`:

```json
"performance": { "adapter": { "kind": "gfxinfo" } }
"performance": { "adapter": { "kind": "log-fps", "log_file": "perf.log" } }
```

- `gfxinfo` parses `dumpsys gfxinfo <pkg> framestats` — SurfaceFlinger-
  presented frames, not internal game frame time.
- `log-fps` derives frame time as 1000/fps from log lines — derived,
  not per-frame measured.
- Empty/insufficient samples fail closed. Neither adapter equals an
  internal `frame_p99_ms` emitter; the receipt says which was used.
- `selected_path: "compat-layer"` with only a
  `performance.not_applicable_reason` and no adapter is **INCOMPLETE**
  (`health.perf-adapter` warn, required); the N/A no longer writes a
  PERF gate that looks resolved.

SoC tier budgets stay `provisional: true`. `patterns/soc-tiers.json`
gains a `calibration_entries` format (tier, device model, physical
device class, fingerprint hash, receipt digest, measured p99, date;
validated by `lib/soc-calibration.mjs`). Recording an entry never flips
provisional automatically; no calibrated numbers are invented.

## Doctor bundle, validate version floor, local checkpoint

- `portify doctor --project <dir> --bundle <file>` writes a redacted
  JSON bundle (`kind: "portify-doctor-bundle"`): version, checks,
  feasibility, blockers, class profiles, GPU/fingerprint facts — with
  absolute paths, home dir, device serials, and secret-looking values
  removed. Redaction is best-effort pattern work; review before sharing.
  The bundle is written regardless of the doctor verdict.
- `validate` enforces `plan.min_portify_version` (fail if the CLI is
  older) and warns with the gate changes since `plan.portify_version`
  when a project was stamped by an older CLI. `init` stamps
  `portify_version`. A project stamped by a newer CLI fails rather than
  silently downgrading its contracts.
- `portify checkpoint request --project <dir> --hypothesis "..."
  [--artifact <file>]` is a **local** evaluation checkpoint: mandatory
  hypothesis recorded before the query, project state frozen by sha256
  (artifact, or git commit + contract hashes + working-tree status),
  one frozen hash = one query (a second request on identical state is
  refused), append-only hash-chained ledger
  (`frontier/checkpoint-requests.jsonl`), receipt verifier-signed when a
  verifier exists and labeled unsigned when it does not.
  `checkpoint verify` recomputes the chain. There is no external
  checkpoint service, quota, identity, or anti-abuse — anyone with
  write access to the project can rewrite the ledger; the signature
  only anchors it if the verifier key is held separately.

## CI

CI keeps the Ubuntu/macOS/Windows × Node 20/22 matrix and adds an
`android-tools` job (ubuntu + windows) proving adb/apksigner/aapt2/
zipalign resolve through the CLI's own `resolveTool()` and actually run
on the runner's preinstalled SDK (`scripts/ci-android-tools.mjs`). That
is tool-resolution proof only. AVD/physical conformance in CI remains
UNMEASURED; digest-verified receipt import is the honest path.

## Honest limits (as shipped)

- Physical/AVD template conformance: **UNMEASURED**. Headless fixture
  checks and mock-adb scenario tests do not prove WebView runtime.
- RPGMV health emitter + storage bridge: synthetic-harness proven;
  real-device pilot **UNMEASURED**.
- `<video>` through virtual-https vs loopback: unresolved until the
  first device conformance receipt.
- Scenario runner proves written steps only; same-state INPUT evidence
  is not causal transition proof.
- Fingerprint classification can be `unknown`; manual `--device-class`
  is attestation, not measurement.
- PE probe reads imports only; runtime feature negotiation unproven.
  Win32 real pilot **UNMEASURED**, profile stays experimental, no
  BETA/STABLE claim.
- PERF adapters measure presented/derived frames, not internal frame
  time. SoC budgets remain provisional; calibration format only.
- Checkpoint is local-only; no external service or anti-abuse.
- Doctor code-origin verdicts now derive from
  `patterns/path-registry.json` (`code_origin_compat` per path): e.g.
  `compat-layer` + `binary_only` passes, `engine-rebuild` +
  `binary_only` still fails. The registry must carry an explicit
  verdict for every path × origin or validation errors.
