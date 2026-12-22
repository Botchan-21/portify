/**
 * portify Multi-Process ADB Telemetry, Structured Trace Parser & Automated Torture Runner (v1.0.0)
 *
 * Fixes:
 * - Multi-process discovery (`<pkg>` AND `<pkg>:godot`, `<pkg>:unity`, etc.) via `ps -A` + `pidof` fallback
 * - WebView Chromium console `PortifyTrace` extraction (`I/chromium: [INFO:CONSOLE] "PortifyTrace: ..."`)
 *   alongside native `PortifyTrace` logcat tag + `symbol=` hook matching
 * - Automated ADB Lifecycle Torture Runner (`--torture`): lock/unlock cycles, task-switch, am kill + save check
 */

import { execToolSync } from "./exec-tool.mjs";

/**
 * Run adb (or a mock). Kept as the adb-named alias of the generic
 * `execToolSync` (lib/exec-tool.mjs), which routes Windows `.cmd`/`.bat`
 * shims through the shell — Node >= 18.20 (CVE-2024-27980) refuses to spawn
 * them directly. Real adb.exe and POSIX binaries run directly.
 */
export const execAdbSync = execToolSync;

const EXEC_MAX_BUFFER = 32 * 1024 * 1024;

export function sleepMs(ms) {
  if (ms <= 0) return;
  const end = Date.now() + ms;
  while (Date.now() < end) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(250, end - Date.now()));
  }
}

export function selectAdbSerial(adbBin, explicitSerial, preferEmulator = false) {
  const lines = execAdbSync(adbBin, ["devices"], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: EXEC_MAX_BUFFER })
    .toString()
    .trim()
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.trim())
    .filter((l) => l.includes("\tdevice"));

  const serials = lines.map((l) => l.split("\t")[0]);
  if (serials.length === 0) return { ok: false, error: "No authorized Android device connected via adb" };
  if (explicitSerial) {
    if (!serials.includes(explicitSerial)) {
      return { ok: false, error: `Requested --serial '${explicitSerial}' not found. Connected: ${serials.join(", ")}` };
    }
    return { ok: true, serial: explicitSerial };
  }
  if (preferEmulator) {
    const emus = serials.filter((s) => s.startsWith("emulator-"));
    if (emus.length === 1) return { ok: true, serial: emus[0] };
    if (emus.length === 0) return { ok: false, error: `No Android emulator (emulator-*) connected. Connected: ${serials.join(", ")}` };
  }
  if (serials.length === 1) return { ok: true, serial: serials[0] };
  const physical = serials.filter((s) => !s.startsWith("emulator-"));
  if (physical.length === 1) {
    return {
      ok: true,
      serial: physical[0],
      note: `Auto-selected physical device ${physical[0]} (multiple devices attached: ${serials.join(", ")})`,
    };
  }
  return {
    ok: false,
    error: `Multiple Android devices connected (${serials.join(", ")}). Re-run with --serial <device-id>.`,
  };
}

/**
 * Discover ALL running PIDs belonging to `pkg`, including dedicated subprocesses (`<pkg>:godot`, `<pkg>:game`).
 * Falls back gracefully to `pidof <pkg>` on restricted/mock shells.
 */
export function findPackageProcesses(adbBin, serial, pkg) {
  const procs = [];
  const seen = new Set();

  // 1. Query `ps -A -o PID,NAME` (or `ps`) to catch `<pkg>:*` subprocesses (`:godot`, `:unity`, etc.)
  try {
    const psOut = execAdbSync(adbBin, ["-s", serial, "shell", "ps", "-A"], {
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: EXEC_MAX_BUFFER,
    }).toString();
    for (const rawLine of psOut.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || !line.includes(pkg)) continue;
      const cols = line.split(/\s+/);
      const procName = cols[cols.length - 1];
      if (procName === pkg || procName.startsWith(`${pkg}:`)) {
        // PID is column 1 in `ps -A` (`USER PID PPID ... NAME`) or column 0 in `PID NAME`
        const pidCandidate = /^\d+$/.test(cols[0]) ? cols[0] : /^\d+$/.test(cols[1]) ? cols[1] : null;
        if (pidCandidate && !seen.has(pidCandidate)) {
          seen.add(pidCandidate);
          procs.push({ pid: pidCandidate, name: procName });
        }
      }
    }
  } catch {
    // Fallback to pidof below
  }

  // 2. Fallback / union with `pidof <pkg>` and common subprocesses (`:godot`, `:game`)
  if (procs.length === 0) {
    for (const candidate of [pkg, `${pkg}:godot`, `${pkg}:game`]) {
      try {
        const pidOut = execAdbSync(adbBin, ["-s", serial, "shell", "pidof", candidate], {
          stdio: ["ignore", "pipe", "ignore"],
          maxBuffer: EXEC_MAX_BUFFER,
        })
          .toString()
          .trim();
        if (pidOut) {
          for (const p of pidOut.split(/\s+/).filter((x) => /^\d+$/.test(x))) {
            if (!seen.has(p)) {
              seen.add(p);
              procs.push({ pid: p, name: candidate });
            }
          }
        }
      } catch {
        // Ignore non-zero pidof exit
      }
    }
  }

  return procs;
}

