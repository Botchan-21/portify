/**
 * Pinned external-tool registry, resolver, and preflight (v3.9.0).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSchema, validateAgainstJsonSchema } from "./schema.mjs";
import { buildSpawnSpec, scrubEnvironment } from "./tool-runner.mjs";
import { hasPilotEvidenceRefs, validateRegistryPilotEvidence } from "./pilot-evidence.mjs";
import { spawnSync } from "node:child_process";

export const FORBIDDEN_CAPABILITIES = new Set([
  "setup", "update", "uninstall", "runtime-capture", "target-execution", "network", "mutate-system",
]);
const FORBIDDEN_EFFECTS = new Set(["network", "mutates_system", "executes_target", "runtime_capture"]);
const PACKAGE_RUNNERS = new Set(["npx", "npm", "yarn", "pnpm", "bunx"]);
const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function loadToolRegistry(portifyRoot = DEFAULT_ROOT) {
  return JSON.parse(fs.readFileSync(path.join(portifyRoot, "patterns", "tool-registry.json"), "utf8"));
}

export function validateToolRegistry(registry) {
  const errors = [];
  if (!registry || typeof registry !== "object") return ["tool registry is not an object"];
  try {
    errors.push(...validateAgainstJsonSchema(registry, loadSchema(DEFAULT_ROOT, "tool-registry.schema.json")));
  } catch (err) {
    errors.push(`tool registry schema unavailable: ${err.message}`);
  }
  const seen = new Set();
  for (const tool of registry.tools || []) {
    const label = tool?.id || "<missing id>";
    if (seen.has(tool.id)) errors.push(`duplicate tool id ${tool.id}`);
    seen.add(tool.id);
    const pin = tool.pin || {};
    const pinValue = pin.version || pin.commit || "";
    if (!pinValue || /^(latest|main|master|head)$/i.test(pinValue) || /[\^~<>=|*]/.test(pinValue)) {
      errors.push(`${label}: pin must be an exact version or commit, got ${JSON.stringify(pinValue)}`);
    }
    if (tool.tier === "core" && tool.runnable) {
      if (!tool.license?.spdx || tool.license.status !== "verified") errors.push(`${label}: runnable Core tool needs a verified license`);
      if (pin.kind === "version" && tool.id === "rea" && !pin.integrity) errors.push(`${label}: REA pin needs package integrity`);
    }
    for (const exe of tool.discovery?.executables || []) {
      if (PACKAGE_RUNNERS.has(path.basename(exe).toLowerCase())) {
        errors.push(`${label}: package runner ${exe} is not an auditable executable; silent downloads are forbidden`);
      }
    }
    for (const effect of tool.effects || []) {
      if (FORBIDDEN_EFFECTS.has(effect)) errors.push(`${label}: forbidden effect ${effect} is outside the 3.9.0 policy`);
    }
    for (const capability of tool.capabilities || []) {
      if (FORBIDDEN_CAPABILITIES.has(capability)) errors.push(`${label}: forbidden capability ${capability}`);
    }
    for (const [capability, command] of Object.entries(tool.commands || {})) {
      if (!(tool.capabilities || []).includes(capability)) errors.push(`${label}: command ${capability} is not declared as a capability`);
      if (!Array.isArray(command.argv) || command.argv.some((a) => typeof a !== "string")) {
        errors.push(`${label}.${capability}: argv must be an array of strings, never a shell string`);
        continue;
      }
      for (const arg of command.argv) {
        if (/[;&|<>`$\n\r]/.test(arg.replace(/\{[a-z_]+\}/g, ""))) {
          errors.push(`${label}.${capability}: argv contains shell metacharacters: ${arg}`);
        }
      }
      for (const effect of command.effects || []) {
        if (FORBIDDEN_EFFECTS.has(effect)) errors.push(`${label}.${capability}: forbidden effect ${effect}`);
      }
    }
    if (tool.runnable && tool.maturity === "planned") errors.push(`${label}: planned adapter cannot be runnable`);
    if (["beta", "stable"].includes(tool.maturity) && !hasPilotEvidenceRefs(tool.pilot_evidence)) {
      errors.push(`${label}: maturity ${tool.maturity} requires pilot_evidence ledger references (metrics/pilot-<version>.json#<capability>)`);
    }
    if (tool.integration === "pilot-verified" && !hasPilotEvidenceRefs(tool.pilot_evidence)) {
      errors.push(`${label}: integration pilot-verified requires pilot_evidence ledger references (metrics/pilot-<version>.json#<capability>)`);
    }
    if (!tool.runnable && Object.keys(tool.commands || {}).length > 0) errors.push(`${label}: non-runnable descriptor must not declare executable commands`);
  }
  // Pilot claims resolve against the ledger on the runtime path too, not
  // only in selftest: a ref to a missing/UNMEASURED/below-threshold record
  // is a registry error wherever the registry is validated.
  errors.push(...validateRegistryPilotEvidence(registry.tools || [], { root: DEFAULT_ROOT, kind: "tool" }));
  return [...new Set(errors)];
}

export function getTool(registry, toolId) {
  return (registry.tools || []).find((t) => t.id === toolId) || null;
}

export function resolveToolCapability(registry, capability, { toolId = null, platform = process.platform } = {}) {
  if (FORBIDDEN_CAPABILITIES.has(capability)) {
    throw new Error(`capability ${capability} is forbidden in Portify 3.9.0; setup/update/uninstall/runtime capture/target execution are not adapter effects`);
  }
  const errors = validateToolRegistry(registry);
  if (errors.length) throw new Error(`tool registry is invalid: ${errors.join("; ")}`);
  const candidates = (registry.tools || []).filter((tool) =>
    (!toolId || tool.id === toolId) && tool.capabilities.includes(capability)
  );
  if (!candidates.length) throw new Error(`unknown capability ${capability}; no registered tool declares it`);
  const runnable = candidates.filter((tool) => tool.runnable && tool.platforms.includes(platform) && tool.commands[capability]);
  if (!runnable.length) {
    throw new Error(`capability ${capability} is registered but not runnable (${candidates.map((t) => `${t.id}:${t.maturity}`).join(", ")})`);
  }
  const tool = runnable[0];
  return { tool, capability, command: tool.commands[capability] };
}

function usableExecutable(candidate, platform) {
  let stat;
  try { stat = fs.statSync(candidate); } catch { return null; }
  if (!stat.isFile()) return null;
  if (platform !== "win32" && !(stat.mode & 0o111)) return null;
  // Resolve symlinks so the receipt hash binds the real binary identity,
  // not a link that can be repointed after preflight.
  try { return fs.realpathSync(candidate); } catch { return candidate; }
}

export function findExecutable(descriptor, { executable = null, env = process.env, platform = process.platform, preferredNames = null } = {}) {
  const candidates = [];
  if (executable) candidates.push(executable);
  const envVar = descriptor.discovery?.env_var;
  if (envVar && env[envVar]) candidates.push(env[envVar]);
  for (const candidate of candidates) {
    const resolved = path.resolve(String(candidate));
    if (PACKAGE_RUNNERS.has(path.basename(resolved).toLowerCase().replace(/\.(cmd|bat|exe)$/i, ""))) {
      throw new Error(`package runner ${candidate} is forbidden as an auditable executable`);
    }
    const usable = usableExecutable(resolved, platform);
    if (usable) return usable;
    throw new Error(`tool executable not found or not an executable regular file: ${candidate}`);
  }
  const pathValue = env.PATH || env.Path || "";
  const extensions = platform === "win32" ? ["", ".exe", ".cmd", ".bat"] : [""];
  const declared = descriptor.discovery?.executables || [];
  // Preferred names win across the whole PATH before falling back to other
  // declared names: a descriptor with two binaries (XenonRecomp +
  // XenonAnalyse) must not run the wrong one for a capability just because
  // its directory came first.
  const names = preferredNames?.length
    ? [...preferredNames, ...declared.filter((n) => !preferredNames.includes(n))]
    : declared;
  for (const name of names) {
    for (const dir of pathValue.split(path.delimiter).filter(Boolean)) {
      for (const ext of extensions) {
        const usable = usableExecutable(path.join(dir, name + ext), platform);
        if (usable) return usable;
      }
    }
  }
  return null;
}

export function nodeVersionSatisfies(range, version = process.version) {
  if (!range) return true;
  const parse = (v) => String(v).replace(/^v/, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const current = parse(version);
  const cmp = (a, b) => {
    for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) - (b[i] || 0);
    return 0;
  };
  return range.split("||").some((part) => {
    const p = part.trim();
    if (p.startsWith("^")) {
      const floor = parse(p.slice(1));
      return current[0] === floor[0] && cmp(current, floor) >= 0;
    }
    if (p.startsWith(">=")) return cmp(current, parse(p.slice(2))) >= 0;
    if (p.startsWith(">")) return cmp(current, parse(p.slice(1))) > 0;
    return cmp(current, parse(p)) === 0;
  });
}

export function preflightTool(descriptor, { executable = null, env = process.env, platform = process.platform, runVersionProbe = true, nodeVersion = process.version, preferredNames = null } = {}) {
  const checks = [];
  const reasons = [];
  if (!descriptor.runnable) {
    reasons.push(`${descriptor.id} is ${descriptor.maturity} and not runnable`);
    checks.push({ id: "tools.provenance", status: "fail", message: reasons[0] });
    return { ok: false, tool: descriptor, executable: null, checks, reasons };
  }
  if (!descriptor.platforms.includes(platform)) reasons.push(`${descriptor.id} does not support platform ${platform}`);
  if (descriptor.runtime?.node && !nodeVersionSatisfies(descriptor.runtime.node, nodeVersion)) {
    reasons.push(`unsupported_environment: ${descriptor.id} requires Node ${descriptor.runtime.node}; current ${nodeVersion}`);
  }
  let resolved = null;
  try {
    resolved = findExecutable(descriptor, { executable, env, platform, preferredNames });
  } catch (err) {
    reasons.push(err.message);
  }
  if (!resolved && !reasons.some((r) => /not found|forbidden/.test(r))) {
    reasons.push(`tool executable not found for ${descriptor.id}; install it explicitly outside Portify or pass --executable`);
  }
  let versionOutput = null;
  if (resolved && runVersionProbe && descriptor.version_probe?.argv?.length && reasons.length === 0) {
    const spec = buildSpawnSpec(resolved, descriptor.version_probe.argv, { platform });
    const result = spawnSync(spec.command, spec.args, {
      env: scrubEnvironment(env, descriptor.env_allowlist || []),
      shell: false,
      timeout: 30000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
      encoding: "utf8",
    });
    versionOutput = `${result.stdout || ""}${result.stderr || ""}`.slice(0, 4096);
    if (result.status !== 0) reasons.push(`${descriptor.id} version probe failed with status ${result.status}`);
    else if (descriptor.version_probe.expected_substring && !versionOutput.includes(descriptor.version_probe.expected_substring)) {
      reasons.push(`${descriptor.id} version probe did not report ${descriptor.version_probe.expected_substring}`);
    }
  }
  checks.push({
    id: "tools.health",
    status: reasons.length ? "fail" : "pass",
    message: reasons.length ? reasons.join("; ") : `${descriptor.id} ${descriptor.pin.version || descriptor.pin.commit} preflight passed`,
  });
  checks.push({
    id: "tools.provenance",
    status: descriptor.license.status === "verified" ? "pass" : "warn",
    message: `${descriptor.id} license ${descriptor.license.spdx} (${descriptor.license.status}); pin ${descriptor.pin.version || descriptor.pin.commit}`,
  });
  return { ok: reasons.length === 0, tool: descriptor, executable: resolved, version_output: versionOutput, checks, reasons };
}
