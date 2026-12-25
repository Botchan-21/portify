/**
 * XenonRecomp adapter (Xbox 360 XEX -> C++), contract verified from upstream
 * source at the pinned commit (hedge-dev/XenonRecomp ddd128b).
 *
 * Upstream traps this adapter closes:
 * - XenonAnalyse and XenonRecomp print usage and exit 0 on missing args, so
 *   exit code alone proves nothing; outputs are validated.
 * - XenonRecomp enters Xenia test mode when argv[1] is not a regular file;
 *   the config must be a regular .toml file.
 * - Config paths are string-concatenated relative to the config directory;
 *   absolute paths break, so relative paths are required.
 * - Missing rest/save register addresses print ERROR but do not abort
 *   (value_or(0)); all eight are preflight-required here.
 * - A non-empty patched_file_path silently replaces file_path+patch; the
 *   key is refused so a stale patched XEX cannot win unnoticed.
 * Generated C++ is not a runtime: upstream provides none, exceptions are
 * unsupported, and MMIO is unimplemented.
 */
import fs from "node:fs";
import path from "node:path";
import { hashArtifact } from "../evidence.mjs";
import { loadToolRegistry, preflightTool, resolveToolCapability } from "../tool-registry.mjs";
import { runAuditableTool } from "../tool-runner.mjs";
import { stripTomlComment, parseTomlString } from "./toml-values.mjs";

export const XENON_REQUIRED_ADDRESSES = [
  "restgprlr_14_address",
  "savegprlr_14_address",
  "restfpr_14_address",
  "savefpr_14_address",
  "restvmx_14_address",
  "savevmx_14_address",
  "restvmx_64_address",
  "savevmx_64_address",
];

export function inspectXexFile(inputPath) {
  if (!inputPath || !fs.existsSync(inputPath) || !fs.lstatSync(inputPath).isFile() || fs.lstatSync(inputPath).isSymbolicLink()) {
    return { present: false, valid: false, errors: ["XEX input must be an existing non-symlink regular file"], sha256: null };
  }
  const stat = fs.statSync(inputPath);
  const errors = [];
  if (stat.size < 24) errors.push("XEX file is smaller than the 24-byte XEX2 header");
  if (stat.size >= 4) {
    const magic = Buffer.alloc(4);
    const fd = fs.openSync(inputPath, "r");
    try { fs.readSync(fd, magic, 0, 4, 0); } finally { fs.closeSync(fd); }
    if (magic.toString("ascii") !== "XEX2") errors.push("XEX input does not carry the XEX2 magic");
  }
  return {
    present: true, valid: errors.length === 0, profile_id: "xenonrecomp-xex-input",
    file_size: stat.size, errors, sha256: hashArtifact(inputPath).sha256,
  };
}

