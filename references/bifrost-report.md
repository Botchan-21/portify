# Playbook: Bifrost device reports as Portify evidence

Bifrost (Botchan-21/bifrost) is the Vulkan compatibility bridge for Mali
devices. Its device report (schema v1, `kind: "bifrost-device-report"`,
captured with `bifrost_bench --probe-json`) describes one GPU/driver/Bifrost
combination: GPU name, vendor/device/driver ids, Vulkan API version, native
extensions and features, format flags, micro-test results, and the stock vs
Bifrost extension/feature delta. Since Portify 3.8.0, doctor and verify
consume that report as device evidence.

## Commands

```bash
portify doctor --project <dir> --source <game-dir> --bifrost-report <device-report.json>
portify verify --project <dir> --lane adb --bifrost-report <device-report.json> --expect-gpu Mali-G57
```

## Semantics (honest limits)

- **Evidence, not proof.** A report describes a device, not a game. It never
  upgrades a doctor feasibility verdict: doctor without `--source` stays
  capped at CONDITIONAL with or without a report, and a report cannot lift
  BLOCKED_PROVEN or FRONTIER.
- **Strict validation.** Unknown `schema_version` or `kind` is refused, not
  guessed. Privacy fields Bifrost forbids (serials, Android ID, IP, location,
  installed apps, file paths) are rejected. Malformed ids, duplicate
  extensions, and invalid micro-test entries fail the check.
- **Capability classes.** Receipts embed a `bifrost_report` summary with the
  extension delta (stock -> Bifrost), the BC/feature delta, and per-feature
  classes (`native`/`exact`/`variant`/`approx`/`stub`/`impossible`, mirroring
  the Bifrost 1.5.1 registry; native hardware support wins). Receipt schema
  stays `1.0`; the field is additive and optional.
- **Doctor warnings.** Synthetic reports, stub-class features the report
  claims Bifrost gained (honest Bifrost never advertises stubs; that means
  compat mode or a bad report), missing `textureCompressionBC` (BCn textures
  then need ETC2/ASTC transcoding), and unclean micro-tests all warn and make
  the verdict CONDITIONAL. A refused (invalid) report fails doctor.
- **Verify refusals.** When `--bifrost-report` is supplied it is a required
  check. Synthetic fixtures, stub-advertising reports, unclean micro-tests,
  and GPU mismatch against `--expect-gpu <substring>` are refused as device
  evidence and fail verification.
- **No gate is weakened.** The report substitutes for nothing: health/PERF
  enforcement is unchanged (missing `frame_p99_ms` still fails), SOAK stays
  manual, and `playable_ok` still needs every matrix gate plus human signoff.

## Fixture

`test/fixtures/bifrost-device-report-mali-g57.json` is a real capture from an
Infinix X678B (MT6789, Mali-G57 MC2, Android 14, Vulkan 1.1.177, Bifrost
1.5.0 probe): 69 stock extensions -> 74 with Bifrost,
`textureCompressionBC` false -> true, stubs honestly not advertised, timeline
semaphore native on the stock driver. Negative tests mutate this fixture
(unknown schema/kind, privacy field, synthetic flag, stub advertised, GPU
mismatch) rather than inventing reports.
