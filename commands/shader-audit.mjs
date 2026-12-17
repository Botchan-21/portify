/** `portify shader-audit` */
import path from "node:path";
import { auditShaderDir } from "../lib/tooling.mjs";
import { overall, exitCodeForResult, resolveTool, writeReceipt, printSummary } from "./_shared.mjs";

/**
 * v2.0.0 Subcommand: `portify shader-audit` — static & glslangValidator audit for dumped/override shaders.
 */
export function cmdShaderAudit(args) {
  const projectDir = path.resolve(args.project || ".");
  const shaderDir = args.dir ? path.resolve(args.dir) : path.join(projectDir, "shader_overrides");
  const glslangBin = args["no-glslang"] ? null : resolveTool("glslangValidator");
  const audit = auditShaderDir(shaderDir, glslangBin);
  const req = audit.checks.map((c) => c.id);
  const result = overall(req, audit.checks);
  const { outPath, receipt } = writeReceipt(projectDir, "gate-shader-audit.json", {
    command: "shader-audit",
    lane: "static",
    timestamp: new Date().toISOString(),
    result,
    passed: result === "PASSED",
    required_checks: req,
    shader_findings: audit.findings,
    checks: audit.checks,
    artifacts: [shaderDir],
  });
  printSummary("shader-audit", receipt, outPath);
  process.exitCode = exitCodeForResult(result);
}
