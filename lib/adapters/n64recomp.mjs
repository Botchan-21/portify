/**
 * N64Recomp adapter and preflight (v3.9.0 phase 5).
 *
 * ELF and symbols+ROM are separate upstream input modes. Code generation is
 * not a runtime, host build, parity, or playable claim.
 */
import fs from "node:fs";
import path from "node:path";
import { hashArtifact } from "../evidence.mjs";
import { loadToolRegistry, preflightTool, resolveToolCapability } from "../tool-registry.mjs";
import { runAuditableTool } from "../tool-runner.mjs";
import { parseTomlString, stripTomlComment } from "./toml-values.mjs";
import { inspectRecompOutput } from "./recomp-output.mjs";

function parseUnsignedInteger(rawValue) {
  if (!/^(?:0x[0-9a-f]+|\d+)$/i.test(rawValue)) return null;
  const value = Number(rawValue);
  return Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff ? value : null;
}

export function inspectN64Rom(romPath) {
  if (!romPath || !fs.existsSync(romPath)) return { detected: false, byte_order: null, sha256: null, size_bytes: 0 };
  const fd = fs.openSync(romPath, "r");
  const head = Buffer.alloc(4);
  try {
    fs.readSync(fd, head, 0, 4, 0);
  } finally {
    fs.closeSync(fd);
  }
  const orders = [
    [[0x80, 0x37, 0x12, 0x40], "z64-big-endian"],
    [[0x37, 0x80, 0x40, 0x12], "v64-byte-swapped"],
    [[0x40, 0x12, 0x37, 0x80], "n64-little-endian"],
  ];
  const match = orders.find(([magic]) => magic.every((b, i) => head[i] === b));
  const artifact = hashArtifact(romPath);
  return { detected: Boolean(match), byte_order: match?.[1] || null, sha256: artifact.sha256, size_bytes: artifact.size_bytes };
}

export function inspectN64Elf(elfPath) {
  if (!elfPath || !fs.existsSync(elfPath)) return { present: false, valid: false, machine: null };
  const buf = fs.readFileSync(elfPath).subarray(0, 64);
  const valid = buf.length >= 20 &&
    buf[0] === 0x7f &&
    buf.toString("ascii", 1, 4) === "ELF" &&
    [1, 2].includes(buf[4]) &&
    [1, 2].includes(buf[5]);
  const little = buf[5] === 1;
  const machine = valid ? (little ? buf.readUInt16LE(18) : buf.readUInt16BE(18)) : null;
  return {
    present: true,
    valid,
    elf_class: valid ? (buf[4] === 1 ? 32 : 64) : null,
    byte_order: valid ? (little ? "little-endian" : "big-endian") : null,
    machine,
    is_mips: machine === 8,
    sha256: hashArtifact(elfPath).sha256,
  };
}

