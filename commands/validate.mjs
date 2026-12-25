/** `portify validate` */
import path from "node:path";
import { validateProjectContracts } from "../lib/schema.mjs";
import { evaluateLocalizationGate } from "../lib/loc-gate.mjs";
import { PORTIFY_ROOT, VERSION, overall, exitCodeForResult, writeReceipt, printSummary } from "./_shared.mjs";

/**
 * Gate changes by release, for the validate version-drift warning
 * (v3.11.0): a project stamped by an older CLI is told which gates got
 * stricter since, instead of silently changing verdicts.
 */
export const GATE_CHANGES = [
  { version: "3.6.0", change: "PERF gate enforce-by-default; missing frame_p99_ms telemetry fails" },
  { version: "3.10.0", change: "localization declaration + signoff/pass evidence required; adb foreground guard" },
  { version: "3.10.1", change: "container-index required headless; headless without --apk is INCOMPLETE" },
  { version: "3.11.0", change: "BOOT+PERF playable_ok requires physical-device provenance; 16 KB claim fail-closed on 4 KB AVD; VIDEO/AUDIO expectations derive from plan/assets and watchdog bypass fails VIDEO; compat-layer PERF N/A without adapter is INCOMPLETE" },
  { version: "3.12.0", change: "localization deferred is a recorded declaration that stays INCOMPLETE (distinct from undeclared); path/platform maturity labels are evidence-based (proven/production retired, beta/stable require pilot_evidence); N64/PS2/DolRecomp codegen adapters are experimental and fixture-tested only" },
  { version: "3.12.1", change: "pilot-verified integration requires per-capability L2 ledger references (metrics/pilot-3.12.1.json); Wii DolRecomp requires hash-bound database/titles.txt; Ghidra export disambiguates duplicate function names; ps2_analyzer ghidra_output = \"\" is absent, not invalid" },
];

export function compareVersions(a, b) {
  const pa = String(a).split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

export function minVersionCheck(plan, cliVersion = VERSION) {
  const min = plan?.min_portify_version;
  if (min && compareVersions(cliVersion, min) < 0) {
    return {
      id: "validate.min-version",
      status: "fail",
      message: `Project requires Portify >= ${min} (plan.min_portify_version) but this CLI is ${cliVersion}; upgrade Portify instead of validating with gates this CLI does not know`,
    };
  }
  const stamped = plan?.portify_version;
  if (stamped && compareVersions(stamped, cliVersion) < 0) {
    const changes = GATE_CHANGES.filter(
      (g) => compareVersions(g.version, stamped) > 0 && compareVersions(g.version, cliVersion) <= 0
    );
    return {
      id: "validate.min-version",
      status: "warn",
      message: `Project was stamped by Portify ${stamped}; this CLI is ${cliVersion}. Gates that changed since: ${changes.length ? changes.map((g) => `${g.version} ${g.change}`).join("; ") : "none recorded"}. Re-run verify; older receipts may no longer support the same verdicts.`,
    };
  }
  if (stamped && compareVersions(stamped, cliVersion) > 0) {
    return {
      id: "validate.min-version",
      status: "fail",
      message: `Project was stamped by Portify ${stamped}, newer than this CLI ${cliVersion}; upgrade Portify instead of downgrading the project contracts`,
    };
  }
  return {
    id: "validate.min-version",
    status: "pass",
    message: min
      ? `CLI ${cliVersion} satisfies plan.min_portify_version ${min}`
      : `CLI ${cliVersion}; no min_portify_version declared`,
  };
}

export function cmdValidate(args) {
  const projectDir = path.resolve(args.project || ".");
  const { checks, plan } = validateProjectContracts(PORTIFY_ROOT, projectDir);
  // v3.10.0: localization is a required gate, not an optional file check.
  const locGate = evaluateLocalizationGate({ projectDir, plan, portifyRoot: PORTIFY_ROOT });
  checks.push(...locGate.checks);
  // v3.11.0: version floor + gate-drift warning.
  const versionCheck = minVersionCheck(plan);
  checks.push(versionCheck);
  const required = ["schema.port-plan", "schema.port-profile", "schema.controls"];
  for (const optId of ["schema.checkpoints", "schema.matrix", "schema.localization", "schema.recipegame"]) {
    if (checks.some((c) => c.id === optId)) required.push(optId);
  }
  required.push(...locGate.required);
  if (versionCheck.status === "fail") required.push("validate.min-version");
  const result = overall(required, checks);
  const { outPath, receipt } = writeReceipt(projectDir, "gate-validate.json", {
    command: "validate",
    lane: "static",
    timestamp: new Date().toISOString(),
    result,
    passed: result === "PASSED",
    required_checks: required,
    checks,
    artifacts: ["port-plan.json", "port-profile.json", "controls.json"],
  });
  printSummary("validate", receipt, outPath);
  process.exitCode = exitCodeForResult(result);
}
