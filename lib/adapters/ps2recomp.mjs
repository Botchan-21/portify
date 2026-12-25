/**
 * PS2Recomp adapter: PS2-specific ELF/config checks and C++ output inventory.
 * Generated code does not include verified GS/VU/IOP behavior or a playable runtime.
 */
import fs from "node:fs";
import path from "node:path";
import { hashArtifact } from "../evidence.mjs";
import { loadToolRegistry, preflightTool, resolveToolCapability } from "../tool-registry.mjs";
import { runAuditableTool } from "../tool-runner.mjs";
import { parseTomlString, stripTomlComment } from "./toml-values.mjs";
import { inspectGeneratedFile, inspectRecompOutput } from "./recomp-output.mjs";

function parseCsvRow(line) {
  const fields = [];
  let value = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') {
        value += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        value += char;
      }
    } else if (char === ",") {
      fields.push(value);
      value = "";
    } else if (char === '"' && value.length === 0) {
      quoted = true;
    } else {
      value += char;
    }
  }
  if (quoted) return null;
  fields.push(value);
  return fields;
}

function parseAddress(value, label, errors) {
  const text = String(value || "").trim();
  const radix = /^0x[0-9a-f]+$/i.test(text) ? 16 : /^\d+$/.test(text) ? 10 : 0;
  if (!radix) {
    errors.push(`${label} must be a decimal or 0x-prefixed integer`);
    return null;
  }
  const parsed = Number.parseInt(radix === 16 ? text.slice(2) : text, radix);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 0xffffffff) {
    errors.push(`${label} must fit in a 32-bit address`);
    return null;
  }
  return parsed;
}

export function inspectPs2GhidraMap(mapPath, elfPath) {
  const errors = [];
  if (!mapPath || !fs.existsSync(mapPath) || !fs.lstatSync(mapPath).isFile()) {
    return {
      schema_version: "1.0",
      profile_id: "ps2-ghidra-function-map",
      valid: false,
      functions: [],
      errors: ["Ghidra function map must be an existing regular CSV file"],
      source: null,
      input_elf: null,
      limitations: ["The map could not be bound to an ELF because the CSV is missing or not a regular file."],
    };
  }
  const elf = inspectPs2Elf(elfPath);
  if (!elf.valid) errors.push(...elf.errors);
  const content = fs.readFileSync(mapPath, "utf8");
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const header = parseCsvRow(lines.shift() || "");
  if (JSON.stringify(header) !== JSON.stringify(["Name", "Start", "End", "Size"])) {
    errors.push("Ghidra function map must use the CSV header Name,Start,End,Size");
  }
  const functions = [];
  const names = new Set();
  const ranges = new Set();
  for (const [index, rawLine] of lines.entries()) {
    if (!rawLine.trim()) continue;
    const row = parseCsvRow(rawLine);
    if (!row || row.length !== 4) {
      errors.push(`Ghidra function map row ${index + 2} must contain four valid CSV fields`);
      continue;
    }
    const [rawName, rawStart, rawEnd, rawSize] = row;
    const name = rawName.trim();
    if (!name) errors.push(`Ghidra function map row ${index + 2} has an empty function name`);
    if (names.has(name)) errors.push(`Ghidra function map contains duplicate function name '${name}'`);
    names.add(name);
    const start = parseAddress(rawStart, `row ${index + 2} Start`, errors);
    const end = parseAddress(rawEnd, `row ${index + 2} End`, errors);
    const size = parseAddress(rawSize, `row ${index + 2} Size`, errors);
    if (start !== null && end !== null && end <= start) errors.push(`Ghidra function map row ${index + 2} must have End > Start`);
    if (start !== null && end !== null && size !== null && end > start && size !== end - start) {
      errors.push(`Ghidra function map row ${index + 2} Size must equal End - Start`);
    }
    if (start !== null && end !== null && end > start) {
      const range = `${start}:${end}`;
      if (ranges.has(range)) errors.push(`Ghidra function map contains duplicate range ${range}`);
      ranges.add(range);
      functions.push({ name, start, end, size: size ?? end - start });
    }
  }
  const sorted = [...functions].sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i].start < sorted[i - 1].end) {
      errors.push(`Ghidra function ranges overlap: '${sorted[i - 1].name}' and '${sorted[i].name}'`);
    }
  }
  if (functions.length === 0) errors.push("Ghidra function map must contain at least one function");
  return {
    schema_version: "1.0",
    profile_id: "ps2-ghidra-function-map",
    valid: errors.length === 0,
    functions,
    errors,
    source: {
      path: path.resolve(mapPath),
      format: "PS2Recomp Ghidra CSV",
      sha256: hashArtifact(mapPath).sha256,
    },
    input_elf: elf.valid ? {
      path: path.resolve(elfPath),
      sha256: elf.sha256,
      binding: "observed-at-import",
    } : null,
    limitations: [
      "The CSV does not prove which ELF was loaded in Ghidra; the input ELF hash records the file supplied to Portify at import time.",
      "Function ranges are validated as 32-bit non-overlapping intervals; review aliases and unusual exporter output before code generation.",
    ],
  };
}