/** Parse the [main] table keys the adapter contract depends on. */
export function inspectXenonConfig(configPath) {
  const errors = [];
  if (!configPath || !fs.existsSync(configPath) || !fs.lstatSync(configPath).isFile() || fs.lstatSync(configPath).isSymbolicLink()) {
    return { present: false, valid: false, errors: ["XenonRecomp config must be an existing non-symlink regular .toml file (a non-file argv[1] enters upstream Xenia test mode)"], values: {} };
  }
  if (!/\.toml$/i.test(configPath)) errors.push("XenonRecomp config must carry the .toml extension");
  const configDir = path.dirname(path.resolve(configPath));
  const values = {};
  let section = "";
  for (const rawLine of fs.readFileSync(configPath, "utf8").split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;
    const sectionMatch = line.match(/^\[\[?([A-Za-z0-9_.-]+)\]?\]/);
    if (sectionMatch) { section = sectionMatch[1]; continue; }
    if (section !== "main") continue;
    const kv = line.match(/^(?:"([A-Za-z0-9_]+)"|'([A-Za-z0-9_]+)'|([A-Za-z0-9_]+))\s*=\s*(.+)$/);
    if (kv) values[kv[1] || kv[2] || kv[3]] = kv[4].trim();
  }
  const stringValue = (key) => (values[key] === undefined ? null : parseTomlString(values[key]));
  const relativePath = (key, { required = false, mustExist = null } = {}) => {
    const raw = stringValue(key);
    if (raw === null || raw === "") {
      if (required) errors.push(`config [main] ${key} is required and must be a quoted relative path`);
      return null;
    }
    if (path.isAbsolute(raw) || /^[A-Za-z]:[\\/]/.test(raw)) {
      errors.push(`config [main] ${key} must be relative to the config directory (upstream concatenates paths; absolute paths break): ${raw}`);
      return null;
    }
    const resolved = path.resolve(configDir, raw);
    if (mustExist === "file" && !(fs.existsSync(resolved) && fs.lstatSync(resolved).isFile())) {
      errors.push(`config [main] ${key} does not resolve to an existing file: ${raw}`);
    }
    if (mustExist === "dir" && !(fs.existsSync(resolved) && fs.lstatSync(resolved).isDirectory())) {
      errors.push(`config [main] ${key} does not resolve to an existing directory (upstream requires it to pre-exist): ${raw}`);
    }
    return resolved;
  };
  const filePath = relativePath("file_path", { required: true, mustExist: "file" });
  const outDirectory = relativePath("out_directory_path", { required: true, mustExist: "dir" });
  const patchPath = relativePath("patch_file_path", { mustExist: "file" });
  const switchTablePath = relativePath("switch_table_file_path", { mustExist: "file" });
  if (values.patched_file_path !== undefined) {
    errors.push("config [main] patched_file_path is refused: a non-empty patched XEX silently replaces file_path+patch upstream; remove it or bake the patch into file_path so the receipt hashes the real input");
  }
  for (const key of XENON_REQUIRED_ADDRESSES) {
    const raw = values[key];
    if (raw === undefined || !/^(0x[0-9a-fA-F]+|\d+)$/.test(raw) || Number(raw) === 0) {
      errors.push(`config [main] ${key} must be a non-zero address (upstream prints ERROR but continues with 0)`);
    }
  }
  let xex = null;
  if (filePath) {
    xex = inspectXexFile(filePath);
    if (!xex.valid) errors.push(...xex.errors.map((e) => `file_path: ${e}`));
  }
  if (outDirectory && fs.existsSync(outDirectory) && fs.readdirSync(outDirectory).length > 0) {
    errors.push("config [main] out_directory_path must be empty before the run (upstream skips rewriting identical files, so stale output would be inventoried as fresh)");
  }
  return {
    present: true, valid: errors.length === 0, profile_id: "xenonrecomp-config",
    config_dir: configDir, file_path: filePath, out_directory_path: outDirectory,
    patch_file_path: patchPath, switch_table_file_path: switchTablePath,
    xex, errors, sha256: hashArtifact(configPath).sha256,
  };
}

export function inspectXenonOutput(outDirectory) {
  const errors = [];
  const files = [];
  const required = ["ppc_config.h", "ppc_context.h", "ppc_recomp_shared.h", "ppc_func_mapping.cpp"];
  if (!outDirectory || !fs.existsSync(outDirectory) || !fs.lstatSync(outDirectory).isDirectory()) {
    return { schema_version: "1.0", profile_id: "xenonrecomp-output", valid: false, files, recomp_unit_count: 0, total_bytes: 0, errors: ["XenonRecomp output directory does not exist (tool may have deleted it)"], limitations: [] };
  }
  for (const entry of fs.readdirSync(outDirectory).sort()) {
    const absolute = path.join(outDirectory, entry);
    const stat = fs.lstatSync(absolute);
    if (stat.isSymbolicLink()) { errors.push(`XenonRecomp output contains a symlink: ${entry}`); continue; }
    if (stat.isFile()) files.push({ name: entry, sha256: hashArtifact(absolute).sha256, size_bytes: stat.size });
  }
  for (const name of required) {
    if (!files.some((f) => f.name === name && f.size_bytes > 0)) {
      errors.push(`XenonRecomp output is missing non-empty ${name} (upstream exits 0 on usage errors, so missing output is the failure signal)`);
    }
  }
  const recompUnits = files.filter((f) => /^ppc_recomp\.\d+\.cpp$/.test(f.name) && f.size_bytes > 0);
  if (!recompUnits.length) errors.push("XenonRecomp output contains no ppc_recomp.<n>.cpp translation unit");
  return {
    schema_version: "1.0", profile_id: "xenonrecomp-output",
    valid: errors.length === 0, files,
    recomp_unit_count: recompUnits.length,
    total_bytes: files.reduce((sum, f) => sum + f.size_bytes, 0),
    errors,
    limitations: [
      "Generated C++ is not a runtime, boot, parity, or playable-port result; upstream provides no runtime, exceptions are unsupported, and MMIO is unimplemented",
      "Jump-table detection is tuned to specific patterns upstream; missing instruction variants can insert debug breaks into generated C++",
    ],
  };
}

