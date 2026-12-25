/**
 * Auditable external-tool runner (v3.9.0).
 *
 * Descriptors declare argv arrays, never shell strings. The runner scrubs
 * the environment to an allowlist, caps time/output, redacts secrets,
 * hashes executable/input/stdout/stderr, and stores a canonical tool-run
 * record. Windows .bat/.cmd shims are routed through cmd.exe explicitly;
 * unsafe shim arguments are refused instead of quoted hopefully.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { hashArtifact, sha256Bytes, toolRunDigest, validateToolRun } from "./evidence.mjs";
import { canonicalDigest } from "./canonical-json.mjs";
import { loadVerifier, loadPrivateKey, signPayload } from "./verifier.mjs";

const SAFE_ENV = ["PATH", "Path", "SystemRoot", "WINDIR", "TEMP", "TMP", "HOME", "USERPROFILE", "LANG", "LC_ALL"];
const SECRET_KEY = /(secret|token|password|passwd|credential|auth|api[_-]?key|private[_-]?key)/i;

export function redactText(text, secretValues = []) {
  let out = String(text ?? "");
  for (const secret of secretValues.filter((v) => typeof v === "string" && v.length >= 4)) {
    out = out.split(secret).join("[REDACTED]");
  }
  out = out.replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [REDACTED]");
  out = out.replace(/\b(api[_-]?key|access[_-]?token|secret|password)\s*[:=]\s*[^\s,;]+/gi, "$1=[REDACTED]");
  return out;
}

function quoteCmdArg(arg) {
  const value = String(arg);
  if (/["\r\n%]/.test(value)) throw new Error(`unsafe Windows shim argument refused: ${value.slice(0, 80)}`);
  if (!/[\s&|<>^]/.test(value)) return value;
  return `"${value.replace(/\^/g, "^^")}"`;
}

export function buildSpawnSpec(executable, args, { platform = process.platform } = {}) {
  if (!Array.isArray(args) || args.some((a) => typeof a !== "string")) throw new Error("tool argv must be an array of strings");
  if (platform === "win32" && /\.(cmd|bat)$/i.test(executable)) {
    if (/["\r\n%]/.test(executable)) throw new Error("unsafe Windows shim executable path refused");
    const commandLine = [quoteCmdArg(executable), ...args.map(quoteCmdArg)].join(" ");
    return { command: "cmd.exe", args: ["/d", "/s", "/c", commandLine], shell: false, windowsShim: true };
  }
  return { command: executable, args: [...args], shell: false, windowsShim: false };
}

function envAllowed(key, allowlist) {
  if (SAFE_ENV.includes(key)) return true;
  return allowlist.some((pattern) => pattern.endsWith("*") ? key.startsWith(pattern.slice(0, -1)) : key === pattern);
}

export function scrubEnvironment(env, allowlist = []) {
  const out = {};
  for (const [key, value] of Object.entries(env || {})) {
    if (value !== undefined && envAllowed(key, allowlist)) out[key] = String(value);
  }
  return out;
}

function expandArgv(template, values) {
  return template.map((arg) => {
    let out = arg;
    for (const [key, value] of Object.entries(values)) {
      const placeholder = `{${key}}`;
      if (out === placeholder) out = String(value ?? "");
      else if (out.startsWith(`${placeholder}/`)) out = String(value ?? "") + out.slice(placeholder.length);
    }
    if (/^\{[a-z_]+\}(\/|$)/.test(out)) throw new Error(`unresolved argv placeholder in ${arg}`);
    return out;
  });
}

function outputSummary(buffer, secretValues) {
  const bytes = buffer?.length || 0;
  const preview = redactText((buffer || Buffer.alloc(0)).toString("utf8").slice(0, 4096), secretValues).slice(0, 4096);
  return { sha256: sha256Bytes(buffer || Buffer.alloc(0)), bytes, preview, truncated: bytes > Buffer.byteLength(preview, "utf8") };
}

export function runAuditableTool({
  descriptor,
  capability,
  executable,
  inputPath = null,
  outputPath = null,
  provider = null,
  projectDir = null,
  env = process.env,
  cwd = null,
  extraEnvAllowlist = [],
  requireSigned = false,
  expectJson = false,
  additionalInputs = [],
  inspectOutput = null,
  trustCeiling = "T2",
} = {}) {
  const started = Date.now();
  const command = descriptor?.commands?.[capability];
  if (!descriptor || !command) throw new Error(`tool ${descriptor?.id || "(unknown)"} does not declare capability ${capability}`);
  if (!executable || !fs.existsSync(executable)) throw new Error(`tool executable not found: ${executable || "(none)"}`);
  const argv = expandArgv(command.argv, {
    input: inputPath ? path.resolve(inputPath) : "",
    output: outputPath ? path.resolve(outputPath) : "",
    provider: provider || "",
  });
  const secretValues = Object.entries(env || {}).filter(([k]) => SECRET_KEY.test(k)).map(([, v]) => String(v));
  const allowlist = [...(descriptor.env_allowlist || []), ...extraEnvAllowlist];
  const childEnv = scrubEnvironment(env, allowlist);
  const inputBefore = inputPath ? hashArtifact(inputPath) : { kind: "none", name: "", sha256: null, size_bytes: 0 };
  const additionalInputsBefore = additionalInputs.map(({ role, path: artifactPath }) => {
    const artifact = hashArtifact(artifactPath);
    return { role: String(role), name: artifact.name, kind: artifact.kind, sha256: artifact.sha256, size_bytes: artifact.size_bytes };
  });
  let executableSha = null;
  try {
    executableSha = hashArtifact(executable).sha256;
  } catch {}
  if (projectDir) fs.mkdirSync(path.resolve(projectDir), { recursive: true });
  const spec = buildSpawnSpec(path.resolve(executable), argv);
  const maxOutput = command.max_output_bytes || 8 * 1024 * 1024;
  const result = spawnSync(spec.command, spec.args, {
    cwd: cwd ? path.resolve(cwd) : projectDir ? path.resolve(projectDir) : process.cwd(),
    env: childEnv,
    shell: false,
    timeout: command.timeout_ms || 120000,
    maxBuffer: maxOutput + 1,
    windowsHide: true,
  });
  const stdout = result.stdout || Buffer.alloc(0);
  const stderr = result.stderr || Buffer.alloc(0);
  let failure = null;
  if (result.error?.code === "ETIMEDOUT") failure = { kind: "timeout", message: `tool timed out after ${command.timeout_ms}ms` };
  else if (result.error?.code === "ENOBUFS" || stdout.length > maxOutput || stderr.length > maxOutput) {
    failure = { kind: "output_too_large", message: `tool output exceeded ${maxOutput} bytes` };
  } else if (result.error) failure = { kind: "spawn_failed", message: redactText(result.error.message, secretValues) };
  else if (result.status !== 0) failure = { kind: "nonzero_exit", message: `tool exited with status ${result.status}` };

  let parsedOutput = null;
  if (!failure && expectJson) {
    try {
      parsedOutput = JSON.parse(stdout.toString("utf8"));
    } catch (err) {
      failure = { kind: "invalid_json", message: `tool output is not valid JSON: ${err.message}` };
    }
  }
  let inputAfter = inputBefore;
  if (inputPath) {
    try {
      inputAfter = hashArtifact(inputPath);
    } catch (err) {
      failure = failure || { kind: "input_changed", message: err.message };
    }
  }
  const unchanged = !inputPath || (inputBefore.sha256 === inputAfter.sha256 && inputBefore.size_bytes === inputAfter.size_bytes);
  if (!unchanged && !failure) failure = { kind: "input_changed", message: "tool input changed during execution" };
  const additionalInputArtifacts = additionalInputsBefore.map((before, index) => {
    try {
      const after = hashArtifact(additionalInputs[index].path);
      const inputUnchanged = before.sha256 === after.sha256 && before.size_bytes === after.size_bytes;
      if (!inputUnchanged && !failure) {
        failure = { kind: "input_changed", message: `tool input changed during execution: ${before.role}` };
      }
      return { ...before, unchanged: inputUnchanged };
    } catch (err) {
      if (!failure) failure = { kind: "input_changed", message: `tool input could not be revalidated (${before.role}): ${err.message}` };
      return { ...before, unchanged: false };
    }
  });

  let outputInventory = null;
  let outputArtifacts = [];
  if (inspectOutput) {
    try {
      outputInventory = inspectOutput();
      outputArtifacts = (outputInventory.files || []).map(({ name, sha256, size_bytes }) => ({ name, sha256, size_bytes }));
      if (!outputInventory.valid && !failure) {
        failure = { kind: "output_contract", message: outputInventory.errors.join("; ") || "generated output did not meet its contract" };
      }
    } catch (err) {
      if (!failure) failure = { kind: "output_inventory_failed", message: err.message };
    }
  }
  if (!["T1", "T2"].includes(trustCeiling)) throw new Error(`unsupported tool-run trust ceiling: ${trustCeiling}`);

  const run = {
    schema_version: "1.0",
    run_id: "",
    tool_id: descriptor.id,
    tool_version: descriptor.pin.version || descriptor.pin.commit || "builtin",
    capability,
    argv: argv.map((a) => redactText(a, secretValues)),
    executable: { name: path.basename(executable), sha256: executableSha },
    input: { name: inputBefore.name, kind: inputBefore.kind, sha256: inputBefore.sha256, size_bytes: inputBefore.size_bytes, unchanged },
    additional_inputs: additionalInputArtifacts,
    output_artifacts: outputArtifacts,
    output_inventory: outputInventory ? {
      schema_version: outputInventory.schema_version || "1.0",
      profile_id: outputInventory.profile_id || "unknown-output",
      valid: outputInventory.valid === true,
      file_count: outputInventory.files?.length || 0,
      source_file_count: Number.isInteger(outputInventory.source_file_count) ? outputInventory.source_file_count : null,
      header_file_count: Number.isInteger(outputInventory.header_file_count) ? outputInventory.header_file_count : null,
      total_bytes: Number.isFinite(outputInventory.total_bytes) ? outputInventory.total_bytes : 0,
      inventory_sha256: canonicalDigest(JSON.parse(JSON.stringify(outputInventory))),
      semantic_validation: outputInventory.semantic_validation || null,
      errors: Array.isArray(outputInventory.errors) ? outputInventory.errors : [],
      limitations: Array.isArray(outputInventory.limitations) ? outputInventory.limitations : [],
    } : null,
    limitations: [
      ...(Array.isArray(outputInventory?.limitations) ? outputInventory.limitations : []),
      `tool_version records the pinned upstream commit (${descriptor.pin?.version || descriptor.pin?.commit || "builtin"}); the local executable hash does not attest it was built from that pin unless the user built it from the pin`,
    ],
    exit_code: typeof result.status === "number" ? result.status : null,
    signal: result.signal || null,
    stdout: outputSummary(stdout, secretValues),
    stderr: outputSummary(stderr, secretValues),
    started_at: new Date(started).toISOString(),
    duration_ms: Date.now() - started,
    trust_level: failure ? "T0" : trustCeiling,
    bundle_id: null,
    catalog_identity: null,
    failure,
    signature: { status: "unsigned" },
  };
  if (requireSigned && !failure) {
    const record = projectDir ? loadVerifier(projectDir) : null;
    const privatePem = record ? loadPrivateKey(record) : null;
    if (!record || !privatePem) {
      run.trust_level = "T1";
      failure = { kind: "signature_required", message: "signed T2 required but no verifier private key is available" };
      run.failure = failure;
    } else {
      const payload = { ...run };
      delete payload.run_id;
      delete payload.signature;
      run.signature = {
        status: "signed",
        algorithm: "ed25519",
        signer_fingerprint: record.fingerprint,
        signed_at: new Date().toISOString(),
        value: signPayload(privatePem, payload),
      };
    }
  }
  run.run_id = toolRunDigest(run);
  const schemaErrors = validateToolRun(run);
  if (schemaErrors.length) throw new Error(`internal tool-run schema violation: ${schemaErrors.join("; ")}`);
  if (projectDir) {
    const dir = path.join(projectDir, "evidence", "tool-runs");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${run.run_id}.json`), JSON.stringify(run, null, 2) + "\n", "utf8");
  }
  return { ok: !failure, trust_level: run.trust_level, run_id: run.run_id, run, input: run.input, executable: run.executable, argv: run.argv, exit_code: run.exit_code, parsed_output: parsedOutput, stdout: stdout.toString("utf8"), stderr: stderr.toString("utf8"), failure };
}

export function updateStoredToolRun(projectDir, run, patch) {
  const next = { ...structuredClone(run), ...patch };
  next.run_id = toolRunDigest(next);
  const errors = validateToolRun(next);
  if (errors.length) throw new Error(`internal tool-run schema violation: ${errors.join("; ")}`);
  if (projectDir) {
    const dir = path.join(projectDir, "evidence", "tool-runs");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${next.run_id}.json`), JSON.stringify(next, null, 2) + "\n", "utf8");
  }
  return next;
}
