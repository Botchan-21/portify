/** `portify patch-check` */
import fs from "node:fs";
import path from "node:path";
import { readJsonSafe } from "../lib/schema.mjs";
import { overall, exitCodeForResult, writeReceipt, printSummary } from "./_shared.mjs";

export function cmdPatchCheck(args) {
  const projectDir = path.resolve(args.project || ".");
  const planRes = readJsonSafe(path.join(projectDir, "port-plan.json"));
  const checks = [];
  const required = ["patches.upstream-pin", "patches.queue-integrity"];

  if (!planRes.ok) {
    checks.push({
      id: "patches.upstream-pin",
      status: "fail",
      message: planRes.error,
      repair_hint: "Run `portify init` or create a valid port-plan.json with a `patches` object.",
    });
  } else {
    const pCfg = planRes.data.patches;
    if (!pCfg) {
      checks.push({
        id: "patches.upstream-pin",
        status: "skip",
        message: "No `patches` section configured in port-plan.json",
        repair_hint: "Add patches: { upstream_repo, upstream_commit, patches_dir, order: [...] } to port-plan.json.",
      });
    } else {
      const commit = String(pCfg.upstream_commit || "").trim();
      const validPin = /^[0-9a-f]{7,40}$/i.test(commit);
      checks.push({
        id: "patches.upstream-pin",
        status: validPin ? "pass" : "fail",
        message: validPin
          ? `Upstream SDK pinned cleanly to commit ${commit} (${pCfg.upstream_repo || "unspecified repo"})`
          : `patches.upstream_commit ('${commit || "missing"}') must be a pinned 7-40 char git commit hash, not a floating branch`,
        ...(!validPin ? { repair_hint: "Set port-plan.json -> patches.upstream_commit to an exact git SHA." } : {}),
      });

      const pDir = path.resolve(projectDir, args["patches-dir"] || pCfg.patches_dir || "patches");
      const order = Array.isArray(pCfg.order) ? pCfg.order : [];
      const missing = [];
      const invalidDiff = [];

      for (const name of order) {
        const fp = path.join(pDir, name);
        if (!fs.existsSync(fp)) {
          missing.push(name);
          continue;
        }
        const txt = fs.readFileSync(fp, "utf8");
        if (!txt.trim() || !/^---\s+/m.test(txt) || !/^\+\+\+\s+/m.test(txt)) {
          invalidDiff.push(name);
        }
      }

      const diskPatches = fs.existsSync(pDir) ? fs.readdirSync(pDir).filter((f) => /\.patch$/i.test(f)) : [];
      const orderSet = new Set(order);
      const orphaned = diskPatches.filter((f) => !orderSet.has(f));

      const problems = [];
      if (missing.length) problems.push(`missing: ${missing.join(", ")}`);
      if (invalidDiff.length) problems.push(`invalid unified diff: ${invalidDiff.join(", ")}`);
      if (orphaned.length) problems.push(`unlisted/orphaned in ${path.basename(pDir)}/: ${orphaned.join(", ")}`);

      checks.push({
        id: "patches.queue-integrity",
        status: problems.length ? "fail" : "pass",
        message: problems.length
          ? `Ordered patch queue errors: ${problems.join(" | ")}`
          : `All ${order.length} ordered patch(es) verified as valid unified diffs with zero orphans`,
        ...(problems.length
          ? { repair_hint: "Ensure every .patch file in patches/ is listed in port-plan.json -> patches.order[] and formatted as a unified diff." }
          : {}),
      });
    }
  }

  const result = overall(required, checks);
  const { outPath, receipt } = writeReceipt(projectDir, "gate-patch-check.json", {
    command: "patch-check",
    lane: "static",
    timestamp: new Date().toISOString(),
    result,
    passed: result === "PASSED",
    required_checks: required,
    checks,
    artifacts: ["port-plan.json"],
  });
  printSummary("patch-check", receipt, outPath);
  process.exitCode = exitCodeForResult(result);
}