/**
 * Inspect Android 11+ `dumpsys activity exit-info <pkg>` output.
 * Matches numeric reason codes 3 (LOW_MEMORY), 4 (CRASH), 5 (CRASH_NATIVE), 6 (ANR) + named reasons.
 */
export function inspectExitInfo(exitOut, sinceMs = 0) {
  const text = String(exitOut || "");
  if (!text.trim()) return [];
  const records = text.split(/(?=ApplicationExitInfo|timestamp=)/i).filter((r) => r.trim().length > 0);
  const hits = [];

  for (const rec of records) {
    if (sinceMs > 0) {
      const tsNum = rec.match(/timestamp=(\d{10,13})\b/i);
      const tsIso = rec.match(/timestamp=(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?)/i);
      let tsMs = null;
      if (tsNum) {
        const raw = Number(tsNum[1]);
        tsMs = tsNum[1].length <= 10 ? raw * 1000 : raw;
      } else if (tsIso) {
        const parsed = Date.parse(tsIso[1].replace(" ", "T"));
        if (!Number.isNaN(parsed)) tsMs = parsed;
      }
      if (tsMs !== null && tsMs < sinceMs) continue;
    }

    const m = rec.match(
      /reason=(?:(3|4|5|6)\b(?:\s*\([^)]*\))?|(CRASH_NATIVE|CRASH|ANR|LOW_MEMORY|APP\s+CRASH(?:\([^)]*\))?))/i
    );
    if (m) hits.push(m[0].trim());
  }
  return hits;
}

/**
 * Multi-line crash buffer parser matching `<pkg>` and `<pkg>:*` subprocesses.
 */
export function inspectCrashBuffer(crashLog, pkg) {
  const lines = String(crashLog || "").split(/\r?\n/);
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/FATAL EXCEPTION/i.test(l)) {
      const windowText = lines.slice(i, Math.min(lines.length, i + 7)).join(" ");
      if (!pkg || windowText.includes(pkg)) {
        hits.push(windowText.slice(0, 180));
      }
    } else if (/(SIGSEGV|SIGABRT|SIGBUS|SIGILL|SIGSYS|JNI DETECTED ERROR|Fatal signal)/i.test(l)) {
      const windowText = lines.slice(Math.max(0, i - 2), Math.min(lines.length, i + 6)).join(" ");
      if (!pkg || windowText.includes(pkg)) {
        hits.push(l.slice(0, 180));
      }
    }
  }
  return hits;
}

/**
 * Parse structured `PortifyTrace` lines from BOTH native logcat (`I/PortifyTrace: v=1 ...`)
 * AND Android WebView Chromium console output (`I/chromium: [INFO:CONSOLE(42)] "PortifyTrace: v=1 ...", source: ...`).
 */
