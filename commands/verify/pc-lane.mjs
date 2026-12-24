/** `portify verify` pc-lane (split from commands/verify.mjs in v3.11.1 Phase C; behavior unchanged). */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { inspectNativeBinary } from "../../lib/archive-elf.mjs";
import { decodePng, frameStats, classifyFrame } from "../../lib/visual.mjs";
import { updateMatrix, parseHealthLog } from "../../lib/matrix.mjs";
import { EXEC_MAX_BUFFER } from "../_shared.mjs";
import { evaluateHealthLane } from "./health-lane.mjs";

export function runPcLane({ args, projectDir, plan, checks, required, gitCommit }) {
  required.push("verify.pc-binary");
  const binPath = args.bin ? path.resolve(args.bin) : null;
  if (!binPath || !fs.existsSync(binPath)) {
    checks.push({
      id: "verify.pc-binary",
      status: "skip",
      message: "Pass --bin <path/to/executable> (and optional --launch / --health-log / --shot) to run native PC verification (returns INCOMPLETE without binary)",
    });
    return;
  }

  const info = inspectNativeBinary(binPath);
  const expectedTarget = plan?.target_platform || "";
  let archOk = info.format !== "unknown";
  let mismatchReason = "";
  if (expectedTarget === "windows-x64" && (info.format !== "pe" || info.arch !== "x64")) {
    archOk = false;
    mismatchReason = `expected Windows PE x64, found ${info.format}/${info.arch}`;
  } else if (expectedTarget === "linux-x64" && (!info.format.startsWith("elf") || info.arch !== "x64")) {
    archOk = false;
    mismatchReason = `expected Linux ELF x64, found ${info.format}/${info.arch}`;
  } else if (expectedTarget === "linux-arm64" && (!info.format.startsWith("elf") || info.arch !== "arm64")) {
    archOk = false;
    mismatchReason = `expected Linux ELF arm64, found ${info.format}/${info.arch}`;
  } else if (expectedTarget === "macos-arm64" && (!info.format.startsWith("macho") || (info.arch !== "arm64" && info.arch !== "universal"))) {
    archOk = false;
    mismatchReason = `expected macOS Mach-O arm64/universal, found ${info.format}/${info.arch}`;
  }

  checks.push({
    id: "verify.pc-binary",
    status: archOk ? "pass" : "fail",
    message: archOk
      ? `Verified native PC binary '${path.basename(binPath)}' (${info.format}, arch=${info.arch})`
      : `PC binary '${path.basename(binPath)}' failed architecture check (${mismatchReason || "unrecognized executable header"})`,
  });

  let combinedLog = "";
  const matrixUpdates = {};

  if (args.launch) {
    required.push("verify.pc-smoke-run");
    const waitMs = Math.max(250, Number(args.wait ?? 2) * 1000);
    const binArgs = args["bin-args"] ? String(args["bin-args"]).split(/\s+/).filter(Boolean) : [];
    const runRes = spawnSync(binPath, binArgs, {
      encoding: "utf8",
      timeout: waitMs,
      killSignal: "SIGTERM",
      maxBuffer: EXEC_MAX_BUFFER,
    });
    // Game loop staying alive until SIGTERM timeout OR clean exit 0 counts as alive; crash signal / non-zero exit fails!
    const timedOutAlive = Boolean(runRes.error && runRes.error.code === "ETIMEDOUT");
    const cleanExit = runRes.status === 0 && !runRes.signal;
    const crashed = !timedOutAlive && !cleanExit;
    combinedLog += `${runRes.stdout || ""}\n${runRes.stderr || ""}\n`;

    checks.push({
      id: "verify.pc-smoke-run",
      status: crashed ? "fail" : "pass",
      message: crashed
        ? `PC binary exited abnormally (status=${runRes.status}, signal=${runRes.signal || "none"}${runRes.error ? `, err=${runRes.error.message}` : ""})`
        : timedOutAlive
        ? `PC game loop stayed alive cleanly for ${waitMs}ms smoke window before clean teardown`
        : `PC binary completed smoke run cleanly (exit=0)`,
    });
    matrixUpdates.BOOT = {
      status: crashed ? "fail" : "pass",
      reason: crashed ? "PC smoke launch crashed" : "PC binary smoke launch alive & clean",
      receipt: "gate-verify-pc.json",
    };
  }

  if (args["health-log"] && fs.existsSync(path.resolve(args["health-log"]))) {
    combinedLog += "\n" + fs.readFileSync(path.resolve(args["health-log"]), "utf8");
  }

  const samples = parseHealthLog(combinedLog);
  if (samples.length > 0 || args["health-log"] || args["require-health"] || args["require-perf"] || plan?.performance) {
    evaluateHealthLane({
      samples,
      args,
      plan,
      checks,
      required,
      matrixUpdates,
      receiptName: "gate-verify-pc.json",
      perfRequired: false,
      projectDir,
      rawLog: combinedLog,
    });
  }

  if (args.shot && fs.existsSync(path.resolve(args.shot))) {
    required.push("verify.visual-sanity");
    const img = decodePng(fs.readFileSync(path.resolve(args.shot)));
    const cls = classifyFrame(frameStats(img), { id: args.checkpoint || "pc-shot", expects_motion: Boolean(args["expects-motion"]) });
    checks.push({
      id: "verify.visual-sanity",
      status: cls.outcome === "pass" ? "pass" : cls.outcome === "review" ? "warn" : "fail",
      message: cls.reason,
    });
    matrixUpdates.VISUAL = {
      status: cls.outcome === "pass" ? "pass" : cls.outcome === "fail" ? "fail" : "not_run",
      reason: cls.reason,
      receipt: "gate-verify-pc.json",
    };
  }

  if (Object.keys(matrixUpdates).length > 0) {
    updateMatrix(projectDir, plan?.game_id || "unknown", matrixUpdates, { repoCommit: gitCommit });
  }
}
