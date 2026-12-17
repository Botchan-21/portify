/** `portify pivot` */
import path from "node:path";
import { readJsonSafe } from "../lib/schema.mjs";
import { analyzePivot } from "../lib/pivot.mjs";
import { overall, exitCodeForResult, getGitInfo, isCommitStaleForProject, writeReceipt, printSummary } from "./_shared.mjs";

export function cmdPivot(args) {
  const projectDir = path.resolve(args.project || ".");
  const target = args.to || "android-arm64";
  const profileRes = readJsonSafe(path.join(projectDir, "port-profile.json"));
  if (!profileRes.ok) {
    console.error(profileRes.error);
    process.exit(1);
  }
  const pr = profileRes.data;
  const git = getGitInfo(projectDir);
  const stale = isCommitStaleForProject(projectDir, pr.baseline?.repo_commit, git.commit);

  const piv = analyzePivot(pr, target, stale, {
    record: Boolean(args.record || args.write),
    projectDir,
  });
  if (!piv.validTarget) {
    console.error(piv.error);
    process.exit(2);
  }

  const required = ["pivot.baseline-commit", "pivot.assumptions-delta", "pivot.layer-audit"];
  const result = overall(required, piv.checks);
  const { outPath, receipt } = writeReceipt(projectDir, "gate-pivot.json", {
    command: "pivot",
    lane: "static",
    timestamp: new Date().toISOString(),
    delta_report: piv.deltaReport,
    result,
    passed: result === "PASSED",
    required_checks: required,
    checks: piv.checks,
    artifacts: ["port-profile.json"],
  });
  printSummary(`pivot -> ${target}`, receipt, outPath);
  process.exitCode = exitCodeForResult(result);
}
