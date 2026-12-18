/** `portify trace` */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { readJsonSafe } from "../lib/schema.mjs";
import { selectAdbSerial, findPackageProcesses, parsePortifyTraceLog, execAdbSync } from "../lib/adb.mjs";
import { updateMatrix } from "../lib/matrix.mjs";
import { EXEC_MAX_BUFFER, overall, exitCodeForResult, sha256File, getGitInfo, resolveTool, writeReceipt, printSummary } from "./_shared.mjs";

/**
 * Strict `portify trace`:
 * - Exact matching only (`stateName` or non-TBD `hook_symbol` against observed `state` or `symbol` tokens).
 * - Multi-process safe: collects PIDs across `<pkg>` AND `<pkg>:*` (`:godot`, `:unity`), and captures BOTH
 *   native `PortifyTrace` tag AND WebView `chromium` console tag!
 */
export function cmdTrace(args) {
  const projectDir = path.resolve(args.project || ".");
  let rawLog = "";
  let sourceLabel = "";
  let deviceSerial = null;
  const apkPath = args.apk ? path.resolve(args.apk) : null;
  const apkSha = apkPath && fs.existsSync(apkPath) ? sha256File(apkPath) : null;

  if (args.log) {
    const logPath = path.resolve(args.log);
    if (!fs.existsSync(logPath)) {
      console.error(`Trace log file not found: ${logPath}`);
      process.exit(1);
    }
    rawLog = fs.readFileSync(logPath, "utf8");
    sourceLabel = logPath;
  } else {
    const adbBin = resolveTool("adb");
    if (!adbBin) {
      console.error("adb not found in PATH or Android SDK platform-tools (or pass --log <trace.log>).");
      process.exit(1);
    }
    const devSel = selectAdbSerial(adbBin, args.serial);
    if (!devSel.ok) {
      console.error(devSel.error);
      process.exit(1);
    }
    deviceSerial = devSel.serial;
    const plan = readJsonSafe(path.join(projectDir, "port-plan.json")).data;
    const pkg = args.package || plan?.packaging?.package_name;

    // Multi-process PID collection (`<pkg>` AND `<pkg>:godot`, etc.): only pass `--pid` when exactly 1 PID exists,
    // or union dumps across all package subprocess PIDs so `:godot` logs are NEVER filtered out by Launcher PID!
    const procs = pkg ? findPackageProcesses(adbBin, deviceSerial, pkg) : [];
    if (procs.length > 0) {
      const chunks = [];
      for (const p of procs) {
        try {
          chunks.push(
            execAdbSync(adbBin, ["-s", deviceSerial, "logcat", "-d", `--pid=${p.pid}`, "-s", "PortifyTrace", "chromium"], {
              maxBuffer: EXEC_MAX_BUFFER,
            }).toString()
          );
        } catch {}
      }
      rawLog = chunks.join("\n");
    }
    if (!rawLog.trim()) {
      rawLog = execAdbSync(adbBin, ["-s", deviceSerial, "logcat", "-d", "-s", "PortifyTrace", "chromium"], {
        maxBuffer: EXEC_MAX_BUFFER,
      }).toString();
    }
    sourceLabel = `adb:${deviceSerial}`;
  }

  const { gameStates, gameSymbols, shellStates, observedRuns, transitions } = parsePortifyTraceLog(rawLog);
  const allGameTokens = new Set([...gameStates, ...gameSymbols]);

  const controlsPath = path.join(projectDir, "controls.json");
  const controlsRes = readJsonSafe(controlsPath);
  const approved = [];
  const checks = [
    {
      id: "trace.capture",
      status: allGameTokens.size > 0 ? "pass" : "warn",
      message:
        allGameTokens.size > 0
          ? `Captured ${allGameTokens.size} verified src=game token(s) from ${sourceLabel}: ${[...allGameTokens].join(", ")}`
          : shellStates.size > 0
          ? `Only non-game/shell states observed (${[...shellStates].join(", ")}); src=game structured trace required for hook approval`
          : `No structured PortifyTrace (src=game state=<name>) entries found in ${sourceLabel}`,
    },
  ];

  const required = ["trace.capture"];
  if (args.approve) {
    required.push("trace.approve-controls");
    if (controlsRes.ok && allGameTokens.size > 0) {
      const c = controlsRes.data;
      for (const [stateName, stateDef] of Object.entries(c.states || {})) {
        const hookSym = (stateDef.hook_symbol || "").trim();
        const validHookSym = hookSym && !hookSym.startsWith("TBD") ? hookSym : null;
        // Exact match ONLY — zero substring includes()!
        const matched = allGameTokens.has(stateName) || Boolean(validHookSym && allGameTokens.has(validHookSym));
        if (matched) {
          stateDef.hook_verified = true;
          if (!validHookSym) stateDef.hook_symbol = stateName;
          approved.push(stateName);
        }
      }
      fs.writeFileSync(controlsPath, JSON.stringify(c, null, 2) + "\n", "utf8");
      const allNowVerified = Object.values(c.states || {}).every((s) => s.hook_verified === true);
      if (allNowVerified) {
        const plan = readJsonSafe(path.join(projectDir, "port-plan.json")).data;
        const git = getGitInfo(projectDir);
        updateMatrix(
          projectDir,
          plan?.game_id || "unknown",
          {
            INPUT: {
              status: "pass",
              reason: `All control states runtime-verified (${Object.keys(c.states).join(", ")})`,
              receipt: "gate-trace.json",
            },
          },
          { repoCommit: git.commit, apkSha256: apkSha }
        );
      }
      checks.push({
        id: "trace.approve-controls",
        status: approved.length > 0 ? "pass" : "fail",
        message:
          approved.length > 0
            ? `Approved hook_verified=true (exact src=game match) for: ${approved.join(", ")}`
            : `No controls.json state matched observed src=game tokens (${[...allGameTokens].join(", ")}) via exact match`,
      });
    } else {
      checks.push({
        id: "trace.approve-controls",
        status: "fail",
        message: "Cannot approve controls: zero src=game trace states observed",
      });
    }
  } else if (allGameTokens.size > 0) {
    checks.push({
      id: "trace.approve-controls",
      status: "skip",
      message: "Re-run with --approve after confirming transitions to flip hook_verified=true in controls.json",
    });
  }

  const result = overall(required, checks);
  const { outPath, receipt } = writeReceipt(projectDir, "gate-trace.json", {
    command: "trace",
    lane: args.log ? "static" : "adb",
    timestamp: new Date().toISOString(),
    apk_sha256: apkSha,
    device_serial: deviceSerial,
    trace_runs: [...observedRuns],
    result,
    passed: result === "PASSED",
    required_checks: required,
    checks,
    artifacts: ["controls.json"],
  });

  printSummary("trace", receipt, outPath);
  if (transitions.length) {
    console.log("Observed PortifyTrace transitions:");
    for (const t of transitions) console.log(`  - ${t}`);
    console.log("");
  }
  process.exitCode = exitCodeForResult(result);
}
