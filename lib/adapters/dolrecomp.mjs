/**
 * DolRecomp adapter: standalone GameCube/Wii DOL, REL single/batch, Wii U RPX.
 * Disc extraction and LLVM-native module paths remain separate workflows.
 * Wii capabilities require the <TITLEID>_generated output layout: upstream
 * silently falls back to GameCube/titleless mode when its local titles
 * database is unavailable, and that fallback must not pass as Wii codegen
 * (observed in the 2026-12-25 synthetic pilot).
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
  const sourceFileCount = files.filter((file) => /\.c$/i.test(file.name) && file.size_bytes > 0).length;
  const headerFileCount = files.filter((file) => /\.h$/i.test(file.name) && file.size_bytes > 0).length;
  if (!sourceFileCount) errors.push("DolRecomp output contains no non-empty generated C source");
  if (!headerFileCount) errors.push("DolRecomp output contains no non-empty generated C header");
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


export function inspectRelFile(inputPath) {
  if (!inputPath || !fs.existsSync(inputPath) || !fs.lstatSync(inputPath).isFile() || fs.lstatSync(inputPath).isSymbolicLink()) {
    return { present: false, valid: false, errors: ["REL input must be an existing non-symlink regular .rel file"], sha256: null };
  }
  const stat = fs.statSync(inputPath);
  const errors = [];
  if (!/\.rel$/i.test(inputPath)) errors.push("REL input must carry the .rel extension (upstream selects REL mode by extension or directory)");
  if (stat.size < 0x40) errors.push("REL file is smaller than the 0x40-byte module header");
  let moduleId = null;
  if (stat.size >= 0x40) {
    const header = Buffer.alloc(0x40);
    const fd = fs.openSync(inputPath, "r");
    try { fs.readSync(fd, header, 0, 0x40, 0); } finally { fs.closeSync(fd); }
    moduleId = header.readUInt32BE(0x00);
    const numSections = header.readUInt32BE(0x0c);
    const sectionInfoOffset = header.readUInt32BE(0x10);
    if (numSections === 0 || numSections > 4096) errors.push(`REL section count ${numSections} is implausible`);
    if (sectionInfoOffset < 0x40 || sectionInfoOffset > stat.size) errors.push("REL section-info offset lies outside the file");
  }
  return {
    present: true, valid: errors.length === 0, profile_id: "dolrecomp-rel-input",
    file_size: stat.size, module_id: moduleId, errors,
    sha256: hashArtifact(inputPath).sha256,
  };
}

export function inspectRelInput(inputPath) {
  if (!inputPath || !fs.existsSync(inputPath) || fs.lstatSync(inputPath).isSymbolicLink()) {
    return { present: false, valid: false, errors: ["REL input must be an existing .rel file or a directory of .rel modules"], modules: [] };
  }
  if (fs.lstatSync(inputPath).isFile()) {
    const single = inspectRelFile(inputPath);
    return { ...single, batch: false, modules: single.valid ? [{ name: path.basename(inputPath), module_id: single.module_id, sha256: single.sha256 }] : [] };
  }
  if (!fs.lstatSync(inputPath).isDirectory()) {
    return { present: true, valid: false, errors: ["REL input is neither a file nor a directory"], modules: [] };
  }
  const found = [];
  const errors = [];
  const walk = (dir, prefix = "") => {
    for (const entry of fs.readdirSync(dir).sort()) {
      const absolute = path.join(dir, entry);
      const relative = prefix ? `${prefix}/${entry}` : entry;
      const stat = fs.lstatSync(absolute);
      if (stat.isSymbolicLink()) errors.push(`REL batch contains a symlink: ${relative}`);
      else if (stat.isDirectory()) walk(absolute, relative);
      else if (/\.rel$/i.test(entry)) found.push({ absolute, relative });
    }
  };
  walk(inputPath);
  if (!found.length) errors.push("REL batch directory contains no .rel modules (upstream errors on zero)");
  const modules = [];
  const seenIds = new Map();
  for (const { absolute, relative } of found) {
    const inspected = inspectRelFile(absolute);
    if (!inspected.valid) errors.push(...inspected.errors.map((e) => `${relative}: ${e}`));
    if (inspected.module_id !== null) {
      if (seenIds.has(inspected.module_id)) {
        errors.push(`duplicate REL module id ${inspected.module_id}: ${seenIds.get(inspected.module_id)} and ${relative} (upstream errors)`);
      } else seenIds.set(inspected.module_id, relative);
    }
    modules.push({ name: relative, module_id: inspected.module_id, sha256: inspected.sha256 });
  }
  return {
    present: true, valid: errors.length === 0, profile_id: "dolrecomp-rel-batch-input",
    batch: true, module_count: modules.length, modules, errors,
    sha256: errors.some((e) => /symlink/.test(e)) ? null : hashArtifact(inputPath).sha256,
  };
}

export function inspectRpxFile(inputPath) {
  if (!inputPath || !fs.existsSync(inputPath) || !fs.lstatSync(inputPath).isFile() || fs.lstatSync(inputPath).isSymbolicLink()) {
    return { present: false, valid: false, errors: ["RPX input must be an existing non-symlink regular .rpx file"], sha256: null };
  }
  const stat = fs.statSync(inputPath);
  const errors = [];
  if (!/\.rpx$/i.test(inputPath)) errors.push("RPX input must carry the .rpx extension (upstream requires espresso CPU with .rpx, and rejects espresso without it)");
  if (stat.size < 52) errors.push("RPX file is smaller than an ELF32 header");
  if (stat.size >= 52) {
    const header = Buffer.alloc(52);
    const fd = fs.openSync(inputPath, "r");
    try { fs.readSync(fd, header, 0, 52, 0); } finally { fs.closeSync(fd); }
    if (!(header[0] === 0x7f && header[1] === 0x45 && header[2] === 0x4c && header[3] === 0x46)) errors.push("RPX input is not an ELF file");
    if (header[4] !== 1) errors.push("RPX ELF must be 32-bit (EI_CLASS=1)");
    if (header[5] !== 2) errors.push("RPX ELF must be big-endian (EI_DATA=2)");
    if (header.readUInt16BE(18) !== 20) errors.push(`RPX ELF e_machine ${header.readUInt16BE(18)} is not PowerPC (20)`);
    if (header.readUInt16BE(16) !== 0xfe01) errors.push(`RPX ELF e_type 0x${header.readUInt16BE(16).toString(16)} is not ET_RPL (0xfe01); upstream rejects plain ET_EXEC/ET_DYN`);
  }
  return {
    present: true, valid: errors.length === 0, profile_id: "dolrecomp-rpx-input",
    file_size: stat.size, errors, sha256: hashArtifact(inputPath).sha256,
  };
}

function inspectDolOutputForCapability(outputRoot, capability, titleId, relInput) {
  const inventory = inspectDolRecompOutput(outputRoot);
  const errors = [...inventory.errors];
  const names = inventory.files.map((f) => f.name);
  if (capability.startsWith("wii-")) {
    const prefix = `${String(titleId).toUpperCase()}_generated/`;
    const wiiSources = inventory.files.filter((f) => f.name.startsWith(prefix) && /\.c$/i.test(f.name) && f.size_bytes > 0);
    if (!wiiSources.length) {
      errors.push(
        `Wii output layout ${prefix} not found; upstream likely fell back to GameCube/titleless mode ` +
        "(local titles database unavailable), so this run does not prove Wii codegen"
      );
    }
  }
  if (capability.endsWith("-rel-codegen") && relInput?.batch) {
    const generated = names.filter((n) => /(^|\/)rels\/[^/]+\/generated\.c$/.test(n));
    if (generated.length < relInput.module_count) {
      errors.push(`REL batch produced ${generated.length} module generated.c file(s) for ${relInput.module_count} module(s)`);
    }
  }
  return { ...inventory, valid: errors.length === 0, errors };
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
  // Canonicalize the parent instead of refusing symlinked segments: macOS
  // tmpdirs live under /var -> /private/var, so refusal breaks every macOS
  // run. The output root itself still must not pre-exist (checked above,
  // which also refuses a dangling symlink planted at the destination), and
  // the canonical path is what the receipt records.
  const parent = path.dirname(absolute);
  let canonicalParent;
  try {
    canonicalParent = fs.realpathSync(parent);
  } catch {
    return { valid: false, path: absolute, error: "output root parent must be an existing directory" };
  }
  if (!fs.lstatSync(canonicalParent).isDirectory()) {
    return { valid: false, path: absolute, error: "output root parent must be an existing directory" };
  }
  return { valid: true, path: path.join(canonicalParent, path.basename(absolute)) };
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
  const capabilities = [
    "gamecube-static-recomp-codegen",
    "wii-static-recomp-codegen",
    "gamecube-rel-codegen",
    "wii-rel-codegen",
    "wiiu-rpx-codegen",
  ];
  if (!capabilities.includes(capability)) {
    throw new Error(`DolRecomp capability must be one of ${capabilities.join(", ")}`);
  }
  if (!inputPath) throw new Error("DolRecomp requires --input <standalone.dol|module.rel|rel-folder|main.rpx>");
  const isWii = capability.startsWith("wii-");
  if (isWii && !/^[A-Za-z0-9]{6}$/.test(titleId || "")) {
    throw new Error("Wii DolRecomp requires --title-id <six alphanumeric characters>");
  }
  const registry = loadToolRegistry();
  const resolved = resolveToolCapability(registry, capability, { toolId: "dolrecomp" });
  const preflight = preflightTool(resolved.tool, { executable, env });
  if (!preflight.ok) return { ok: false, trust_level: "T0", reasons: preflight.reasons, preflight };
  const absoluteInputPath = path.resolve(inputPath);
  const input = capability.endsWith("-rel-codegen")
    ? inspectRelInput(absoluteInputPath)
    : capability === "wiiu-rpx-codegen"
      ? inspectRpxFile(absoluteInputPath)
      : inspectDolFile(absoluteInputPath);
  if (!input.valid) return { ok: false, trust_level: "T0", reasons: input.errors, preflight, input };
  const destination = outputDestination(outputPath);
  if (!destination.valid) return { ok: false, trust_level: "T0", reasons: [destination.error], preflight, input };
  // Upstream gates Wii mode only on the existence of database/titles.txt
  // relative to its CWD (= the project dir here); the file content is used
  // solely for a display-name lookup and never verifies the declared title
  // ID against the input (proven by the 2026-12-25 homebrew pilot: an
  // arbitrary title ID passed layout). Bind the exact file by hash as an
  // additional input so a receipt distinguishes a real titles database
  // from an operator-authored one, and refuse Wii runs without it instead
  // of letting upstream silently fall back to GameCube mode.
  let additionalInputs = [];
  if (isWii) {
    const titlesPath = path.join(path.resolve(projectDir || process.cwd()), "database", "titles.txt");
    let titlesStat = null;
    try { titlesStat = fs.lstatSync(titlesPath); } catch { titlesStat = null; }
    const titlesHasContent = titlesStat?.isFile() && !titlesStat.isSymbolicLink() &&
      fs.readFileSync(titlesPath, "utf8").trim().length > 0;
    if (!titlesStat || !titlesStat.isFile() || titlesStat.isSymbolicLink() || !titlesHasContent) {
      return {
        ok: false,
        trust_level: "T0",
        reasons: ["Wii DolRecomp requires a non-empty database/titles.txt in the project directory; upstream gates Wii mode on that file and silently falls back to GameCube/titleless mode without it"],
        preflight,
        input,
      };
    }
    additionalInputs = [{ role: "wii-titles-database", path: titlesPath }];
  }
  const run = runAuditableTool({
    descriptor: resolved.tool,
    capability,
    executable: preflight.executable,
    inputPath: absoluteInputPath,
    outputPath: destination.path,
    provider: isWii ? titleId.toUpperCase() : "",
    inspectOutput: () => inspectDolOutputForCapability(destination.path, capability, titleId, input),
    additionalInputs,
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
    input,
    dol: capability.endsWith("-static-recomp-codegen") ? input : undefined,
    output_inventory: run.run.output_inventory,
    output_artifacts: run.run.output_artifacts,
    preflight,
    reasons: run.failure ? [run.failure.message] : [],
    limitations: [
      "Disc extraction, LLVM-native module profiles, and runtime integration are not wired; Wii U RPX support is early upstream work, codegen only, with no CafeOS/GX2 runtime.",
      "Wii runs require the <TITLEID>_generated layout; a GameCube/titleless fallback (titles database unavailable) fails this adapter instead of passing as Wii codegen.",
      "The Wii title ID is operator-declared: upstream only checks that database/titles.txt exists and uses its content for a display-name lookup, so neither the title ID nor the database content verifies the input identity. The exact titles file is hash-bound in additional_inputs (role wii-titles-database).",
      "The local executable hash is recorded, but its correspondence to the pinned upstream source commit is not attested unless the user built it from that pin.",
      "Generated C does not prove host compilation, runtime completeness, boot, parity, performance, or playability.",
    ],
  };
}
