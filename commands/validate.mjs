/** `portify validate` */
import path from "node:path";
import { validateProjectContracts } from "../lib/schema.mjs";
import { PORTIFY_ROOT, overall, exitCodeForResult, writeReceipt, printSummary } from "./_shared.mjs";

export function cmdValidate(args) {
  const projectDir = path.resolve(args.project || ".");
  const { checks } = validateProjectContracts(PORTIFY_ROOT, projectDir);
  const required = ["schema.port-plan", "schema.port-profile", "schema.controls"];
  for (const optId of ["schema.checkpoints", "schema.matrix", "schema.localization", "schema.recipegame"]) {
    if (checks.some((c) => c.id === optId)) required.push(optId);
  }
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
