#!/usr/bin/env node
/**
 * Synthetic end-to-end dogfood for Portify 3.9.0 auditable tools.
 * Uses a fake REA executable and synthetic artifact in a temp directory.
 * This proves contracts only; it is not a real Electron/.NET/N64 pilot.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { REA_CATALOG_IDENTITY } from "../lib/adapters/rea.mjs";
import { loadToolRegistry, nodeVersionSatisfies } from "../lib/tool-registry.mjs";

const reaDescriptor = loadToolRegistry().tools.find((tool) => tool.id === "rea");
if (!nodeVersionSatisfies(reaDescriptor.runtime.node)) {
  console.log(JSON.stringify({
    synthetic: true,
    status: "unsupported_environment",
    pilot_outcome_metrics: "UNMEASURED",
    reason: `rea requires Node ${reaDescriptor.runtime.node}; current ${process.version}`,
  }, null, 2));
  process.exit(0);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(root, "bin", "portify.mjs");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "portify-dogfood-390-"));

function run(args, expect = [0]) {
  const res = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" });
  if (!expect.includes(res.status)) {
    throw new Error(`portify ${args.join(" ")} exited ${res.status}\n${res.stdout}\n${res.stderr}`);
  }
  return res;
}

try {
  const project = path.join(tmp, "project");
  run(["init", "--dir", project, "--id", "dogfood-390", "--from", "windows-x64", "--to", "android-arm64", "--path", "compat-layer"]);
  const artifact = path.join(tmp, "artifact.bin");
  fs.writeFileSync(artifact, "synthetic dogfood artifact\n", "utf8");

  const fakeRea = path.join(tmp, "fake-rea.mjs");
  fs.writeFileSync(fakeRea, `#!/usr/bin/env node
const catalog = ${JSON.stringify(REA_CATALOG_IDENTITY)};
const args = process.argv.slice(2);
if (args[0] === "providers" || args[0] === "capabilities") {
  console.log(JSON.stringify({ version: "7.2.0", server_identity: { catalog } }));
} else if (args[0] === "inspect-artifact") {
  console.log(JSON.stringify({ evidence_id: "ev_dogfood_rea", evidence_format: 2, operation: "inspect_artifact", subject: { identity: { format: "synthetic" } }, limitations: [], normalized_result: { entries: ["artifact.bin"] } }));
} else {
  console.error("unsupported fake REA command");
  process.exit(1);
}
`, "utf8");
  fs.chmodSync(fakeRea, 0o755);
  const reaExecutable = process.platform === "win32" ? process.execPath : fakeRea;
  const reaArgs = process.platform === "win32" ? [fakeRea] : [];
  // The auditable runner invokes the descriptor argv directly; on POSIX the
  // shebang fake is the executable. Windows dogfood uses the same contract
  // tests for .cmd shim handling instead of this script.
  if (reaArgs.length) throw new Error("dogfood script fake executable is POSIX-only; run contract tests on Windows");

  const resolved = JSON.parse(run(["tools", "resolve", "--capability", "artifact-inventory", "--json"]).stdout);
  const preflight = JSON.parse(run(["tools", "preflight", "--tool", "rea", "--executable", reaExecutable, "--json"]).stdout);
  const m2 = JSON.parse(run([
    "tools", "run", "--tool", "rea", "--capability", "artifact-inventory",
    "--input", artifact, "--executable", reaExecutable, "--project", project, "--json",
  ]).stdout);

  const m1Record = path.join(tmp, "rea-m1.json");
  fs.writeFileSync(m1Record, JSON.stringify({
    evidence_id: "ev_dogfood_m1", evidence_format: 2, operation: "inspect_artifact",
    subject: { identity: { format: "synthetic" } }, limitations: [],
    normalized_result: { entries: ["artifact.bin"] },
  }) + "\n", "utf8");
  const m1 = JSON.parse(run([
    "evidence", "import-rea", "--project", project, "--bundle", m1Record,
    "--artifact", artifact, "--json",
  ]).stdout);

  const doctor = run(["doctor", "--project", project, "--require-evidence", "ev_dogfood_rea"]);
  const verifyT1 = run(["verify", "--project", project, "--require-evidence", "ev_dogfood_m1"], [3]);
  const report = path.join(tmp, "report.html");
  run(["report", "--project", project, "--out", report]);
  const html = fs.readFileSync(report, "utf8");

  fs.appendFileSync(artifact, "tampered\n", "utf8");
  const stale = run(["evidence", "verify", "--project", project, "--artifact", artifact, "--json"], [1]);

  const result = {
    synthetic: true,
    pilot_outcome_metrics: "UNMEASURED",
    resolved_tool: resolved.tool.id,
    preflight_ok: preflight.ok,
    m2_trust: m2.assessment.trust_level,
    m1_trust: m1.assessment.trust_level,
    doctor_mentions_evidence: /evidence\.trust/.test(doctor.stdout),
    verify_t1_exit: verifyT1.status,
    report_mentions_evidence: /evidence_summary|T2/.test(html),
    stale_artifact_rejected: stale.status === 1,
  };
  if (!(result.preflight_ok && result.m2_trust === "T2" && result.m1_trust === "T1" &&
        result.doctor_mentions_evidence && result.verify_t1_exit === 3 &&
        result.report_mentions_evidence && result.stale_artifact_rejected)) {
    throw new Error(`dogfood assertions failed: ${JSON.stringify(result)}`);
  }
  console.log(JSON.stringify(result, null, 2));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
