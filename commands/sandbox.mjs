/** `portify sandbox` — split from commands/oracle.mjs in v3.11.1 Phase C; behavior unchanged. */
import fs from "node:fs";
import path from "node:path";
import { frontierDir } from "../lib/frontier-ledger.mjs";
import { defaultSandboxPolicy, sandboxPolicyFile, loadSandboxPolicy, auditSandbox } from "../lib/sandbox.mjs";
import { detectBackend, runInSandbox } from "../lib/sandbox-backend.mjs";
import { runEscapeTest, gateStatus } from "../lib/sandbox-escape.mjs";

export function cmdSandbox(args) {
  const sub = args._[1] || "audit";
  const projectDir = path.resolve(args.project || ".");

  if (sub === "policy") {
    const file = sandboxPolicyFile(projectDir);
    if (!fs.existsSync(file) || args.force) {
      fs.mkdirSync(frontierDir(projectDir), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(defaultSandboxPolicy(), null, 2) + "\n", "utf8");
      console.log(`Sandbox policy written: ${file} (egress deny, oracle mount none, gate not passed)`);
    }
    console.log(JSON.stringify(loadSandboxPolicy(projectDir), null, 2));
    return;
  }

  if (sub === "audit") {
    if (!loadSandboxPolicy(projectDir)) {
      console.error("No sandbox policy. Run `portify sandbox policy --project <dir>` first.");
      process.exit(2);
    }
    const audit = auditSandbox(projectDir);
    if (args.json) {
      console.log(JSON.stringify(audit, null, 2));
    } else {
      console.log(`\n=== portify sandbox audit ===`);
      console.log(`Backend: ${audit.backend}; gate passed: ${audit.sandbox_gate_passed}`);
      console.log(audit.gate_note);
      for (const error of audit.policy_errors) console.log(`  [POLICY] ${error}`);
      for (const finding of audit.findings) console.log(`  [SECRET] ${finding.path}: ${finding.message}`);
      if (audit.env_secret_names.length) {
        console.log(`  [ENV] secret-like variables present (names only): ${audit.env_secret_names.join(", ")}`);
      }
      console.log(audit.ok ? "Audit: no policy violation or secret material found." : "Audit: FAILED");
      console.log("");
    }
    process.exitCode = audit.ok ? 0 : 1;
    return;
  }

  if (sub === "doctor") {
    const info = detectBackend();
    const policy = loadSandboxPolicy(projectDir);
    const report = {
      backend: info.backend,
      backend_version: info.version || null,
      distro: info.distro || null,
      capabilities: info.capabilities || null,
      reason: info.reason || null,
      policy_present: Boolean(policy),
      sandbox_gate_passed: policy ? gateStatus({ projectDir, policy, backendInfo: info }).passed : false,
      gate_note: policy
        ? gateStatus({ projectDir, policy, backendInfo: info }).reason
        : "sandbox gate NOT passed: no policy; L3+ stays locked",
    };
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`\n=== portify sandbox doctor ===`);
      console.log(`Backend: ${report.backend}${report.distro ? ` (distro ${report.distro})` : ""}`);
      if (report.reason) console.log(`Reason : ${report.reason}`);
      if (report.capabilities) console.log(`Caps   : ${Object.entries(report.capabilities).map(([k, v]) => `${k}=${v}`).join(", ")}`);
      console.log(`Policy : ${report.policy_present ? "present" : "missing (run portify sandbox policy)"}`);
      console.log(report.gate_note);
      console.log("");
    }
    process.exitCode = info.backend === "none" ? 1 : 0;
    return;
  }

  if (sub === "run") {
    const policy = loadSandboxPolicy(projectDir);
    if (!policy) {
      console.error("No sandbox policy. Run `portify sandbox policy --project <dir>` first.");
      process.exit(2);
    }
    let argv = null;
    try {
      argv = JSON.parse(args.argv || "null");
    } catch {
      argv = null;
    }
    if (!Array.isArray(argv) || argv.length === 0) {
      console.error("sandbox run requires --argv '[\"node\",\"experiment.mjs\"]'");
      process.exit(2);
    }
    const backendInfo = detectBackend();
    policy.sandbox_gate_passed = gateStatus({ projectDir, policy, backendInfo }).passed;
    const result = runInSandbox({
      backendInfo,
      policy,
      argv,
      projectDir,
      level: args.level || "L2",
    });
    if (!result.ok) {
      console.error(`Sandbox run refused:\n  - ${result.errors.join("\n  - ")}`);
      process.exit(1);
    }
    console.log(`[sandbox ${result.backend}] applied: ${result.applied.join("; ")}`);
    process.exitCode = result.status;
    return;
  }

  if (sub === "escape-test") {
    const policy = loadSandboxPolicy(projectDir);
    if (!policy) {
      console.error("No sandbox policy. Run `portify sandbox policy --project <dir>` first.");
      process.exit(2);
    }
    const backendInfo = detectBackend();
    const result = runEscapeTest({ projectDir, policy, backendInfo });
    if (!result.ok) {
      console.error(`Escape test refused:\n  - ${result.errors.join("\n  - ")}`);
      process.exit(1);
    }
    const { evidence } = result;
    // The policy flag mirrors the evidence; it is never set by hand.
    policy.sandbox_gate_passed = evidence.passed;
    policy.backend = evidence.backend;
    fs.writeFileSync(sandboxPolicyFile(projectDir), JSON.stringify(policy, null, 2) + "\n", "utf8");
    if (args.json) {
      console.log(JSON.stringify(evidence, null, 2));
    } else {
      console.log(`\n=== portify sandbox escape-test (${evidence.backend}) ===`);
      for (const attempt of evidence.attempts) {
        console.log(`  ${attempt.escaped ? "[ESCAPED]  " : "[CONTAINED]"} ${attempt.id}${attempt.escaped ? ` — ${attempt.detail}` : ""}`);
      }
      console.log(evidence.passed
        ? "Gate PASSED on this machine. Evidence: frontier/sandbox-gate.json"
        : "Gate NOT passed. L3+ stays locked; see frontier/sandbox-gate.json");
      console.log("");
    }
    process.exitCode = evidence.passed ? 0 : 1;
    return;
  }

  console.error(`Unknown sandbox subcommand '${sub}'. Valid subcommands: policy, audit, doctor, run, escape-test`);
  process.exit(2);
}
