/**
 * Engine crash-pattern classification (v3.10.1 phase 3).
 *
 * Patterns come from field reports (Ren'Py/Godot bundled ports that
 * force-closed on first device boot). Classification turns a raw
 * logcat dump into a named diagnosis with a repair hint; it never
 * proves the cause, it points at the known class to check first.
 */
const PATTERNS = [
  {
    id: "renpy-label-not-found",
    engine: "renpy",
    re: /LabelNotFound/i,
    diagnosis: "Ren'Py script label not found at runtime (archived scripts not indexed, or translation label mismatch)",
    repair_hint: "Ship Ren'Py files loose (noarchive) instead of .rpa inside the APK and verify container-index; check tl/ label names match the source script.",
  },
  {
    id: "renpy-tokenizer-buffer",
    engine: "renpy",
    re: /decompressing tokenizer buffer|tokenizer buffer/i,
    diagnosis: "Ren'Py could not decompress a script/tokenizer buffer (archive index or rpyc mismatch)",
    repair_hint: "Rebuild loose .rpyc from the exact Ren'Py version in the shell; do not mix rpyc from another version or an unindexed .rpa.",
  },
  {
    id: "godot-sparsepck-mismatch",
    engine: "godot",
    re: /sparsepck|Failed to load.*\.pck|PCK.*(size|offset).*mismatch/i,
    diagnosis: "Godot sparsepck/PCK index disagrees with the shipped files (stale index after patching)",
    repair_hint: "Regenerate assets.sparsepck after any script/asset patch and re-run verify container-index on the final APK.",
  },
  {
    id: "godot-resource-load",
    engine: "godot",
    re: /ERROR:.*(Failed loading resource|Cannot open file|Resource file not found)/i,
    diagnosis: "Godot resource missing at runtime (index lists it, APK does not contain it, or case mismatch)",
    repair_hint: "Compare the PCK file table with APK entries (verify container-index) and check path case sensitivity.",
  },
  {
    id: "native-unsatisfied-link",
    engine: "native",
    re: /UnsatisfiedLinkError|dlopen failed/i,
    diagnosis: "Native library missing or wrong ABI/page alignment at load time",
    repair_hint: "Check lib/arm64-v8a contents, DT_NEEDED closure and 16 KB alignment in headless verify; confirm the .so matches the shell engine version.",
  },
  {
    id: "android-fatal-exception",
    engine: "android",
    re: /FATAL EXCEPTION/i,
    diagnosis: "Java/Kotlin fatal exception in the shell",
    repair_hint: "Read the first stack frame in the crash buffer; shell code, not game data, is the first suspect.",
  },
  {
    id: "native-signal",
    engine: "native",
    re: /Fatal signal (SIGSEGV|SIGABRT|SIGBUS|SIGILL|SIGSYS)|JNI DETECTED ERROR/i,
    diagnosis: "Native crash signal in engine/compat layer",
    repair_hint: "Capture tombstone/backtrace; check stub debt and forbidden seccomp symbols (statx) in headless verify.",
  },
];

/** Classify crash log text; returns [{id, engine, diagnosis, repair_hint, line}]. */
export function classifyCrashLog(text) {
  const lines = String(text || "").split(/\r?\n/);
  const hits = [];
  const seen = new Set();
  for (const line of lines) {
    for (const p of PATTERNS) {
      if (p.re.test(line) && !seen.has(p.id)) {
        seen.add(p.id);
        hits.push({ id: p.id, engine: p.engine, diagnosis: p.diagnosis, repair_hint: p.repair_hint, line: line.trim().slice(0, 200) });
      }
    }
  }
  return hits;
}
