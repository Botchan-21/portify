/**
 * Ghidra headless function-export adapter.
 *
 * Runs the user-installed analyzeHeadless with Portify's own export script
 * (embedded below, written to a throwaway script dir, hashed into the run)
 * against a throwaway project that is deleted in the same session. The
 * export contract is the same CSV shape the PS2 Ghidra-map importer accepts
 * (Name,Start,End,Size), validated here for 64-bit addresses.
 *
 * Honest limits: headless exit codes are not a documented contract, so the
 * CSV itself is validated; End = Start + body size is a convention for the
 * CSV contract, not proof of a contiguous function body (Ghidra bodies can
 * be non-contiguous); analysis quality depends on the loader/language the
 * user selects. Ghidra is analysis tooling, not matching-source
 * decompilation. JDK pairing is probed, not assumed: Ghidra 12.1 needs
 * JDK 21, 12.2+ (including the pinned master) needs JDK 25.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { hashArtifact } from "../evidence.mjs";
import { loadToolRegistry, preflightTool, resolveToolCapability } from "../tool-registry.mjs";
import { runAuditableTool, buildSpawnSpec } from "../tool-runner.mjs";

export const GHIDRA_EXPORT_SCRIPT_NAME = "PortifyExportFunctions.java";
export const GHIDRA_EXPORT_SCRIPT = `import java.io.BufferedWriter;
import java.io.FileWriter;
import java.io.PrintWriter;
import ghidra.app.script.GhidraScript;
import ghidra.program.model.listing.Function;
import ghidra.program.model.listing.FunctionIterator;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

// Portify headless function export: Name,Start,End,Size CSV.
// No GUI prompts (ask*) — this script must run under analyzeHeadless.
public class PortifyExportFunctions extends GhidraScript {
    @Override
    public void run() throws Exception {
        String[] args = getScriptArgs();
        if (args.length < 1) {
            throw new IllegalArgumentException("output csv path required");
        }
        // Two passes: real ELFs carry same-named static functions at
        // different addresses (PS2Grid has __sbprintf twice), and CSV
        // consumers may key by name, so duplicate names are deterministically
        // disambiguated as name@0xADDR for every occurrence.
        List<String[]> rows = new ArrayList<>();
        Map<String, Integer> nameCounts = new HashMap<>();
        FunctionIterator it = currentProgram.getFunctionManager().getFunctions(true);
        while (it.hasNext()) {
            monitor.checkCancelled();
            Function f = it.next();
            if (f.isExternal()) {
                continue;
            }
            long start = f.getEntryPoint().getOffset();
            long size = f.getBody().getNumAddresses();
            if (size <= 0) {
                continue;
            }
            String name = f.getName().replace(",", "_").replace("\\n", "_").replace("\\r", "_");
            if (name.startsWith("=") || name.startsWith("+") || name.startsWith("-") || name.startsWith("@")) {
                name = "_" + name;
            }
            nameCounts.merge(name, 1, Integer::sum);
            rows.add(new String[] { name, Long.toString(start), Long.toString(size) });
        }
        try (PrintWriter out = new PrintWriter(new BufferedWriter(new FileWriter(args[0])))) {
            out.println("Name,Start,End,Size");
            for (String[] row : rows) {
                long start = Long.parseLong(row[1]);
                long size = Long.parseLong(row[2]);
                String name = nameCounts.get(row[0]) > 1
                    ? row[0] + "@0x" + Long.toHexString(start)
                    : row[0];
                out.printf("%s,0x%X,0x%X,%d%n", name, start, start + size, size);
            }
        }
        // Completeness sentinel: written only after the CSV is closed, so a
        // crashed/killed analysis cannot pass on a partial export.
        if (args.length > 1) {
            try (PrintWriter sentinel = new PrintWriter(new FileWriter(args[1]))) {
                sentinel.println("portify-export-complete");
            }
        }
    }
}
`;

export function probeJava(env = process.env) {
  const candidates = [];
  if (env.PORTIFY_JAVA_EXECUTABLE) candidates.push(env.PORTIFY_JAVA_EXECUTABLE);
  if (env.JAVA_HOME) candidates.push(path.join(env.JAVA_HOME, "bin", process.platform === "win32" ? "java.exe" : "java"));
  candidates.push("java");
  for (const candidate of candidates) {
    // The caller's env decides PATH lookup too; inheriting process.env here
    // would find a java the caller explicitly excluded (CI runners ship one).
    // Resolve bare names against env.PATH ourselves so Windows .cmd shims
    // route through cmd.exe (direct .cmd spawn is EINVAL on modern Node).
    let resolved = candidate;
    if (!candidate.includes("/") && !candidate.includes("\\")) {
      const extensions = process.platform === "win32" ? ["", ".exe", ".cmd", ".bat"] : [""];
      resolved = null;
      for (const dir of String(env.PATH || "").split(path.delimiter).filter(Boolean)) {
        for (const ext of extensions) {
          const probe = path.join(dir, candidate + ext);
          if (fs.existsSync(probe) && fs.lstatSync(probe).isFile()) { resolved = probe; break; }
        }
        if (resolved) break;
      }
      if (!resolved) continue;
    }
    let spec;
    try { spec = buildSpawnSpec(resolved, ["-version"]); } catch { continue; }
    const command = spec.command === "cmd.exe"
      ? path.join(env.SystemRoot || process.env.SystemRoot || "C:\\Windows", "System32", "cmd.exe")
      : spec.command;
    const result = spawnSync(command, spec.args, { encoding: "utf8", timeout: 15000, shell: false, env });
    if (result.error) continue;
    const text = `${result.stderr || ""}\n${result.stdout || ""}`;
    const match = text.match(/version "(?:1\.)?(\d+)/);
    if (match) return { found: true, executable: resolved, major: Number(match[1]), raw: text.trim().split(/\r?\n/)[0] };
    // A java that does not report a parseable version is not evidence of a
    // usable JDK; keep looking, then fail honestly.
  }
  return { found: false, executable: null, major: null, raw: "" };
}

export function inspectGhidraExportCsv(csvPath) {
  const errors = [];
  if (!csvPath || !fs.existsSync(csvPath) || !fs.lstatSync(csvPath).isFile()) {
    return {
      schema_version: "1.0", profile_id: "ghidra-function-export", valid: false, functions: [],
      errors: ["Ghidra export CSV does not exist (headless exit code is not a contract; missing CSV is the failure signal)"],
      files: [], total_bytes: 0,
      limitations: [],
    };
  }
  const lines = fs.readFileSync(csvPath, "utf8").replace(/\r\n/g, "\n").split("\n");
  const header = (lines.shift() || "").trim();
  if (header !== "Name,Start,End,Size") errors.push(`Ghidra export CSV header must be Name,Start,End,Size, got '${header}'`);
  const parse = (raw, label) => {
    const text = String(raw || "").trim();
    if (!/^(0x[0-9a-fA-F]+|\d+)$/.test(text)) { errors.push(`${label} must be a decimal or 0x-prefixed integer`); return null; }
    return BigInt(text);
  };
  const functions = [];
  const names = new Set();
  for (const [index, rawLine] of lines.entries()) {
    if (!rawLine.trim()) continue;
    const row = rawLine.split(",");
    if (row.length !== 4) { errors.push(`Ghidra export row ${index + 2} must contain four CSV fields`); continue; }
    const [name, rawStart, rawEnd, rawSize] = row.map((v) => v.trim());
    if (!name) errors.push(`Ghidra export row ${index + 2} has an empty function name`);
    if (/^[=+\-@]/.test(name)) errors.push(`Ghidra export row ${index + 2} name starts with a spreadsheet formula character`);
    if (names.has(name)) errors.push(`Ghidra export contains duplicate function name '${name}'`);
    names.add(name);
    const start = parse(rawStart, `row ${index + 2} Start`);
    const end = parse(rawEnd, `row ${index + 2} End`);
    const size = parse(rawSize, `row ${index + 2} Size`);
    if (start !== null && end !== null && end <= start) errors.push(`Ghidra export row ${index + 2} must have End > Start`);
    if (start !== null && end !== null && size !== null && end > start && size !== end - start) {
      errors.push(`Ghidra export row ${index + 2} Size must equal End - Start`);
    }
    if (start !== null && end !== null && end > start) {
      functions.push({ name, start: `0x${start.toString(16)}`, end: `0x${end.toString(16)}`, size: Number(size ?? end - start), _start: start, _end: end });
    }
  }
  const sorted = [...functions].sort((a, b) => (a._start < b._start ? -1 : a._start > b._start ? 1 : 0));
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i]._start < sorted[i - 1]._end) {
      errors.push(`Ghidra export ranges overlap: '${sorted[i - 1].name}' and '${sorted[i].name}'`);
    }
  }
  if (!functions.length) errors.push("Ghidra export must contain at least one function (empty analysis is not a pass)");
  return {
    schema_version: "1.0", profile_id: "ghidra-function-export",
    valid: errors.length === 0,
    function_count: functions.length,
    functions: functions.map(({ _start, _end, ...rest }) => rest),
    errors,
    files: [{ name: path.basename(csvPath), sha256: hashArtifact(csvPath).sha256, size_bytes: fs.statSync(csvPath).size }],
    total_bytes: fs.statSync(csvPath).size,
    sha256: hashArtifact(csvPath).sha256,
    limitations: [
      "End = Start + body address count is a CSV-contract convention; Ghidra function bodies can be non-contiguous, so the range is not proof of contiguity.",
      "Function discovery depends on Ghidra auto-analysis and the loader/language selection; this export is analysis evidence, not matching-source decompilation.",
    ],
  };
}

export function runGhidraHeadlessExport({
  inputPath,
  outputPath,
  executable = null,
  projectDir = null,
  env = process.env,
  requireSigned = false,
  analysisTimeoutSeconds = 600,
} = {}) {
  if (!inputPath) throw new Error("Ghidra headless export requires --input <binary>");
  if (!outputPath) throw new Error("Ghidra headless export requires --output <functions.csv>");
  const absoluteInput = path.resolve(inputPath);
  if (!fs.existsSync(absoluteInput) || !fs.lstatSync(absoluteInput).isFile() || fs.lstatSync(absoluteInput).isSymbolicLink()) {
    return { ok: false, trust_level: "T0", reasons: ["Ghidra input must be an existing non-symlink regular file"] };
  }
  const absoluteOutput = path.resolve(outputPath);
  if (fs.existsSync(absoluteOutput) || (() => { try { fs.lstatSync(absoluteOutput); return true; } catch { return false; } })()) {
    return { ok: false, trust_level: "T0", reasons: ["Ghidra export CSV already exists; choose a new path so a failed headless run cannot pass on a stale file"] };
  }
  const java = probeJava(env);
  if (!java.found) {
    return { ok: false, trust_level: "T0", reasons: ["no Java runtime found (set JAVA_HOME or PORTIFY_JAVA_EXECUTABLE); Ghidra 12.1 needs JDK 21, 12.2+ needs JDK 25 — Portify will not install either"], java };
  }
  if (java.major !== null && java.major < 21) {
    return { ok: false, trust_level: "T0", reasons: [`Java ${java.major} is too old for current Ghidra (12.1 needs JDK 21, 12.2+ needs JDK 25)`], java };
  }
  const registry = loadToolRegistry();
  const resolved = resolveToolCapability(registry, "ghidra-headless-function-export", { toolId: "ghidra" });
  const preflight = preflightTool(resolved.tool, { executable, env });
  if (!preflight.ok) return { ok: false, trust_level: "T0", reasons: preflight.reasons, preflight, java };

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "portify-ghidra-"));
  try {
    const scriptDir = path.join(workDir, "scripts");
    fs.mkdirSync(scriptDir);
    // analyzeHeadless requires the project parent directory to exist; the
    // descriptor argv points at {provider}/project and real Ghidra aborts
    // with "Directory not found" when only the script dir was created
    // (proven by the 2026-12-25 PS2Grid pilot).
    fs.mkdirSync(path.join(workDir, "project"));
    const scriptPath = path.join(scriptDir, GHIDRA_EXPORT_SCRIPT_NAME);
    fs.writeFileSync(scriptPath, GHIDRA_EXPORT_SCRIPT, "utf8");
    const descriptor = structuredClone(resolved.tool);
    descriptor.commands["ghidra-headless-function-export"].argv =
      descriptor.commands["ghidra-headless-function-export"].argv.map((arg) =>
        arg === "{timeout}" ? String(analysisTimeoutSeconds) : arg);
    const run = runAuditableTool({
      descriptor,
      capability: "ghidra-headless-function-export",
      executable: preflight.executable,
      inputPath: absoluteInput,
      outputPath: absoluteOutput,
      provider: workDir,
      additionalInputs: [{ role: "export-script", path: scriptPath }],
      inspectOutput: () => {
        const inventory = inspectGhidraExportCsv(absoluteOutput);
        const sentinel = path.join(workDir, "export.complete");
        if (!fs.existsSync(sentinel) || !fs.readFileSync(sentinel, "utf8").includes("portify-export-complete")) {
          inventory.valid = false;
          inventory.errors = [...inventory.errors, "Ghidra export completeness sentinel missing; analysis may have crashed or been killed mid-export, partial CSV is not a pass"];
        }
        return inventory;
      },
      projectDir,
      env: java.executable && path.isAbsolute(java.executable) && path.basename(path.dirname(java.executable)) === "bin"
        ? { ...env, JAVA_HOME: path.dirname(path.dirname(java.executable)) }
        : env,
      requireSigned,
      trustCeiling: "T1",
    });
    let scriptLogTail = "";
    const scriptLog = path.join(workDir, "script.log");
    if (fs.existsSync(scriptLog)) {
      scriptLogTail = fs.readFileSync(scriptLog, "utf8").slice(-2048);
    }
    return {
      ok: run.ok, trust_level: run.trust_level, run_id: run.run_id, run: run.run,
      output_inventory: inspectGhidraExportCsv(absoluteOutput),
      output_artifacts: run.run.output_artifacts,
      preflight, java, script_log_tail: scriptLogTail,
      reasons: run.failure ? [run.failure.message] : [],
      limitations: [
        "Throwaway Ghidra project created and deleted in-session (-deleteProject); analysis quality depends on loader/language selection and auto-analysis.",
        `JDK pairing probed (Java ${java.major ?? "unknown"}), not proven against the installed Ghidra version; 12.1 needs JDK 21, 12.2+ needs JDK 25.`,
        "The local analyzeHeadless hash is recorded, but its correspondence to the pinned upstream source commit is not attested.",
      ],
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
