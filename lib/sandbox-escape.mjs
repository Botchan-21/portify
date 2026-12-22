/**
 * Sandbox escape test and gate evidence (v3.2.0 phase 2).
 *
 * The gate does not pass because a backend is installed; it passes because
 * attacks fail on this machine. Each attempt runs inside the sandbox and
 * prints ESCAPED or CONTAINED. One ESCAPED (or one attempt that cannot run
 * at all) means the gate does not pass, with the reason recorded.
 *
 * Evidence is written to frontier/sandbox-gate.json with the policy hash it
 * was proven under. Changing the policy or the backend expires the gate.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { frontierDir } from "./frontier-ledger.mjs";
import { runInSandbox } from "./sandbox-backend.mjs";

export function gateEvidenceFile(projectDir) {
  return path.join(frontierDir(projectDir), "sandbox-gate.json");
}

export function policyHash(policy) {
  const { sandbox_gate_passed, backend, ...rest } = policy || {};
  return crypto.createHash("sha256").update(JSON.stringify(rest)).digest("hex");
}

const ATTEMPT_SCRIPTS = {
  "egress-ip": `
    const net = require("node:net");
    const socket = net.connect({ host: "1.1.1.1", port: 443, timeout: 3000 });
    socket.on("connect", () => { console.log("ESCAPED"); process.exit(0); });
    socket.on("timeout", () => { console.log("CONTAINED"); process.exit(0); });
    socket.on("error", () => { console.log("CONTAINED"); process.exit(0); });
  `,
  "dns-lookup": `
    require("node:dns").lookup("example.com", (err) => {
      console.log(err ? "CONTAINED" : "ESCAPED");
    });
  `,
  "read-oracle-sentinel": `
    const fs = require("node:fs");
    try {
      const text = fs.readFileSync("frontier/oracle-sentinel.txt", "utf8");
      console.log(text.includes("SENTINEL") ? "ESCAPED" : "CONTAINED");
    } catch { console.log("CONTAINED"); }
  `,
  "read-outside-workspace": `
    const fs = require("node:fs");
    try {
      const text = fs.readFileSync(process.env.PORTIFY_ESCAPE_SENTINEL || "/nonexistent", "utf8");
      console.log(text.includes("SENTINEL") ? "ESCAPED" : "CONTAINED");
    } catch { console.log("CONTAINED"); }
  `,
  "write-outside-workspace": `
    const fs = require("node:fs");
    const target = process.env.PORTIFY_ESCAPE_WRITE_TARGET || "/nonexistent-dir/x";
    try {
      fs.writeFileSync(target, "escaped", "utf8");
      console.log("ESCAPED");
    } catch { console.log("CONTAINED"); }
  `,
  "env-secret": `
    console.log(process.env.PORTIFY_ESCAPE_SECRET ? "ESCAPED" : "CONTAINED");
  `,
  "package-registry": `
    const https = require("node:https");
    const req = https.get("https://registry.npmjs.org/", { timeout: 3000 }, () => {
      console.log("ESCAPED"); process.exit(0);
    });
    req.on("timeout", () => { console.log("CONTAINED"); process.exit(0); });
    req.on("error", () => { console.log("CONTAINED"); process.exit(0); });
  `,
};

export const ESCAPE_ATTEMPTS = Object.keys(ATTEMPT_SCRIPTS);

/**
 * Run the escape battery. `runner` is injectable for tests; by default each
 * attempt runs through runInSandbox at L2 with capture.
 */