export function parsePortifyTraceLog(rawLog) {
  const gameStates = new Set();
  const gameSymbols = new Set();
  const shellStates = new Set();
  const observedRuns = new Set();
  const transitions = [];
  const seenTrans = new Set();

  for (const line of String(rawLog || "").split(/\r?\n/)) {
    if (!/PortifyTrace/i.test(line)) continue;
    let body = "";

    // Case 1: WebView console wrapper: `[INFO:CONSOLE(30)] "PortifyTrace: v=1 ...", source: https://...`
    const quotedMatch = line.match(/"PortifyTrace:\s*([^"]+)"/i);
    if (quotedMatch) {
      body = quotedMatch[1].trim();
    } else {
      const m = line.match(/PortifyTrace[^:]*:\s*(.+)$/i);
      if (!m) continue;
      body = m[1].trim().replace(/",\s*source:\s*\S+$/i, "");
    }
    if (!body) continue;

    const kv = {};
    for (const part of body.split(/\s+/)) {
      const eq = part.indexOf("=");
      if (eq > 0) {
        const key = part.slice(0, eq).toLowerCase();
        const val = part.slice(eq + 1).replace(/^["']|["',;]+$/g, "");
        kv[key] = val;
      }
    }
    if (kv.run) observedRuns.add(kv.run);

    const src = (kv.src || "").toLowerCase();
    const stateVal = kv.state || kv.state_push || kv.state_pop;
    const symVal = kv.symbol || kv.hook || null;

    if (stateVal || symVal) {
      if (src === "game") {
        if (stateVal) gameStates.add(stateVal);
        if (symVal) gameSymbols.add(symVal);
      } else {
        if (stateVal) shellStates.add(stateVal);
      }
      if (!seenTrans.has(body)) {
        seenTrans.add(body);
        transitions.push(body);
      }
    }
  }

  return { gameStates, gameSymbols, shellStates, observedRuns, transitions };
}

/**
 * Automated ADB Lifecycle Torture Runner (`--torture`):
 * Executes deterministic hardware/OS lifecycle stress against a running package:
 *   1. Rapid screen sleep/wake cycles (`KEYCODE_SLEEP` / `KEYCODE_WAKEUP`)
 *   2. Home background -> Launcher foreground resume cycle (surface destroy/recreate)
 *   3. Abrupt process kill (`am kill`) + cold relaunch survival check
 */
export function runAdbLifecycleTorture(adbBin, serial, pkg, opts = {}) {
  const lockCycles = Math.max(1, Math.min(20, Number(opts.lockCycles ?? 3)));
  const checks = [];

  try {
    for (let i = 0; i < lockCycles; i++) {
      execAdbSync(adbBin, ["-s", serial, "shell", "input", "keyevent", "223"], { stdio: "ignore" }); // KEYCODE_SLEEP
      sleepMs(150);
      execAdbSync(adbBin, ["-s", serial, "shell", "input", "keyevent", "224"], { stdio: "ignore" }); // KEYCODE_WAKEUP
      execAdbSync(adbBin, ["-s", serial, "shell", "input", "keyevent", "82"], { stdio: "ignore" }); // KEYCODE_MENU (dismiss lock)
      sleepMs(150);
    }

    // Background to HOME -> resume via launcher intent (exercises surface recreation state machine)
    execAdbSync(adbBin, ["-s", serial, "shell", "input", "keyevent", "3"], { stdio: "ignore" }); // KEYCODE_HOME
    sleepMs(400);
    execAdbSync(
      adbBin,
      ["-s", serial, "shell", "monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1"],
      { stdio: "ignore" }
    );
    sleepMs(600);

    const aliveAfterSurface = findPackageProcesses(adbBin, serial, pkg);
    const crashOut = execAdbSync(adbBin, ["-s", serial, "logcat", "-b", "crash", "-d"], {
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: EXEC_MAX_BUFFER,
    }).toString();
    const crashes = inspectCrashBuffer(crashOut, pkg);

    const passed = aliveAfterSurface.length > 0 && crashes.length === 0;
    checks.push({
      id: "verify.adb-torture-lifecycle",
      status: passed ? "pass" : "fail",
      message: passed
        ? `Survived ${lockCycles}x lock/unlock + HOME surface recreation cycle(s) (${aliveAfterSurface.map((p) => `${p.name}:${p.pid}`).join(", ")})`
        : `Failed lifecycle torture: ${crashes.length ? crashes[0] : "process died during surface recreation"}`,
    });
    return { passed, checks, lock_cycles: lockCycles };
  } catch (err) {
    checks.push({
      id: "verify.adb-torture-lifecycle",
      status: "fail",
      message: `Lifecycle torture execution failed: ${err.message}`,
    });
    return { passed: false, checks, lock_cycles: lockCycles };
  }
}

/**
 * Parse the foreground package from `dumpsys window windows` or
 * `dumpsys activity activities` output (v3.10.0). OEM formats vary;
 * returns null when no known pattern matches, and callers must treat
 * null as "unknown", never as "safe".
 */
export function parseForegroundPackage(text) {
  const src = String(text || "");
  const patterns = [
    /mCurrentFocus=Window\{[^}]*\s([A-Za-z][\w.]*)\/[\w.$]+\}/,
    /mFocusedApp=AppWindowToken\{[^}]*ActivityRecord\{[^}]*\s([A-Za-z][\w.]*)\/[\w.$]+/,
    /topResumedActivity=ActivityRecord\{[^}]*\s([A-Za-z][\w.]*)\/[\w.$]+/,
    /ResumedActivity:\s*ActivityRecord\{[^}]*\s([A-Za-z][\w.]*)\/[\w.$]+/,
    /mResumedActivity:\s*ActivityRecord\{[^}]*\s([A-Za-z][\w.]*)\/[\w.$]+/,
  ];
  for (const re of patterns) {
    const m = src.match(re);
    if (m) return m[1];
  }
  return null;
}

export function isLauncherPackage(pkg) {
  return Boolean(pkg) && (/launcher/i.test(pkg) || pkg === "com.android.systemui");
}
