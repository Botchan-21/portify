/** `portify re init | progress | check` — AI Reverse-Engineering Workspace & Recomp Coverage Gate.
 *
 * Deterministic RE tracking: total functions / instructions / overlays, recompiled vs verified vs fallback,
 * dead_ends.md (re-skill style) merging with HANDOFF.md ruled-out list, regression detection when fallback
 * count rises between commits. No source-of-truth claims beyond measured counters.
 */
import fs from "node:fs";
import path from "node:path";
import { readJsonSafe } from "../lib/schema.mjs";
import { PORTIFY_ROOT, VERSION, overall, exitCodeForResult, writeReceipt, printSummary } from "./_shared.mjs";

const RE_STATE_NAMES = ["recomp-progress.json", "dead_ends.md", "labels.csv"];

export function cmdRe(args) {
  const sub = args._[1] || "init";
  const projectDir = path.resolve(args.project || ".");
  const stateDir = path.join(projectDir, "re");

  if (sub === "init") {
    fs.mkdirSync(stateDir, { recursive: true });
    const reverseTpl = path.join(PORTIFY_ROOT, "templates", "re", "REVERSE.template.md");
    const labelsTpl = path.join(PORTIFY_ROOT, "templates", "re", "labels.template.csv");
    const reverseDst = path.join(stateDir, "REVERSE.md");
    const labelsDst = path.join(stateDir, "labels.csv");
    if (fs.existsSync(reverseTpl) && !fs.existsSync(reverseDst)) fs.copyFileSync(reverseTpl, reverseDst);
    if (fs.existsSync(labelsTpl) && !fs.existsSync(labelsDst)) fs.copyFileSync(labelsTpl, labelsDst);
    const progressPath = path.join(stateDir, "recomp-progress.json");
    let progress = { schema_version: "1.0", game_id: path.basename(projectDir), total_functions: 0, recompiled_functions: 0, verified_functions: 0, fallback_functions: 0, overlays: [], previous: null, updated_at: new Date().toISOString() };
    if (fs.existsSync(progressPath)) {
      const res = readJsonSafe(progressPath);
      if (res.ok) progress = res.data;
    }
    progress.previous = progress.total_functions > 0 ? { ...progress, updated_at: undefined } : null;
    fs.writeFileSync(progressPath, JSON.stringify(progress, null, 2) + "\n", "utf8");
    console.log(`[portify re init] Initialized RE workspace at ${stateDir}`);
    console.log(`  REVERSE.md : ${fs.existsSync(reverseDst) ? "created" : "template missing"}`);
    console.log(`  labels.csv : ${fs.existsSync(labelsDst) ? "created" : "template missing"}`);
    console.log(`  recomp-progress.json : created/preserved`);
    return;
  }

  if (sub === "progress") {
    const progressPath = path.join(stateDir, "recomp-progress.json");
    const res = readJsonSafe(progressPath);
    if (!res.ok) {
      console.error(`Missing ${progressPath}. Run 'portify re init' first.`);
      process.exit(2);
    }
    const p = res.data;
    const total = Number(p.total_functions || 0);
    const rec = Number(p.recompiled_functions || 0);
    const ver = Number(p.verified_functions || 0);
    const fb = Number(p.fallback_functions || 0);
    const pct = total ? Math.round((rec / total) * 1000) / 10 : 0;
    console.log(`\n=== portify re progress (${p.game_id}) ===`);
    console.log(`total_functions      : ${total}`);
    console.log(`recompiled_functions : ${rec}`);
    console.log(`verified_functions   : ${ver}`);
    console.log(`fallback_functions   : ${fb}`);
    console.log(`recomp coverage      : ${pct}%`);
    console.log(`overlays             : ${Array.isArray(p.overlays) ? p.overlays.length : 0}`);
    if (p.previous) {
      const prevFb = Number(p.previous.fallback_functions || 0);
      if (fb > prevFb) {
        console.log(`REGRESSION: fallback_functions ${prevFb} -> ${fb} (increased)`);
      } else {
        console.log(`fallback_functions stable or improved (${prevFb} -> ${fb})`);
      }
    }
    return;
  }

  if (sub === "check") {
    const progressPath = path.join(stateDir, "recomp-progress.json");
    const res = readJsonSafe(progressPath);
    if (!res.ok) {
      console.error(`Missing ${progressPath}. Run 'portify re init' first.`);
      process.exit(2);
    }
    const p = res.data;
    const errors = [];
    const checks = [];
    const total = Number(p.total_functions || 0);
    const rec = Number(p.recompiled_functions || 0);
    const ver = Number(p.verified_functions || 0);
    const fb = Number(p.fallback_functions || 0);
    if (rec + fb > total) errors.push(`recompiled(${rec}) + fallback(${fb}) > total(${total})`);
    if (ver > rec) errors.push(`verified(${ver}) > recompiled(${rec})`);
    checks.push({ id: "re.coverage-math", status: errors.length ? "fail" : "pass", message: errors.length ? errors.join("; ") : "coverage counters consistent" });
    if (p.previous && Number(p.fallback_functions || 0) > Number(p.previous.fallback_functions || 0)) {
      checks.push({ id: "re.fallback-regression", status: "warn", message: `fallback_functions increased vs previous commit (regression)` });
    } else {
      checks.push({ id: "re.fallback-regression", status: "pass", message: "no fallback regression vs previous commit" });
    }
    if (!Array.isArray(p.overlays)) errors.push("overlays must be an array");
    checks.push({ id: "re.overlays", status: errors.includes("overlays must be an array") ? "fail" : "pass", message: `overlays count: ${Array.isArray(p.overlays) ? p.overlays.length : 0}` });
    const required = ["re.coverage-math", "re.fallback-regression", "re.overlays"];
    const result = overall(required, checks);
    const { outPath, receipt } = writeReceipt(projectDir, "gate-re.json", {
      command: "re",
      lane: "static",
      timestamp: new Date().toISOString(),
      result,
      passed: result === "PASSED",
      required_checks: required,
      checks,
      coverage: { total_functions: total, recompiled_functions: rec, verified_functions: ver, fallback_functions: fb },
      artifacts: [progressPath],
    });
    printSummary("re", receipt, outPath);
    process.exitCode = exitCodeForResult(result);
    return;
  }

  console.error(`Unknown 're' subcommand '${sub}'. Use: init | progress | check`);
  process.exit(2);
}