export function inspectPs2Elf(elfPath) {
  if (!elfPath || !fs.existsSync(elfPath) || !fs.lstatSync(elfPath).isFile()) {
    return { present: false, valid: false, is_mips: false, errors: ["PS2 ELF is missing or not a regular file"], sha256: null };
  }
  const header = Buffer.alloc(20);
  const fd = fs.openSync(elfPath, "r");
  try {
    fs.readSync(fd, header, 0, header.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  const valid = header.length >= 20 &&
    header[0] === 0x7f &&
    header.toString("ascii", 1, 4) === "ELF" &&
    header[4] === 1 &&
    header[5] === 1 &&
    header[6] === 1 &&
    header.readUInt16LE(18) === 8;
  const errors = valid ? [] : ["PS2 input must be an ELF32 little-endian MIPS executable"];
  return {
    present: true,
    valid,
    is_mips: valid,
    elf_class: header[4] === 1 ? 32 : header[4] === 2 ? 64 : null,
    byte_order: header[5] === 1 ? "little-endian" : header[5] === 2 ? "big-endian" : null,
    machine: header.length >= 20 ? header.readUInt16LE(18) : null,
    errors,
    sha256: hashArtifact(elfPath).sha256,
  };
}

export function inspectPs2RecompConfig(configPath, { workingDirectory = process.cwd() } = {}) {
  const errors = [];
  if (!configPath || !fs.existsSync(configPath) || !fs.lstatSync(configPath).isFile()) {
    return { present: false, valid: false, references: {}, errors: ["PS2Recomp config must be an existing regular file"], sha256: null };
  }
  const values = {};
  let section = "";
  let generalSections = 0;
  const keys = new Set();
  const lines = fs.readFileSync(configPath, "utf8").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;
    const sectionMatch = line.match(/^\[([A-Za-z0-9_.-]+)\]$/);
    if (sectionMatch) {
      section = sectionMatch[1];
      if (section === "general") generalSections += 1;
      continue;
    }
    if (section !== "general") continue;
    const assignment = line.match(/^([A-Za-z0-9_-]+)\s*=\s*(.+)$/);
    if (!assignment) continue;
    const [, key, rawValue] = assignment;
    if (!["input", "output", "ghidra_output"].includes(key)) continue;
    if (keys.has(key)) {
      errors.push(`duplicate [general].${key}`);
      continue;
    }
    keys.add(key);
    const value = parseTomlString(rawValue);
    if (!value?.trim()) {
      // ps2_analyzer always writes ghidra_output = "" for the absent
      // optional map; treat empty as absent for that key only (proven by
      // the 2026-12-25 PS2Grid pilot). Empty input/output stay errors.
      if (key === "ghidra_output" && value === "") continue;
      errors.push(`[general].${key} must be a non-empty TOML string`);
      continue;
    }
    values[key] = value;
  }
  if (generalSections !== 1) errors.push("PS2Recomp config must contain exactly one [general] table");
  for (const key of ["input", "output"]) {
    if (typeof values[key] !== "string") errors.push(`[general].${key} is required`);
  }

  const base = path.resolve(workingDirectory);
  const references = {};
  for (const key of ["input", "ghidra_output", "output"]) {
    if (typeof values[key] !== "string") continue;
    const resolved = path.resolve(base, values[key]);
    const exists = fs.existsSync(resolved);
    const stat = exists ? fs.lstatSync(resolved) : null;
    references[key] = {
      path: resolved,
      exists,
      is_file: Boolean(stat?.isFile() && !stat.isSymbolicLink()),
      is_directory: Boolean(stat?.isDirectory() && !stat.isSymbolicLink()),
    };
  }
  if (values.input && !references.input?.is_file) errors.push("[general].input must resolve to an existing regular ELF file from the runner working directory");
  if (values.ghidra_output && !references.ghidra_output?.is_file) {
    errors.push("[general].ghidra_output must resolve to an existing regular CSV file from the runner working directory");
  }
  if (values.output) {
    const output = references.output;
    if (!output?.is_directory) errors.push("[general].output must resolve to an existing non-symlink directory");
    else if (fs.readdirSync(output.path).length !== 0) errors.push("[general].output must be empty to prevent overwriting prior work");
  }
  const ghidraMap = references.ghidra_output?.is_file
    ? inspectPs2GhidraMap(references.ghidra_output.path, references.input?.path)
    : null;
  if (ghidraMap && !ghidraMap.valid) errors.push(...ghidraMap.errors);
  return {
    present: true,
    valid: errors.length === 0,
    validation_scope: "PS2Recomp [general] input/output/Ghidra-map path subset; upstream remains the authority for complete TOML parsing",
    values,
    references,
    ghidra_map: ghidraMap,
    errors,
    sha256: hashArtifact(configPath).sha256,
  };
}

export function inspectPs2RecompOutput(outputDir) {
  return inspectRecompOutput(outputDir, {
    profileId: "ps2recomp-output",
    sourceExtensions: [".cpp", ".cc", ".cxx"],
    sourceLabel: "C++",
  });
}

export function inspectPs2AnalyzerOutput(outputPath, { inputPath, workingDirectory = process.cwd() } = {}) {
  const inventory = inspectGeneratedFile(outputPath, {
    profileId: "ps2-analyzer-output",
    limitations: ["Heuristic/JAL scanning is a fallback and does not replace Ghidra-reviewed function boundaries"],
  });
  if (!inputPath || !inventory.valid) {
    return {
      ...inventory,
      valid: false,
      config_valid: false,
      config_errors: ["Analyzer config validation requires the input ELF path"],
      semantic_validation: {
        profile_id: "ps2-analyzer-config",
        valid: false,
        errors: ["Analyzer config validation requires the input ELF path"],
      },
    };
  }
  const config = inspectPs2RecompConfig(outputPath, { workingDirectory });
  const expectedInput = path.resolve(inputPath);
  const actualInput = config.references.input?.path;
  const configErrors = [...config.errors];
  if (actualInput && actualInput !== expectedInput) {
    configErrors.push("analyzer config [general].input must resolve to the same ELF supplied to the analyzer");
  }
  return {
    ...inventory,
    valid: inventory.valid && configErrors.length === 0,
    config_valid: configErrors.length === 0,
    config_errors: configErrors,
    config: {
      input_path: actualInput || null,
      input_sha256: config.references.input?.is_file ? hashArtifact(actualInput).sha256 : null,
      output_path: config.references.output?.path || null,
      validation_scope: config.validation_scope,
    },
    semantic_validation: {
      profile_id: "ps2-analyzer-config",
      valid: configErrors.length === 0,
      errors: configErrors,
    },
    errors: [...inventory.errors, ...configErrors],
  };
}

export function runPs2Analyzer({
  inputPath,
  outputPath,
  executable = null,
  projectDir = null,
  env = process.env,
  requireSigned = false,
} = {}) {
  if (!inputPath || !outputPath) throw new Error("PS2 analyzer requires --input <ps2.elf> and --output <config.toml>");
  const registry = loadToolRegistry();
  const resolved = resolveToolCapability(registry, "ps2-elf-analyzer-fallback", { toolId: "ps2x-analyzer" });
  const preflight = preflightTool(resolved.tool, { executable, env });
  if (!preflight.ok) return { ok: false, trust_level: "T0", reasons: preflight.reasons, preflight };

  const elfPath = path.resolve(inputPath);
  const elf = inspectPs2Elf(elfPath);
  if (!elf.valid) return { ok: false, trust_level: "T0", reasons: elf.errors, preflight, elf };
  const absoluteOutputPath = path.resolve(outputPath);
  const workingDirectory = projectDir ? path.resolve(projectDir) : process.cwd();
  try {
    fs.lstatSync(absoluteOutputPath);
    return { ok: false, trust_level: "T0", reasons: ["output config already exists; choose a new path to prevent overwriting"], preflight, elf };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const run = runAuditableTool({
    descriptor: resolved.tool,
    capability: "ps2-elf-analyzer-fallback",
    executable: preflight.executable,
    inputPath: elfPath,
    outputPath: absoluteOutputPath,
    inspectOutput: () => inspectPs2AnalyzerOutput(absoluteOutputPath, { inputPath: elfPath, workingDirectory }),
    projectDir,
    cwd: workingDirectory,
    env,
    requireSigned,
    trustCeiling: "T1",
  });
  return {
    ok: run.ok,
    trust_level: run.trust_level,
    run_id: run.run_id,
    run: run.run,
    output_inventory: run.run.output_inventory,
    output_artifacts: run.run.output_artifacts,
    preflight,
    reasons: run.failure ? [run.failure.message] : [],
    limitations: [
      "Analyzer output is a fallback config and may need review/editing before PS2Recomp codegen.",
      "A Ghidra-derived function map is preferred for stripped retail ELF; analyzer output does not establish runtime or playability.",
    ],
  };
}

export function runPs2Recomp({
  configPath,
  executable = null,
  projectDir = null,
  env = process.env,
  requireSigned = false,
} = {}) {
  if (!configPath) throw new Error("PS2Recomp code generation requires --input <config.toml>");
  const registry = loadToolRegistry();
  const resolved = resolveToolCapability(registry, "ps2-static-recomp-codegen", { toolId: "ps2recomp" });
  const preflight = preflightTool(resolved.tool, { executable, env });
  if (!preflight.ok) return { ok: false, trust_level: "T0", reasons: preflight.reasons, preflight };

  const workingDirectory = projectDir ? path.resolve(projectDir) : process.cwd();
  const absoluteConfigPath = path.resolve(configPath);
  const config = inspectPs2RecompConfig(absoluteConfigPath, { workingDirectory });
  if (!config.valid) return { ok: false, trust_level: "T0", reasons: config.errors, preflight, config };
  const elfPath = config.references.input.path;
  const elf = inspectPs2Elf(elfPath);
  if (!elf.valid) return { ok: false, trust_level: "T0", reasons: elf.errors, preflight, config, elf };
  const additionalInputs = [{ role: "ps2-elf", path: elfPath }];
  const ghidraPath = config.references.ghidra_output?.path;
  if (ghidraPath) additionalInputs.push({ role: "ghidra-function-map", path: ghidraPath });

  const run = runAuditableTool({
    descriptor: resolved.tool,
    capability: "ps2-static-recomp-codegen",
    executable: preflight.executable,
    inputPath: absoluteConfigPath,
    additionalInputs,
    inspectOutput: () => inspectPs2RecompOutput(config.references.output.path),
    projectDir,
    cwd: workingDirectory,
    env,
    requireSigned,
    trustCeiling: "T1",
  });
  return {
    ok: run.ok,
    trust_level: run.trust_level,
    run_id: run.run_id,
    run: run.run,
    ghidra_map: config.ghidra_map ? {
      schema_version: config.ghidra_map.schema_version,
      profile_id: config.ghidra_map.profile_id,
      valid: config.ghidra_map.valid,
      function_count: config.ghidra_map.functions.length,
      source_sha256: config.ghidra_map.source?.sha256 || null,
      input_elf_sha256: config.ghidra_map.input_elf?.sha256 || null,
      binding: config.ghidra_map.input_elf?.binding || null,
      errors: config.ghidra_map.errors,
      limitations: config.ghidra_map.limitations,
    } : null,
    output_inventory: run.run.output_inventory,
    output_artifacts: run.run.output_artifacts,
    preflight,
    reasons: run.failure ? [run.failure.message] : [],
    limitations: [
      "Generated C++ does not prove host compilation, IOP/IRX coverage, VU/GS behavior, runtime integration, boot, parity, performance, or playability.",
      "The local executable hash is recorded, but its correspondence to the pinned upstream commit is not attested.",
    ],
  };
}