export function inspectSwitchTable(tablePath) {
  const errors = [];
  if (!tablePath || !fs.existsSync(tablePath) || !fs.lstatSync(tablePath).isFile()) {
    return { schema_version: "1.0", profile_id: "xenon-analyse-switch-table", present: false, valid: false, errors: ["switch table output does not exist (XenonAnalyse exits 0 on usage errors, so missing output is the failure signal)"], tables: [], files: [], total_bytes: 0, limitations: [] };
  }
  const text = fs.readFileSync(tablePath, "utf8");
  if (!text.trim()) errors.push("switch table output is empty");
  // Strict line grammar: garbage text with zero [[switch]] blocks is not a
  // legitimate zero-table result. Zero tables pass only with the upstream
  // generated-by header and no unrecognized lines.
  const hasHeader = /^# Generated by XenonAnalyse\s*$/m.test(text);
  for (const [index, rawLine] of text.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (/^\[\[switch\]\]$/.test(line)) continue;
    if (/^(base|r|default)\s*=\s*(0x[0-9a-fA-F]+|\d+)$/.test(line)) continue;
    if (/^labels\s*=\s*\[$/.test(line) || /^labels\s*=\s*\[[0-9a-fA-Fx,\s]*\]$/.test(line)) continue;
    if (/^(0x[0-9a-fA-F]+|\d+),?$/.test(line) || line === "]") continue;
    errors.push(`switch table line ${index + 1} is not recognized XenonAnalyse output: ${line.slice(0, 80)}`);
  }
  if (!text.includes("[[switch]]") && !hasHeader) {
    errors.push("switch table output has no [[switch]] tables and no '# Generated by XenonAnalyse' header; refusing to treat arbitrary text as a zero-table result");
  }
  const tables = [];
  for (const block of text.split(/\[\[switch\]\]/).slice(1)) {
    const base = block.match(/^\s*base\s*=\s*(0x[0-9a-fA-F]+|\d+)/m);
    const labels = block.match(/labels\s*=\s*\[([\s\S]*?)\]/);
    const labelValues = labels ? [...labels[1].matchAll(/0x[0-9a-fA-F]+|\d+/g)].map((m) => m[0]) : [];
    if (!base) errors.push("switch table entry is missing a numeric base");
    if (!labelValues.length) errors.push("switch table entry has no labels");
    tables.push({ base: base ? base[1] : null, label_count: labelValues.length });
  }
  const artifact = hashArtifact(tablePath);
  return {
    schema_version: "1.0",
    present: true, valid: errors.length === 0, profile_id: "xenon-analyse-switch-table",
    table_count: tables.length, tables, errors,
    files: [{ name: path.basename(tablePath), sha256: artifact.sha256, size_bytes: artifact.size_bytes }],
    total_bytes: artifact.size_bytes,
    sha256: artifact.sha256,
    limitations: ["XenonAnalyse emits switch tables only, no function-boundary export; zero tables can be a legitimate result for code without jump tables"],
  };
}

function runXenonCapability({ capability, executable, projectDir, env, requireSigned, inputPath, outputPath, provider, additionalInputs, inspectOutput }) {
  const registry = loadToolRegistry();
  const resolved = resolveToolCapability(registry, capability, { toolId: "xenonrecomp" });
  const preferredNames = capability === "xbox360-jump-table-analyse" ? ["XenonAnalyse"] : ["XenonRecomp"];
  const preflight = preflightTool(resolved.tool, { executable, env, preferredNames });
  if (preflight.ok && !executable && !(env.PORTIFY_XENONRECOMP_EXECUTABLE)) {
    const base = path.basename(preflight.executable).replace(/\.exe$/i, "");
    if (base !== preferredNames[0]) {
      return { ok: false, trust_level: "T0", reasons: [`${capability} requires the ${preferredNames[0]} binary; discovery found ${base} instead — install ${preferredNames[0]} or pass --executable explicitly`], preflight };
    }
  }
  if (!preflight.ok) return { ok: false, trust_level: "T0", reasons: preflight.reasons, preflight };
  const run = runAuditableTool({
    descriptor: resolved.tool, capability,
    executable: preflight.executable,
    inputPath, outputPath, provider, additionalInputs, inspectOutput,
    projectDir, env, requireSigned, trustCeiling: "T1",
  });
  return {
    ok: run.ok, trust_level: run.trust_level, run_id: run.run_id, run: run.run,
    output_inventory: inspectOutput ? inspectOutput() : run.run.output_inventory,
    output_artifacts: run.run.output_artifacts,
    preflight,
    reasons: run.failure ? [run.failure.message] : [],
    limitations: [
      "Generated C++ is not a runtime: upstream provides none, exceptions are unsupported, MMIO is unimplemented, and vector registers are stored byte-reversed.",
      "The local executable hash is recorded, but its correspondence to the pinned upstream source commit is not attested unless the user built it from that pin.",
    ],
  };
}

export function runXenonAnalyse({ inputPath, outputPath, executable = null, projectDir = null, env = process.env, requireSigned = false } = {}) {
  if (!inputPath) throw new Error("XenonAnalyse requires --input <game.xex>");
  if (!outputPath) throw new Error("XenonAnalyse requires --output <switch-tables.toml>");
  const absoluteInput = path.resolve(inputPath);
  const xex = inspectXexFile(absoluteInput);
  if (!xex.valid) return { ok: false, trust_level: "T0", reasons: xex.errors, xex };
  const absoluteOutput = path.resolve(outputPath);
  if (fs.existsSync(absoluteOutput) || (() => { try { fs.lstatSync(absoluteOutput); return true; } catch { return false; } })()) {
    return { ok: false, trust_level: "T0", reasons: ["switch table output already exists; choose a new path so a usage-error exit 0 cannot pass on a stale file"], xex };
  }
  const result = runXenonCapability({
    capability: "xbox360-jump-table-analyse", executable, projectDir, env, requireSigned,
    inputPath: absoluteInput, outputPath: absoluteOutput, provider: "",
    inspectOutput: () => inspectSwitchTable(absoluteOutput),
  });
  return { ...result, xex };
}

export function runXenonRecomp({ configPath, contextHeaderPath, executable = null, projectDir = null, env = process.env, requireSigned = false } = {}) {
  if (!configPath) throw new Error("XenonRecomp requires --input <config.toml>");
  if (!contextHeaderPath) throw new Error("XenonRecomp requires --context <path/to/XenonUtils/ppc_context.h> (upstream argv[2], copied into the output)");
  const absoluteConfig = path.resolve(configPath);
  const config = inspectXenonConfig(absoluteConfig);
  if (!config.valid) return { ok: false, trust_level: "T0", reasons: config.errors, config };
  const absoluteContext = path.resolve(contextHeaderPath);
  if (!fs.existsSync(absoluteContext) || !fs.lstatSync(absoluteContext).isFile()) {
    return { ok: false, trust_level: "T0", reasons: ["--context ppc_context.h does not resolve to an existing file"], config };
  }
  const result = runXenonCapability({
    capability: "xbox360-static-recomp-codegen", executable, projectDir, env, requireSigned,
    inputPath: absoluteConfig, outputPath: config.out_directory_path, provider: absoluteContext,
    additionalInputs: [
      { role: "xex", path: config.file_path },
      { role: "ppc-context-header", path: absoluteContext },
      ...(config.patch_file_path ? [{ role: "xexp-patch", path: config.patch_file_path }] : []),
      ...(config.switch_table_file_path ? [{ role: "switch-table", path: config.switch_table_file_path }] : []),
    ],
    inspectOutput: () => inspectXenonOutput(config.out_directory_path),
  });
  return { ...result, config };
}
