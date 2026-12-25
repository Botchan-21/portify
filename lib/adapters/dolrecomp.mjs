/**
 * DolRecomp adapter for standalone GameCube/Wii DOL inputs.
 * REL batches, Wii U RPX, disc extraction, and LLVM-native module paths are separate workflows.
 */
import fs from "node:fs";
import path from "node:path";
import { hashArtifact } from "../evidence.mjs";
import { loadToolRegistry, preflightTool, resolveToolCapability } from "../tool-registry.mjs";
import { runAuditableTool } from "../tool-runner.mjs";

const DOL_HEADER_SIZE = 0x100;
const MAX_OUTPUT_FILES = 100000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024 * 1024;

export function inspectDolFile(inputPath) {
  if (!inputPath || !fs.existsSync(inputPath) || !fs.lstatSync(inputPath).isFile() || fs.lstatSync(inputPath).isSymbolicLink()) {
    return { present: false, valid: false, errors: ["GameCube/Wii input must be an existing non-symlink regular DOL file"], sha256: null };
  }
  const stat = fs.statSync(inputPath);
  if (stat.size < DOL_HEADER_SIZE || stat.size > 0xffffffff) {
    return {
      present: true,
      valid: false,
      errors: ["DOL file size must be at least 0x100 bytes and fit the upstream 32-bit file-size field"],
      sha256: hashArtifact(inputPath).sha256,
    };
  }
  const header = Buffer.alloc(DOL_HEADER_SIZE);
  const fd = fs.openSync(inputPath, "r");
  try {
    fs.readSync(fd, header, 0, DOL_HEADER_SIZE, 0);
  } finally {
    fs.closeSync(fd);
  }
  const readFields = (offset, count) => Array.from({ length: count }, (_, index) => header.readUInt32BE(offset + index * 4));
  const textOffsets = readFields(0x00, 7);
  const dataOffsets = readFields(0x1c, 11);
  const textAddresses = readFields(0x48, 7);
  const dataAddresses = readFields(0x64, 11);
  const textSizes = readFields(0x90, 7);
  const dataSizes = readFields(0xac, 11);
  const entryPoint = header.readUInt32BE(0xe0);
  const errors = [];
  let textSectionCount = 0;
  let entryInText = false;
  for (let i = 0; i < textSizes.length; i += 1) {
    const size = textSizes[i];
    if (!size) continue;
    textSectionCount += 1;
    const offset = textOffsets[i];
    const address = textAddresses[i];
    if (offset < DOL_HEADER_SIZE || offset > stat.size || size > stat.size - offset) {
      errors.push(`DOL text section ${i} is outside the file`);
    }
    if ((address & 3) !== 0 || (size & 3) !== 0 || address + size > 0x100000000) {
      errors.push(`DOL text section ${i} has invalid instruction alignment or address range`);
    }
    if (entryPoint >= address && entryPoint - address < size) entryInText = true;
  }
  for (let i = 0; i < dataSizes.length; i += 1) {
    const size = dataSizes[i];
    if (!size) continue;
    const offset = dataOffsets[i];
    const address = dataAddresses[i];
    if (offset < DOL_HEADER_SIZE || offset > stat.size || size > stat.size - offset) {
      errors.push(`DOL data section ${i} is outside the file`);
    }
    if (address + size > 0x100000000) errors.push(`DOL data section ${i} address range overflows 32-bit space`);
  }
  if (textSectionCount === 0) errors.push("DOL must contain at least one non-empty text section");
  if ((entryPoint & 3) !== 0 || !entryInText) errors.push("DOL entry point must be aligned and lie within a text section");
  return {
    present: true,
    valid: errors.length === 0,
    profile_id: "dolrecomp-dol-input",
    file_size: stat.size,
    entry_point: entryPoint,
    text_section_count: textSectionCount,
    data_section_count: dataSizes.filter((size) => size > 0).length,
    errors,
    sha256: hashArtifact(inputPath).sha256,
  };
}

function invalidOutput(error) {
  return {
    schema_version: "1.0",
    profile_id: "dolrecomp-output",
    valid: false,
    files: [],
    source_file_count: 0,
    header_file_count: 0,
    total_bytes: 0,
    errors: [error],
    limitations: ["Generated C source is not a host build, runtime, parity, or playable-port result"],
  };
}

