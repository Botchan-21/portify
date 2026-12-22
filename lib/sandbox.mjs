/**
 * Sandbox policy and audit (v3.1.0 phase 4).
 *
 * This phase ships the versioned policy and the audit, not an isolation
 * backend. The audit is honest about that: `sandbox_gate_passed` stays false
 * until a real backend (microVM / user-namespace + seccomp / WSL2) proves
 * egress denial and workspace confinement with escape tests. A Node wrapper
 * claiming to be a sandbox would be false security.
 */
import fs from "node:fs";
import path from "node:path";
import { frontierDir } from "./frontier-ledger.mjs";

export const SECRET_PATTERNS = [
  { id: "github-token", pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { id: "aws-access-key", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { id: "private-key-block", pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { id: "bearer-token", pattern: /\bBearer\s+[A-Za-z0-9._-]{20,}\b/ },
];
export const SECRET_FILE_NAMES = /(^|\/)(\.env(\..*)?|.*\.keystore|.*\.jks|id_rsa|id_ed25519|credentials.*|.*secret.*)$/i;
const SKIP_DIRS = new Set([".git", "node_modules", "receipts"]);

export function defaultSandboxPolicy() {
  return {
    schema_version: "1.0",
    tier: 1,
    backend: "none",
    sandbox_gate_passed: false,
    network: { egress: "deny", dns: "deny" },
    mounts: [
      { path: "workspace/", mode: "rw" },
      { path: "input/game/", mode: "ro" },
      { path: "frontier/oracles/", mode: "none" },
    ],
    limits: { cpu_seconds: 3600, memory_mb: 8192, pids: 512, disk_mb: 20480 },
    on_violation: "kill_and_log",
    secrets_scan: true,
    phases: {
      research: { network: "allow", untrusted_code: "deny", oracle_access: "deny" },
      experiment: { network: "deny", untrusted_code: "sandbox-only", oracle_access: "deny" },
    },
  };
}

export function sandboxPolicyFile(projectDir) {
  return path.join(frontierDir(projectDir), "sandbox-policy.json");
}

export function loadSandboxPolicy(projectDir) {
  const file = sandboxPolicyFile(projectDir);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function validateSandboxPolicy(policy) {
  const errors = [];
  if (!policy) return ["sandbox policy is missing"];
  if (policy.network?.egress !== "deny") errors.push("network.egress must be deny (no package-proxy path out)");
  if (policy.network?.dns !== "deny") errors.push("network.dns must be deny");
  if (policy.secrets_scan !== true) errors.push("secrets_scan must be true");
  if (policy.on_violation !== "kill_and_log") errors.push("on_violation must be kill_and_log");
  const oracleMount = (policy.mounts || []).find((m) => String(m.path).includes("oracles"));
  if (!oracleMount || oracleMount.mode !== "none") {
    errors.push("oracle directory must be mounted as mode none for experiments");
  }
  if (policy.sandbox_gate_passed && (!policy.backend || policy.backend === "none")) {
    errors.push("sandbox_gate_passed cannot be true without a real isolation backend");
  }
  return errors;
}

function walk(dir, depth, out) {
  if (depth < 0) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name), depth - 1, out);
    } else if (entry.isFile()) {
      out.push(path.join(dir, entry.name));
    }
  }
}

/**
 * Audit the project workspace against the policy: secret material, policy
 * shape, and the honest gate state. Returns findings; `ok` means no policy
 * violation was found, not that isolation exists.
 */
export function auditSandbox(projectDir) {
  const policy = loadSandboxPolicy(projectDir);
  const errors = validateSandboxPolicy(policy);
  const findings = [];
  const files = [];
  walk(projectDir, 5, files);
  for (const file of files) {
    const rel = path.relative(projectDir, file).replace(/\\/g, "/");
    if (SECRET_FILE_NAMES.test(rel)) {
      findings.push({ id: "secret-file", path: rel, message: "secret-bearing file inside the experiment workspace" });
      continue;
    }
    if (!/\.(json|jsonl|md|txt|mjs|js|ts|toml|yaml|yml|ini|cfg)$/i.test(rel)) continue;
    let text;
    try {
      if (fs.statSync(file).size > 1024 * 1024) continue;
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const { id, pattern } of SECRET_PATTERNS) {
      if (pattern.test(text)) {
        findings.push({ id, path: rel, message: `possible secret material (${id}) in workspace file` });
      }
    }
  }
  const envSecrets = Object.keys(process.env).filter((k) =>
    /(TOKEN|SECRET|PASSWORD|API[_-]?KEY|PRIVATE|CREDENTIAL)/i.test(k)
  );
  return {
    ok: errors.length === 0 && findings.length === 0,
    policy_errors: errors,
    findings,
    env_secret_names: envSecrets,
    backend: policy?.backend || "none",
    sandbox_gate_passed: Boolean(policy?.sandbox_gate_passed),
    gate_note: policy?.sandbox_gate_passed
      ? "sandbox gate passed"
      : "sandbox gate NOT passed: no isolation backend proven yet; L3+ stays locked and untrusted code must not run outside a real sandbox",
  };
}