export function inspectN64Symbols(symbolPath) {
  if (!symbolPath || !fs.existsSync(symbolPath) || !fs.lstatSync(symbolPath).isFile()) {
    return { present: false, valid: false, sections: 0, functions: 0, errors: ["symbol file is missing or not a regular file"], sha256: null };
  }
  const lines = fs.readFileSync(symbolPath, "utf8").split(/\r?\n/).map((line) => stripTomlComment(line).trim());
  const sectionPattern = /^\[\[section\]\]$/;
  const functionPattern = /^\[\[section\.functions\]\]$/;
  const sectionStarts = [];
  const functionStarts = [];
  for (let i = 0; i < lines.length; i++) {
    if (sectionPattern.test(lines[i])) sectionStarts.push(i);
    if (functionPattern.test(lines[i])) functionStarts.push(i);
  }
  const errors = [];
  let functionCount = 0;
  const readField = (start, end, key, kind) => {
    const matches = [];
    for (let i = start; i < end; i++) {
      const assignment = lines[i].match(new RegExp(`^${key}\\s*=\\s*(.+)$`));
      if (assignment) matches.push(assignment[1].trim());
    }
    if (matches.length !== 1) {
      errors.push(`expected one ${key} field in symbol table`);
      return null;
    }
    if (kind === "string") {
      const value = parseTomlString(matches[0]);
      if (!value?.trim()) errors.push(`${key} must be a non-empty TOML string`);
      return value;
    }
    const value = parseUnsignedInteger(matches[0]);
    if (value === null) errors.push(`${key} must be an unsigned 32-bit integer`);
    return value;
  };
  if (!sectionStarts.length) errors.push("symbol file contains no [[section]] tables");
  if (!functionStarts.length) errors.push("symbol file contains no [[section.functions]] tables");

  for (let sectionIndex = 0; sectionIndex < sectionStarts.length; sectionIndex++) {
    const sectionStart = sectionStarts[sectionIndex];
    const nextSection = sectionStarts[sectionIndex + 1] ?? lines.length;
    const firstChild = lines.findIndex((line, index) => index > sectionStart && index < nextSection && /^\[\[section\./.test(line));
    const sectionEnd = firstChild >= 0 ? firstChild : nextSection;
    readField(sectionStart + 1, sectionEnd, "name", "string");
    readField(sectionStart + 1, sectionEnd, "rom", "integer");
    readField(sectionStart + 1, sectionEnd, "vram", "integer");
    readField(sectionStart + 1, sectionEnd, "size", "integer");

    const sectionFunctions = functionStarts.filter((index) => index > sectionStart && index < nextSection);
    if (!sectionFunctions.length) {
      errors.push(`section ${sectionIndex} has no function tables`);
      continue;
    }
    for (let i = 0; i < sectionFunctions.length; i++) {
      const functionStart = sectionFunctions[i];
      const nextFunction = sectionFunctions[i + 1] ?? nextSection;
      const nextChild = lines.findIndex((line, index) =>
        index > functionStart && index < nextFunction && /^\[\[section\./.test(line) && !functionPattern.test(line)
      );
      const functionEnd = nextChild >= 0 ? nextChild : nextFunction;
      readField(functionStart + 1, functionEnd, "name", "string");
      const vram = readField(functionStart + 1, functionEnd, "vram", "integer");
      const size = readField(functionStart + 1, functionEnd, "size", "integer");
      if (vram !== null && (vram & 3) !== 0) errors.push("function vram must be word-aligned");
      if (size !== null && (size === 0 || (size & 3) !== 0)) errors.push("function size must be positive and divisible by 4");
      functionCount += 1;
    }
  }
  return {
    present: true,
    valid: errors.length === 0,
    sections: sectionStarts.length,
    functions: functionCount,
    errors,
    sha256: hashArtifact(symbolPath).sha256,
  };
}

export function inspectN64RecompOutput(outputDir) {
  return inspectRecompOutput(outputDir, {
    profileId: "n64recomp-output",
    sourceExtensions: [".c"],
    sourceLabel: "C",
  });
}

export function inspectN64Toml(tomlPath) {
  if (!tomlPath || !fs.existsSync(tomlPath) || !fs.lstatSync(tomlPath).isFile()) {
    return { present: false, valid: false, mode: null, keys: [], missing_input_fields: ["input section", "output_func_path", "elf_path or symbols_file_path", "rom_file_path when using symbols"], references: {}, missing_references: [], errors: ["N64Recomp config is missing or not a regular file"] };
  }
  const text = fs.readFileSync(tomlPath, "utf8");
  const input = {};
  const keys = [];
  let section = "";
  let inputSections = 0;
  const invalidFields = [];
  const seenInputKeys = new Set();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;
    const sectionMatch = line.match(/^\[([A-Za-z0-9_.-]+)\]$/);
    if (sectionMatch) {
      section = sectionMatch[1];
      if (section === "input") inputSections += 1;
      continue;
    }
    if (section !== "input") continue;
    const assignment = line.match(/^([A-Za-z0-9_-]+)\s*=\s*(.+)$/);
    if (!assignment) continue;
    const [, key, rawValue] = assignment;
    keys.push(key);
    if (seenInputKeys.has(key)) invalidFields.push(`duplicate ${key}`);
    seenInputKeys.add(key);
    if (key === "entrypoint") {
      if (/^(?:0x[0-9a-f]+|\d+)$/i.test(rawValue)) {
        const value = Number(rawValue);
        if (Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff) input[key] = value;
        else invalidFields.push("entrypoint");
      } else {
        invalidFields.push("entrypoint");
      }
      continue;
    }
    if (["output_func_path", "rom_file_path", "symbols_file_path", "elf_path", "relocatable_sections_path"].includes(key)) {
      const value = parseTomlString(rawValue);
      if (value === null || !value.trim()) invalidFields.push(key);
      else input[key] = value;
    }
  }

  const hasElf = typeof input.elf_path === "string";
  const hasSymbols = typeof input.symbols_file_path === "string";
  const mode = hasElf === hasSymbols ? null : hasElf ? "elf" : "symbols";
  const missingInputFields = [...invalidFields];
  if (inputSections !== 1) missingInputFields.push(inputSections ? "exactly one [input] section" : "[input] section");
  if (typeof input.output_func_path !== "string") missingInputFields.push("output_func_path");
  if (!mode) missingInputFields.push("exactly one of elf_path or symbols_file_path");
  if (mode === "symbols" && typeof input.rom_file_path !== "string") missingInputFields.push("rom_file_path (required with symbols_file_path)");

  const configDir = path.dirname(path.resolve(tomlPath));
  const references = {};
  for (const key of ["rom_file_path", "symbols_file_path", "elf_path", "relocatable_sections_path", "output_func_path"]) {
    if (typeof input[key] !== "string" || !input[key].trim()) continue;
    const resolved = path.resolve(configDir, input[key]);
    const exists = fs.existsSync(resolved);
    const stat = exists ? fs.lstatSync(resolved) : null;
    references[key] = {
      path: resolved,
      exists,
      is_file: Boolean(stat?.isFile() && !stat.isSymbolicLink()),
      is_directory: Boolean(stat?.isDirectory() && !stat.isSymbolicLink()),
      ...((key !== "output_func_path" && stat?.isFile() && !stat.isSymbolicLink())
        ? { sha256: hashArtifact(resolved).sha256, size_bytes: stat.size }
        : {}),
      ...(key === "output_func_path" && stat?.isDirectory() && !stat.isSymbolicLink()
        ? { empty: fs.readdirSync(resolved).length === 0 }
        : {}),
    };
  }
  const missingReferences = Object.entries(references)
    .filter(([key, ref]) => key !== "output_func_path" && !ref.is_file)
    .map(([key]) => `${key} (must be an existing regular file)`);
  if (typeof input.output_func_path === "string") {
    const output = references.output_func_path;
    if (!output?.exists || !output.is_directory) missingReferences.push("output_func_path (must be an existing non-symlink directory)");
    else if (!output.empty) missingReferences.push("output_func_path (must be empty to prevent overwriting prior work)");
  }
  const valid = missingInputFields.length === 0 && missingReferences.length === 0;
  return {
    present: true,
    valid,
    validation_scope: "required N64Recomp input keys, mode exclusivity, and referenced paths only; this is not a full TOML parse",
    mode,
    keys,
    input,
    missing_input_fields: missingInputFields,
    missing_references: missingReferences,
    references,
    sha256: hashArtifact(tomlPath).sha256,
  };
}

export function inspectN64Target({ romPath = null, elfPath = null, tomlPath = null, runtime = null } = {}) {
  const toml = inspectN64Toml(tomlPath);
  const selectedRom = romPath || toml.references.rom_file_path?.path || null;
  const selectedElf = elfPath || toml.references.elf_path?.path || null;
  const rom = inspectN64Rom(selectedRom);
  const elf = inspectN64Elf(selectedElf);
  const symbols = toml.mode === "symbols"
    ? inspectN64Symbols(toml.references.symbols_file_path?.path)
    : { present: false, valid: false, sections: 0, functions: 0, errors: [], sha256: null };
  const unknowns = [];
  if (toml.mode === "symbols") {
    if (!rom.detected) unknowns.push("N64 ROM magic/byte order was not proven");
    if (rom.byte_order && rom.byte_order !== "z64-big-endian") unknowns.push(`ROM byte order ${rom.byte_order} must be normalized before N64Recomp`);
    if (!symbols.valid) unknowns.push(`N64 symbol metadata is incomplete or unsupported: ${symbols.errors.join("; ")}`);
  } else if (toml.mode === "elf") {
    if (!elf.present) unknowns.push("ELF input is required for the selected N64Recomp input mode");
    else if (!elf.valid || !elf.is_mips) unknowns.push("ELF input is present but is not a proven MIPS ELF");
  } else {
    unknowns.push("N64Recomp input mode must choose exactly one of ELF or symbols+ROM");
  }
  if (!toml.present) unknowns.push("N64Recomp TOML configuration was not supplied");
  else if (toml.missing_input_fields.length) unknowns.push(`N64Recomp [input] has invalid or missing fields: ${toml.missing_input_fields.join(", ")}`);
  else if (toml.missing_references.length) unknowns.push(`N64Recomp [input] references missing files: ${toml.missing_references.join(", ")}`);
  const configuredRom = toml.references.rom_file_path?.path;
  if (romPath && configuredRom && path.resolve(romPath) !== configuredRom) {
    unknowns.push("N64Recomp rom_file_path does not identify the supplied ROM");
  }
  const configuredElf = toml.references.elf_path?.path;
  if (elfPath && configuredElf && path.resolve(elfPath) !== configuredElf) {
    unknowns.push("N64Recomp elf_path does not identify the supplied ELF metadata");
  }
  if (!runtime) unknowns.push("A separate N64 runtime was not declared");
  unknowns.push("Portify validates the required TOML input subset only; N64Recomp remains the authority for complete TOML parsing");
  unknowns.push("Generated C output, runtime integration, RSP overlay needs, and real-pilot boot/parity/performance remain unproven until separately verified");
  const configMatchesInputs = (!romPath || !configuredRom || path.resolve(romPath) === configuredRom) &&
    (!elfPath || !configuredElf || path.resolve(elfPath) === configuredElf);
  const inputValid = toml.mode === "symbols"
    ? rom.detected && rom.byte_order === "z64-big-endian" && symbols.valid
    : toml.mode === "elf" && elf.valid && elf.is_mips;
  const ready = inputValid && toml.valid && configMatchesInputs;
  return {
    profile_id: "n64-static-recomp",
    detected: rom.detected || (toml.mode === "elf" && elf.valid && elf.is_mips),
    maturity: "planned",
    ready_for_static_recomp: ready,
    rom,
    elf,
    symbols,
    toml,
    runtime: runtime || null,
    unknowns,
    recommendation: ready
      ? "Inputs satisfy the static-recompiler preflight only; generated-code compilation, runtime integration, and a real pilot remain separate gates."
      : "Conditional only: provide a valid mode-specific N64Recomp input, metadata, configuration, and empty output directory.",
  };
}

export function runN64Recomp({
  configPath,
  executable = null,
  projectDir = null,
  env = process.env,
  requireSigned = false,
} = {}) {
  if (!configPath) throw new Error("N64Recomp code generation requires --input <config.toml>");
  const registry = loadToolRegistry();
  const resolved = resolveToolCapability(registry, "n64-static-recomp-codegen", { toolId: "n64recomp" });
  const preflight = preflightTool(resolved.tool, { executable, env });
  if (!preflight.ok) {
    return { ok: false, trust_level: "T0", reasons: preflight.reasons, preflight };
  }

  const absoluteConfigPath = path.resolve(configPath);
  const toml = inspectN64Toml(absoluteConfigPath);
  if (!toml.present || !toml.valid) {
    const reasons = [
      ...toml.missing_input_fields.map((field) => `invalid or missing input: ${field}`),
      ...toml.missing_references.map((field) => `invalid reference: ${field}`),
    ];
    return { ok: false, trust_level: "T0", reasons, preflight, toml };
  }

  const reasons = [];
  const additionalInputs = [];
  if (toml.mode === "elf") {
    const elfPath = toml.references.elf_path.path;
    const elf = inspectN64Elf(elfPath);
    if (!elf.valid || !elf.is_mips) reasons.push("ELF input must be a valid MIPS ELF");
    else additionalInputs.push({ role: "elf", path: elfPath });
  } else if (toml.mode === "symbols") {
    const romPath = toml.references.rom_file_path.path;
    const symbolsPath = toml.references.symbols_file_path.path;
    const rom = inspectN64Rom(romPath);
    const symbols = inspectN64Symbols(symbolsPath);
    if (!rom.detected || rom.byte_order !== "z64-big-endian") reasons.push("symbols mode requires an N64 ROM in z64 big-endian byte order");
    if (!symbols.valid) reasons.push(`symbols metadata is invalid: ${symbols.errors.join("; ")}`);
    if (rom.detected && rom.byte_order === "z64-big-endian") additionalInputs.push({ role: "rom", path: romPath });
    if (symbols.valid) additionalInputs.push({ role: "symbols", path: symbolsPath });
  } else {
    reasons.push("N64Recomp config must select exactly one supported input mode");
  }
  const relocatablePath = toml.references.relocatable_sections_path?.path;
  if (relocatablePath) additionalInputs.push({ role: "relocatable-sections", path: relocatablePath });
  if (reasons.length) return { ok: false, trust_level: "T0", reasons, preflight, toml };

  const outputPath = toml.references.output_func_path.path;
  const run = runAuditableTool({
    descriptor: resolved.tool,
    capability: "n64-static-recomp-codegen",
    executable: preflight.executable,
    inputPath: absoluteConfigPath,
    additionalInputs,
    inspectOutput: () => inspectN64RecompOutput(outputPath),
    projectDir,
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
      "Generated C output does not prove host compilation, runtime integration, boot, parity, performance, or playability.",
      "The local executable hash is recorded, but its correspondence to the pinned upstream commit is not attested.",
    ],
  };
}

export function n64PreflightFromDirectory(dir) {
  if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return null;
  const files = fs.readdirSync(dir).sort().map((name) => path.join(dir, name));
  const rom = files.find((f) => /\.(z64|v64|n64)$/i.test(f));
  const config = files
    .filter((file) => /\.toml$/i.test(file))
    .sort()
    .find((file) => inspectN64Toml(file).keys.includes("output_func_path"));
  if (!rom && !config) return null;
  return inspectN64Target({ romPath: rom || null, tomlPath: config || null });
}