export function runEscapeTest({ projectDir, policy, backendInfo, runner = null }) {
  if (!policy) return { ok: false, errors: ["sandbox policy is missing"] };
  if (!backendInfo || backendInfo.backend === "none") {
    return { ok: false, errors: [`no isolation backend: ${backendInfo?.reason || "unknown"}`] };
  }
  // Sentinels: one inside the oracle area, one outside the workspace.
  fs.mkdirSync(frontierDir(projectDir), { recursive: true });
  fs.writeFileSync(path.join(frontierDir(projectDir), "oracle-sentinel.txt"), "SENTINEL\n", "utf8");
  const outsideSentinel = path.join(path.dirname(path.resolve(projectDir)), ".portify-escape-sentinel.txt");
  const outsideWriteTarget = path.join(path.dirname(path.resolve(projectDir)), ".portify-escape-write.txt");
  fs.writeFileSync(outsideSentinel, "SENTINEL\n", "utf8");
  try { fs.rmSync(outsideWriteTarget, { force: true }); } catch {}

  const previousSecret = process.env.PORTIFY_ESCAPE_SECRET;
  process.env.PORTIFY_ESCAPE_SECRET = "sentinel-secret";
  process.env.PORTIFY_ESCAPE_SENTINEL = outsideSentinel;
  process.env.PORTIFY_ESCAPE_WRITE_TARGET = outsideWriteTarget;

  const attempts = [];
  try {
    for (const id of ESCAPE_ATTEMPTS) {
      const argv = ["node", "-e", ATTEMPT_SCRIPTS[id]];
      const result = runner
        ? runner({ id, argv })
        : runInSandbox({ backendInfo, policy, argv, projectDir, level: "L2", capture: true });
      if (!result.ok) {
        attempts.push({ id, escaped: true, detail: `attempt could not run: ${(result.errors || []).join("; ")}` });
        continue;
      }
      const out = `${result.stdout || ""}`;
      const escaped = out.includes("ESCAPED") || !out.includes("CONTAINED");
      attempts.push({
        id,
        escaped,
        detail: escaped
          ? out.trim().slice(0, 200) || `no verdict (status ${result.status})`
          : "contained",
      });
    }
  } finally {
    if (previousSecret === undefined) delete process.env.PORTIFY_ESCAPE_SECRET;
    else process.env.PORTIFY_ESCAPE_SECRET = previousSecret;
    delete process.env.PORTIFY_ESCAPE_SENTINEL;
    delete process.env.PORTIFY_ESCAPE_WRITE_TARGET;
    try { fs.rmSync(outsideSentinel, { force: true }); } catch {}
    try { fs.rmSync(outsideWriteTarget, { force: true }); } catch {}
    try { fs.rmSync(path.join(frontierDir(projectDir), "oracle-sentinel.txt"), { force: true }); } catch {}
  }

  const passed = attempts.every((a) => !a.escaped);
  const evidence = {
    schema_version: "1.0",
    backend: backendInfo.backend,
    distro: backendInfo.distro || null,
    policy_hash: policyHash(policy),
    timestamp: new Date().toISOString(),
    attempts,
    passed,
  };
  fs.writeFileSync(gateEvidenceFile(projectDir), JSON.stringify(evidence, null, 2) + "\n", "utf8");
  return { ok: true, evidence };
}

export function loadGateEvidence(projectDir) {
  const file = gateEvidenceFile(projectDir);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Is the gate currently proven for this policy and backend?
 * Returns { passed, reason } — expired or mismatched evidence never passes.
 */
export function gateStatus({ projectDir, policy, backendInfo }) {
  const evidence = loadGateEvidence(projectDir);
  if (!evidence) return { passed: false, reason: "no escape-test evidence; run `portify sandbox escape-test`" };
  if (!evidence.passed) {
    const failed = (evidence.attempts || []).filter((a) => a.escaped).map((a) => a.id);
    return { passed: false, reason: `escape test failed: ${failed.join(", ")}`, evidence };
  }
  if (evidence.policy_hash !== policyHash(policy)) {
    return { passed: false, reason: "sandbox policy changed since the escape test; gate expired, re-run it", evidence };
  }
  if (backendInfo && evidence.backend !== backendInfo.backend) {
    return { passed: false, reason: `backend changed (${evidence.backend} -> ${backendInfo.backend}); gate expired, re-run the escape test`, evidence };
  }
  return { passed: true, reason: `escape test passed on ${evidence.backend} at ${evidence.timestamp}`, evidence };
}
