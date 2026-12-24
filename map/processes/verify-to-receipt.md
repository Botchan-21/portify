---
status: verified
verified_at: 2026-12-25
verified_against: 859bfd4 (v3.11.0 tree)
---

# Process: verify → receipt → matrix gate

Input: a port project with typed contracts and a built artifact (APK/binary/shell). Output: a named-check receipt for the lane that ran, and matrix gates updated only with evidence of the provenance the gate requires.

## Movement

1. `verify` selects the lane (headless/adb/avd/pc/parity) in [`commands/verify.mjs`](../../commands/verify.mjs) and delegates to `commands/verify/` lane modules; required inputs missing for the lane (e.g. headless Android without `--apk`) end INCOMPLETE, never PASSED.
2. `lib/` evaluators compute checks: container-index, behavior expectations/GATE_BYPASS, PERF budget and adapters, scenario steps, localization gate, evidence requirements. Device lanes run under the foreground guard; `--force-device` is recorded in the receipt.
3. The receipt is written with named checks, CLI version, and digest ([`commands/_shared.mjs:268`](../../commands/_shared.mjs)); headless passes are labeled boot-untested until a device-lane receipt for the same APK sha exists.
4. Matrix gates update through [`lib/matrix.mjs:129`](../../lib/matrix.mjs) with device class + fingerprint provenance; `playable_ok` recomputes ([`lib/matrix.mjs:76`](../../lib/matrix.mjs)) and still needs human signoff. SOAK stays manual — PERF samples never mark it.
5. Claims lint then refuses prose ("playable", "60 fps", "release-ready") the receipts/matrix do not support.

Consumes: [../objects/port-contracts.md](../objects/port-contracts.md), artifact, optional scenario/device evidence. Produces: [../objects/receipts.md](../objects/receipts.md), [../objects/verification-matrix.md](../objects/verification-matrix.md) updates.

## If you change this

- Hits: check ids (stable API), lane required-input rules, provenance stamping, exit codes. Weakening a required check to warn is a breaking verdict change and belongs in the changelog as such; the sabotage suite must gain the case that used to pass.
- Does not hit: doctor feasibility or Frontier state. A failed verify on a feasible plan is normal iteration, not a blocker by itself.

See: [../../references/testing-lanes.md](../../references/testing-lanes.md), [../../references/runtime-conformance.md](../../references/runtime-conformance.md), [../../references/performance.md](../../references/performance.md).