export function inspectDolRecompOutput(outputRoot) {
  if (!outputRoot || !fs.existsSync(outputRoot) || !fs.lstatSync(outputRoot).isDirectory() || fs.lstatSync(outputRoot).isSymbolicLink()) {
    return invalidOutput("DolRecomp output root must be an existing non-symlink directory");
  }
  const files = [];
  const errors = [];
  let totalBytes = 0;
  let entryCount = 0;
  let stopped = false;
  const walk = (directory, prefix = "", depth = 0) => {
    if (depth > 64) {
      errors.push("DolRecomp output exceeds the maximum directory depth");
      stopped = true;
      return;
    }
    for (const entry of fs.readdirSync(directory).sort()) {
      if (stopped) return;
      entryCount += 1;
      if (entryCount > MAX_OUTPUT_FILES) {
        errors.push(`DolRecomp output exceeds the ${MAX_OUTPUT_FILES}-entry inventory limit`);
        stopped = true;
        return;
      }
      const absolute = path.join(directory, entry);
      const relative = prefix ? `${prefix}/${entry}` : entry;
      const stat = fs.lstatSync(absolute);
      if (stat.isSymbolicLink()) {
        errors.push(`DolRecomp output contains a symlink: ${relative}`);
      } else if (stat.isDirectory()) {
        walk(absolute, relative, depth + 1);
      } else if (stat.isFile()) {
        if (files.length >= MAX_OUTPUT_FILES) {
          errors.push(`DolRecomp output exceeds the ${MAX_OUTPUT_FILES}-file inventory limit`);
          stopped = true;
          return;
        }
        if (stat.size > MAX_OUTPUT_BYTES - totalBytes) {
          errors.push("DolRecomp output exceeds the 4 GiB inventory limit");
          stopped = true;
          return;
        }
        totalBytes += stat.size;
        files.push({ name: relative, sha256: hashArtifact(absolute).sha256, size_bytes: stat.size });
      } else {
        errors.push(`DolRecomp output contains a non-regular entry: ${relative}`);
      }
    }
  };
  walk(outputRoot);
  const sourceFileCount = files.filter((file) => /\.c$/i.test(file.name)).length;
  const headerFileCount = files.filter((file) => /\.h$/i.test(file.name)).length;
  if (!sourceFileCount) errors.push("DolRecomp output contains no generated C source");
  if (!headerFileCount) errors.push("DolRecomp output contains no generated C header");
  return {
    schema_version: "1.0",
    profile_id: "dolrecomp-output",
    valid: errors.length === 0,
    files,
    source_file_count: sourceFileCount,
    header_file_count: headerFileCount,
    total_bytes: totalBytes,
    errors,
    limitations: ["Generated C source is not a host build, runtime, parity, or playable-port result"],
  };
}

function outputDestination(outputPath) {
  if (!outputPath) return { valid: false, error: "DolRecomp requires --output <new-empty-output-root>" };
  const absolute = path.resolve(outputPath);
  try {
    fs.lstatSync(absolute);
    return { valid: false, path: absolute, error: "output root already exists; choose a new path to prevent overwriting prior work" };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const parent = path.dirname(absolute);
  const root = path.parse(parent).root;
  let current = root;
  for (const segment of path.relative(root, parent).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    if (!fs.existsSync(current)) {
      return { valid: false, path: absolute, error: "output root parent must be an existing non-symlink directory" };
    }
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      return { valid: false, path: absolute, error: "output root parent path must contain only non-symlink directories" };
    }
  }
  return { valid: true, path: absolute };
}

export function runDolRecomp({
  capability,
  inputPath,
  outputPath,
  titleId = null,
  executable = null,
  projectDir = null,
  env = process.env,
  requireSigned = false,
} = {}) {
  if (!["gamecube-static-recomp-codegen", "wii-static-recomp-codegen"].includes(capability)) {
    throw new Error("DolRecomp capability must select GameCube or Wii DOL code generation");
  }
  if (!inputPath) throw new Error("DolRecomp requires --input <standalone.dol>");
  if (capability === "wii-static-recomp-codegen" && !/^[A-Za-z0-9]{6}$/.test(titleId || "")) {
    throw new Error("Wii DolRecomp requires --title-id <six alphanumeric characters>");
  }
  const registry = loadToolRegistry();
  const resolved = resolveToolCapability(registry, capability, { toolId: "dolrecomp" });
  const preflight = preflightTool(resolved.tool, { executable, env });
  if (!preflight.ok) return { ok: false, trust_level: "T0", reasons: preflight.reasons, preflight };
  const absoluteInputPath = path.resolve(inputPath);
  const dol = inspectDolFile(absoluteInputPath);
  if (!dol.valid) return { ok: false, trust_level: "T0", reasons: dol.errors, preflight, dol };
  const destination = outputDestination(outputPath);
  if (!destination.valid) return { ok: false, trust_level: "T0", reasons: [destination.error], preflight, dol };
  const run = runAuditableTool({
    descriptor: resolved.tool,
    capability,
    executable: preflight.executable,
    inputPath: absoluteInputPath,
    outputPath: destination.path,
    provider: capability === "wii-static-recomp-codegen" ? titleId.toUpperCase() : "",
    inspectOutput: () => inspectDolRecompOutput(destination.path),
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
    dol,
    output_inventory: run.run.output_inventory,
    output_artifacts: run.run.output_artifacts,
    preflight,
    reasons: run.failure ? [run.failure.message] : [],
    limitations: [
      "This adapter covers standalone GameCube/Wii DOL code generation only; REL folders, Wii U RPX, disc extraction, LLVM-native module profiles, and runtime integration are not wired.",
      "The local executable hash is recorded, but its correspondence to the pinned upstream source commit is not attested.",
      "Generated C does not prove host compilation, runtime completeness, boot, parity, performance, or playability.",
    ],
  };
}
