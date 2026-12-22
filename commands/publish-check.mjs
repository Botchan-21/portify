/** `portify publish-check` — shell-only publication staging check (check/report only, never pushes). */
import fs from "node:fs";
import path from "node:path";
import { readJsonSafe } from "../lib/schema.mjs";
import { evaluatePublishStaging } from "../lib/publish-check.mjs";
import { overall, exitCodeForResult, writeReceipt, printSummary } from "./_shared.mjs";

export function cmdPublishCheck(args) {
  const projectDir = path.resolve(args.project || ".");
  const stagingDir = path.resolve(args.dir || args.staging || projectDir);
  const plan = readJsonSafe(path.join(projectDir, "port-plan.json")).data;
  const { checks, required } = evaluatePublishStaging({ stagingDir, plan });
  const result = overall(required, checks);
  const receiptDir = fs.existsSync(projectDir) ? projectDir : stagingDir;
  const { outPath, receipt } = writeReceipt(receiptDir, "gate-publish-check.json", {
    command: "publish-check",
    lane: "static",
    timestamp: new Date().toISOString(),
    staging_dir: stagingDir,
    note: "Check/report only: publish-check never pushes, creates a repo, or publishes a release.",
    result,
    passed: result === "PASSED",
    required_checks: required,
    checks,
    artifacts: [],
  });
  printSummary("publish-check", receipt, outPath);
  process.exitCode = exitCodeForResult(result);
}
