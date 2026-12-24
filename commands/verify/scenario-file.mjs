/** `portify verify` scenario-file (split from commands/verify.mjs in v3.11.1 Phase C; behavior unchanged). */
import fs from "node:fs";
import path from "node:path";
import { sleepMs, execAdbSync } from "../../lib/adb.mjs";
import { parseHealthLog } from "../../lib/matrix.mjs";
import { runScenario, validateScenario, scenarioSha256 } from "../../lib/scenario.mjs";
import { EXEC_MAX_BUFFER } from "../_shared.mjs";

export function executeScenarioFile({ args, projectDir, plan, checks, pkg, adbBin, deviceSerial, lane }) {
  const scenarioPath = path.resolve(String(args.scenario));
  let raw;
  try {
    raw = fs.readFileSync(scenarioPath, "utf8");
  } catch (err) {
    checks.push({ id: "verify.scenario", status: "fail", message: `Scenario file unreadable: ${err.message}` });
    return null;
  }
  const sha = scenarioSha256(raw);
  if (args["scenario-sha256"] && String(args["scenario-sha256"]).toLowerCase() !== sha) {
    checks.push({
      id: "verify.scenario",
      status: "fail",
      message: `Scenario hash-lock mismatch: file sha256=${sha} != --scenario-sha256 ${args["scenario-sha256"]} (holdout scenario was edited after lock)`,
    });
    return { id: null, passed: false, steps: [], gate_evidence: {}, sha256: sha };
  }
  let scenario;
  try {
    scenario = JSON.parse(raw);
  } catch (err) {
    checks.push({ id: "verify.scenario", status: "fail", message: `Scenario file is not valid JSON: ${err.message}` });
    return null;
  }
  const validationErrors = validateScenario(scenario);
  if (validationErrors.length) {
    checks.push({ id: "verify.scenario", status: "fail", message: `Invalid scenario: ${validationErrors.join("; ")}` });
    return { id: scenario.id || null, passed: false, steps: [], gate_evidence: {}, validation_errors: validationErrors, sha256: sha };
  }
  const execAdb = adbBin && deviceSerial
    ? (adbArgs) => execAdbSync(adbBin, ["-s", deviceSerial, ...adbArgs], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: EXEC_MAX_BUFFER }).toString()
    : null;
  const readLog = (tags) => {
    if (!execAdb) return "";
    try {
      return execAdb(["logcat", "-d", "-s", ...tags]);
    } catch {
      return "";
    }
  };
  const result = runScenario(scenario, {
    execAdb,
    pkg: pkg || plan?.packaging?.package_name,
    assetRoot: args["scenario-assets"] ? path.resolve(String(args["scenario-assets"])) : projectDir,
    sleepMs,
    healthSamples: () => parseHealthLog(args["health-log"] && fs.existsSync(path.resolve(String(args["health-log"])))
      ? fs.readFileSync(path.resolve(String(args["health-log"])), "utf8")
      : readLog(["PortifyHealth"])),
    traceLog: () => readLog(["PortifyTrace", "PortifyAsset", "PortifyHealth"]),
    screenshot: () => {
      if (args.shot && fs.existsSync(path.resolve(String(args.shot)))) return fs.readFileSync(path.resolve(String(args.shot)));
      if (!execAdb) return null;
      try {
        return execAdbSync(adbBin, ["-s", deviceSerial, "exec-out", "screencap", "-p"], { maxBuffer: 64 * 1024 * 1024 });
      } catch {
        return null;
      }
    },
  });
  result.sha256 = sha;
  result.lane = lane;
  const failed = result.steps.find((st) => st.status === "fail");
  checks.push({
    id: "verify.scenario",
    status: result.passed ? "pass" : "fail",
    message: result.passed
      ? `Scenario '${result.id}' passed ${result.steps.length}/${result.steps.length} steps (sha256 ${sha.slice(0, 12)}…); gate evidence: ${Object.entries(result.gate_evidence).filter(([, v]) => v).map(([k]) => k).join(", ") || "none"}`
      : `Scenario '${result.id}' failed at step ${failed ? `${failed.index} (${failed.type})` : "?"}: ${failed ? failed.detail : "incomplete"}`,
  });
  return result;
}
