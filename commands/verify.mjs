/** `portify verify` */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { execToolSync } from "../lib/exec-tool.mjs";
import { readJsonSafe, validateProjectContracts } from "../lib/schema.mjs";
import { evaluateLocalizationGate } from "../lib/loc-gate.mjs";
import { listZipEntries, extractZipEntries, inspectElfFile, inspectNativeBinary, auditElfDependencyClosure } from "../lib/archive-elf.mjs";
import { sleepMs, selectAdbSerial, findPackageProcesses, inspectExitInfo, inspectCrashBuffer, runAdbLifecycleTorture, execAdbSync, parseForegroundPackage, isLauncherPackage } from "../lib/adb.mjs";
import { decodePng, frameStats, classifyFrame, blockGridParity } from "../lib/visual.mjs";
import { updateMatrix, parseHealthLog, evaluateHealthSamples, parseStubDebt } from "../lib/matrix.mjs";
import { resolvePerfBudget } from "../lib/perf.mjs";
import { loadBifrostReport, describeBifrostSummary } from "../lib/bifrost-report.mjs";
import { walkFiles, detectCommercialBinaryMagic } from "../lib/probes.mjs";
import { inspectContainerIndex } from "../lib/container-index.mjs";
import { classifyCrashLog } from "../lib/crash-classify.mjs";
import { collectDeviceFingerprint } from "../lib/device-fingerprint.mjs";
import { runScenario, validateScenario, scenarioSha256 } from "../lib/scenario.mjs";
import { deriveExpectations, detectMediaAssets, evaluateBehavior } from "../lib/behavior.mjs";
import { parseGfxinfoFramestats, parseFpsLog, evaluatePerfAdapter } from "../lib/perf-adapter.mjs";
import { evidenceChecks, parseRequiredEvidence } from "../lib/evidence-integration.mjs";
import { auditLinuxArm64PortMasterShell, detectSteamEmulatorArtifacts } from "../lib/tooling.mjs";
import {
  PORTIFY_ROOT, EXEC_MAX_BUFFER, VALID_LANES, GENERIC_APP_NAMES,
  COMMERCIAL_ASSET_REGEX, GENERIC_BINARY_EXT_REGEX, CLEAN_SHELL_IGNORED_DIRS,
  overall, exitCodeForResult, sha256File, getGitInfo, resolveTool, writeReceipt, printSummary,
} from "./_shared.mjs";

/**
 * Shared PortifyHealth + PERF evaluation for verify lanes (v3.6.0).
 * Android lanes always enforce PERF; the PC lane only when the plan declares
 * performance or --require-perf is passed (SoC budgets do not apply to PC by
 * default). An opt-out reason keeps health.perf out of `required`.
 */
function evaluateHealthLane({ samples, args, plan, checks, required, matrixUpdates, receiptName, perfRequired, projectDir = null, rawLog = "" }) {
  required.push("health.heartbeat");
  // v3.11.0: expectations derive from plan + detected media assets;
  // flags may add, subtracting requires a recorded reason.
  const expectations = deriveExpectations({
    plan,
    args,
    detected: projectDir ? detectMediaAssets(projectDir) : { video: [], audio: [] },
  });
  const expectsAudio = expectations.expectsAudio;
  const expectsVideo = expectations.expectsVideo;
  if (expectsAudio) required.push("health.audio");
  if (expectsVideo) required.push("health.video", "health.gate-bypass");
  if (expectsVideo && expectations.videoMinSeconds) required.push("health.video-duration");
  if (expectations.violations.length || expectations.overrides.length) required.push("verify.expectation-override");
  const perfBudget =
    perfRequired || args["require-perf"] || plan?.performance
      ? resolvePerfBudget(PORTIFY_ROOT, plan, { p99MsMax: args["perf-p99-ms"], mode: args["perf-mode"] })
      : null;
  if (perfBudget && !(perfBudget.notApplicableReason || "").trim()) required.push("health.perf");
  const hEval = evaluateHealthSamples(samples, {
    expectsAudio,
    expectsVideo,
    ...(perfBudget ? { perfBudget } : {}),
  });
  checks.push(...hEval.checks);
  Object.assign(matrixUpdates, hEval.gateUpdates);
  // Behavior evaluation after counters: a watchdog/skip bypass overrides
  // any VIDEO pass the frame counters suggested.
  const behavior = evaluateBehavior({ samples, rawLog, expectations });
  checks.push(...behavior.checks);
  Object.assign(matrixUpdates, behavior.gateUpdates);
  if (matrixUpdates.PERF) matrixUpdates.PERF.receipt = receiptName;
  if (matrixUpdates.VIDEO) matrixUpdates.VIDEO.receipt = receiptName;
  return { ...hEval, expectations, behavior };
}


/**
 * Load + hash-lock-check + run a scenario file (v3.11.0). Pushes exactly
 * one required check, verify.scenario; per-step detail rides in the
 * receipt's scenario field. Invalid scenario = FAILED, never ignored.
 */
function executeScenarioFile({ args, projectDir, plan, checks, pkg, adbBin, deviceSerial, lane }) {
  const scenarioPath = path.resolve(String(args.scenario));
  let raw;
  try {
    raw = fs.readFileSync(scenarioPath, "utf8");
  } catch (err) {
    checks.push({ id: "verify.scenario", status: "fail", message: `Scenario file unreadable: ${err.message}` });
    return null;
  }
  const sha = scenarioSha256(raw);
  if (args["scenario-sha256"] && String(args["scenario-sha256"]).toLowerCase() !== sha) {
    checks.push({
      id: "verify.scenario",
      status: "fail",
      message: `Scenario hash-lock mismatch: file sha256=${sha} != --scenario-sha256 ${args["scenario-sha256"]} (holdout scenario was edited after lock)`,
    });
    return { id: null, passed: false, steps: [], gate_evidence: {}, sha256: sha };
  }
  let scenario;
  try {
    scenario = JSON.parse(raw);
  } catch (err) {
    checks.push({ id: "verify.scenario", status: "fail", message: `Scenario file is not valid JSON: ${err.message}` });
    return null;
  }
  const validationErrors = validateScenario(scenario);
  if (validationErrors.length) {
    checks.push({ id: "verify.scenario", status: "fail", message: `Invalid scenario: ${validationErrors.join("; ")}` });
    return { id: scenario.id || null, passed: false, steps: [], gate_evidence: {}, validation_errors: validationErrors, sha256: sha };
  }
  const execAdb = adbBin && deviceSerial
    ? (adbArgs) => execAdbSync(adbBin, ["-s", deviceSerial, ...adbArgs], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: EXEC_MAX_BUFFER }).toString()
    : null;
  const readLog = (tags) => {
    if (!execAdb) return "";
    try {
      return execAdb(["logcat", "-d", "-s", ...tags]);
    } catch {
      return "";
    }
  };
  const result = runScenario(scenario, {
    execAdb,
    pkg: pkg || plan?.packaging?.package_name,
    assetRoot: args["scenario-assets"] ? path.resolve(String(args["scenario-assets"])) : projectDir,
    sleepMs,
    healthSamples: () => parseHealthLog(args["health-log"] && fs.existsSync(path.resolve(String(args["health-log"])))
      ? fs.readFileSync(path.resolve(String(args["health-log"])), "utf8")
      : readLog(["PortifyHealth"])),
    traceLog: () => readLog(["PortifyTrace", "PortifyAsset", "PortifyHealth"]),
    screenshot: () => {
      if (args.shot && fs.existsSync(path.resolve(String(args.shot)))) return fs.readFileSync(path.resolve(String(args.shot)));
      if (!execAdb) return null;
      try {
        return execAdbSync(adbBin, ["-s", deviceSerial, "exec-out", "screencap", "-p"], { maxBuffer: 64 * 1024 * 1024 });
      } catch {
        return null;
      }
    },
  });
  result.sha256 = sha;
  result.lane = lane;
  const failed = result.steps.find((st) => st.status === "fail");
  checks.push({
    id: "verify.scenario",
    status: result.passed ? "pass" : "fail",
    message: result.passed
      ? `Scenario '${result.id}' passed ${result.steps.length}/${result.steps.length} steps (sha256 ${sha.slice(0, 12)}…); gate evidence: ${Object.entries(result.gate_evidence).filter(([, v]) => v).map(([k]) => k).join(", ") || "none"}`
      : `Scenario '${result.id}' failed at step ${failed ? `${failed.index} (${failed.type})` : "?"}: ${failed ? failed.detail : "incomplete"}`,
  });
  return result;
}

function runAndroidDeviceLane({ lane, args, projectDir, plan, checks, required, apkSha, gitCommit }) {
  const isAvd = lane === "avd";
  required.push("verify.adb-device", "verify.adb-package", "verify.adb-alive", "verify.adb-crash-buffer", "verify.adb-exit-info");
  // v3.11.0: 16 KB fail-closed for claimants. A project claiming
  // page_size_16kb (the default) must prove it on a 16 KB runtime; a
  // project that explicitly declines the claim gets an explicit
  // "16 KB runtime unproven" label instead of a silent warn-pass.
  const claims16kb = plan?.packaging?.page_size_16kb !== false;
  if (isAvd && claims16kb) {
    required.push("verify.avd-16kb-page");
  }
  let deviceSerial = null;
  let tortureResults = undefined;
  let deviceGuard = undefined;
  let deviceFingerprint = null;
  let scenarioResult = null;
  let behaviorSummary = null;
  let perfAdapterSummary = null;

  const adbBin = resolveTool("adb");
  if (!adbBin) {
    checks.push({ id: "verify.adb-device", status: "fail", message: "adb not found in PATH or Android SDK platform-tools" });
    return { deviceSerial, tortureResults, deviceFingerprint };
  }

  try {
    const devSel = selectAdbSerial(adbBin, args.serial, isAvd);
    if (!devSel.ok) {
      checks.push({
        id: "verify.adb-device",
        status: isAvd && !args.serial ? "skip" : "fail",
        message: devSel.error,
      });
      return { deviceSerial, tortureResults, deviceFingerprint };
    }

    deviceSerial = devSel.serial;
    const pageSizeStr = execAdbSync(adbBin, ["-s", deviceSerial, "shell", "getconf", "PAGE_SIZE"], {
      maxBuffer: EXEC_MAX_BUFFER,
    })
      .toString()
      .trim();
    const pageSize = Number(pageSizeStr) || 0;
    const note = devSel.note ? ` (${devSel.note})` : "";
    // v3.11.0 device fingerprint: structured provenance for the receipt
    // and per-gate matrix entries (model/SDK/ABI/page/WebView/class).
    deviceFingerprint = collectDeviceFingerprint(
      (adbArgs) => execAdbSync(adbBin, ["-s", deviceSerial, ...adbArgs], { stdio: ["ignore", "pipe", "ignore"], maxBuffer: EXEC_MAX_BUFFER }).toString(),
      { serial: deviceSerial, lane, pageSize }
    );
    checks.push({
      id: "verify.adb-device",
      status: "pass",
      message: `Connected ${isAvd ? "AVD" : "device"} ${deviceSerial}, PAGE_SIZE=${pageSizeStr}${note}; fingerprint class=${deviceFingerprint.device_class} model=${deviceFingerprint.model || "unknown"} sdk=${deviceFingerprint.sdk ?? "unknown"} abi=${deviceFingerprint.abi || "unknown"} webview=${deviceFingerprint.webview_version || "unknown"}`,
    });
    if (!isAvd && pageSize > 0 && pageSize < 16384 && claims16kb) {
      checks.push({
        id: "verify.device-16kb-page",
        status: "warn",
        message: `Physical device runs ${pageSize}-byte pages; this run does not prove 16 KB runtime safety for the page_size_16kb claim`,
        repair_hint: "Re-run BOOT+PERF on a 16 KB-page device or AVD ps16k image to prove the claim.",
      });
    }

    if (isAvd) {
      checks.push({
        id: "verify.avd-16kb-page",
        status: pageSize >= 16384 ? "pass" : claims16kb ? "fail" : "warn",
        message:
          pageSize >= 16384
            ? `AVD kernel confirmed running 16 KB page size (PAGE_SIZE=${pageSize})`
            : claims16kb
              ? `AVD is running ${pageSize || pageSizeStr}-byte pages but the plan claims page_size_16kb; a 16 KB claim cannot stand on a 4 KB AVD (fail-closed, v3.11.0)`
              : `AVD is running ${pageSize || pageSizeStr}-byte pages and the plan declines the 16 KB claim: 16 KB runtime unproven`,
        ...(pageSize < 16384 ? { repair_hint: "Select an Android 15/16/17 google_apis_ps16k arm64-v8a AVD image, or set packaging.page_size_16kb=false with approved constraint relaxation." } : {}),
      });
    }

    const pkg = args.package || plan?.packaging?.package_name;
    if (!pkg) {
      checks.push({ id: "verify.adb-package", status: "fail", message: "Missing --package <pkg> and packaging.package_name in port-plan.json" });
      return { deviceSerial, tortureResults, deviceFingerprint };
    }

    const pmOut = execAdbSync(adbBin, ["-s", deviceSerial, "shell", "pm", "path", pkg], {
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: EXEC_MAX_BUFFER,
    })
      .toString()
      .trim();
    const installApk = args.install === true ? args.apk : args.install;
    if (!pmOut.includes("package:") && !installApk) {
      checks.push({ id: "verify.adb-package", status: "fail", message: `Package '${pkg}' is not installed on ${deviceSerial}` });
      return { deviceSerial, tortureResults, deviceFingerprint };
    }
    if (pmOut.includes("package:")) {
      checks.push({ id: "verify.adb-package", status: "pass", message: `Package '${pkg}' installed (${pmOut.split(/\r?\n/)[0]})` });
    }

    const waitSec = args.wait !== undefined ? Number(args.wait) : 3;
    let launchTimestampMs = 0;

    // Foreground guard (v3.10.0): intrusive actions (launch/force-stop,
    // torture input, screencap, logcat clear) must not disturb a
    // daily-use device while another app is in front. Read-only lane
    // never clears logcat. --force-device bypasses explicitly for
    // dedicated devices/CI and is recorded in the receipt.
    const intrusive = Boolean(args.launch || args.torture || args.capture || args.install || args.smoke || args.tap || args.scenario);
    if (!isAvd && intrusive) {
      required.push("verify.adb-foreground");
      let foreground = null;
      for (const dumpArgs of [["shell", "dumpsys", "window", "windows"], ["shell", "dumpsys", "activity", "activities"]]) {
        try {
          const out = execAdbSync(adbBin, ["-s", deviceSerial, ...dumpArgs], {
            stdio: ["ignore", "pipe", "ignore"],
            maxBuffer: EXEC_MAX_BUFFER,
          }).toString();
          foreground = parseForegroundPackage(out);
          if (foreground) break;
        } catch {}
      }
      const forceDevice = Boolean(args["force-device"]);
      deviceGuard = { foreground_package: foreground, force_device: forceDevice, intrusive_actions: ["launch", "torture", "capture", "install", "smoke", "tap", "scenario"].filter((a) => args[a]) };
      const blocked = !forceDevice && foreground !== pkg && !isLauncherPackage(foreground);
      if (blocked) {
        checks.push({
          id: "verify.adb-foreground",
          status: "warn",
          message: foreground
            ? `Another app is in the foreground (${foreground}); refusing intrusive adb actions (--launch/--torture/--capture/logcat -c) on a device in use. No input was sent.`
            : "Could not determine the foreground app; refusing intrusive adb actions rather than guessing the device is free. No input was sent.",
          repair_hint: "Bring the target app or launcher to the front and re-run as one final batch, or pass --force-device on a dedicated device/CI (recorded in the receipt).",
        });
        return { deviceSerial, tortureResults, deviceGuard, deviceFingerprint };
      }
      checks.push({
        id: "verify.adb-foreground",
        status: "pass",
        message: forceDevice && foreground && foreground !== pkg && !isLauncherPackage(foreground)
          ? `Foreground guard bypassed with --force-device while ${foreground} was in front (recorded; dedicated device/CI only)`
          : `Foreground is ${foreground || "unknown"}; intrusive actions allowed${forceDevice ? " (--force-device)" : ""}`,
      });
    }

    if (installApk) {
      required.push("verify.adb-install");
      const installPath = path.resolve(String(installApk));
      if (!fs.existsSync(installPath)) {
        checks.push({ id: "verify.adb-install", status: "fail", message: `--install APK not found: ${installPath}` });
        return { deviceSerial, tortureResults, deviceGuard, deviceFingerprint };
      }
      try {
        const out = execAdbSync(adbBin, ["-s", deviceSerial, "install", "-r", installPath], {
          stdio: ["ignore", "pipe", "pipe"], maxBuffer: EXEC_MAX_BUFFER,
        }).toString();
        const ok = /Success/i.test(out);
        checks.push({ id: "verify.adb-install", status: ok ? "pass" : "fail", message: ok ? `Installed ${path.basename(installPath)} on ${deviceSerial}` : `adb install did not report Success: ${out.trim().slice(0, 200)}` });
        if (!ok) return { deviceSerial, tortureResults, deviceGuard, deviceFingerprint };
        if (!checks.some((c) => c.id === "verify.adb-package")) {
          checks.push({ id: "verify.adb-package", status: "pass", message: `Package '${pkg}' installed by smoke-boot install step` });
        }
      } catch (e) {
        checks.push({ id: "verify.adb-install", status: "fail", message: `adb install failed: ${e.message}` });
        return { deviceSerial, tortureResults, deviceGuard, deviceFingerprint };
      }
    }

    if (args.launch || args.smoke) {
      try {
        execAdbSync(adbBin, ["-s", deviceSerial, "logcat", "-c"], { stdio: "ignore" });
      } catch {}
      try {
        const devSec = Number(
          execAdbSync(adbBin, ["-s", deviceSerial, "shell", "date", "+%s"], { stdio: ["ignore", "pipe", "ignore"] })
            .toString()
            .trim()
        );
        launchTimestampMs = Number.isFinite(devSec) && devSec > 1e9 ? devSec * 1000 - 2000 : Date.now() - 2000;
      } catch {
        launchTimestampMs = Date.now() - 2000;
      }
      try {
        execAdbSync(adbBin, ["-s", deviceSerial, "shell", "am", "force-stop", pkg], { stdio: "ignore" });
      } catch {}
      try {
        execAdbSync(
          adbBin,
          ["-s", deviceSerial, "shell", "monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1"],
          { stdio: "ignore" }
        );
        checks.push({ id: "verify.adb-launch", status: "pass", message: `Force-stopped and launched '${pkg}'` });
      } catch (e) {
        checks.push({ id: "verify.adb-launch", status: "fail", message: `Launch command failed for '${pkg}': ${e.message}` });
      }
      sleepMs(Math.max(0, waitSec) * 1000);
    }

    // Multi-process discovery (`<pkg>` AND `<pkg>:godot`, `<pkg>:unity`, etc.)
    const procs = findPackageProcesses(adbBin, deviceSerial, pkg);
    if (procs.length === 0) {
      checks.push({
        id: "verify.adb-alive",
        status: "fail",
        message: `No running process found for '${pkg}' (checked base package & '${pkg}:*' subprocesses)`,
      });
    } else {
      checks.push({
        id: "verify.adb-alive",
        status: "pass",
        message: `Process(es) alive: ${procs.map((p) => `${p.name} (PID=${p.pid})`).join(", ")}`,
      });
    }

    // Multi-line crash buffer inspection
    try {
      const crashOut = execAdbSync(adbBin, ["-s", deviceSerial, "logcat", "-b", "crash", "-d"], {
        stdio: ["ignore", "pipe", "ignore"],
        maxBuffer: EXEC_MAX_BUFFER,
      }).toString();
      const hits = inspectCrashBuffer(crashOut, pkg);
      checks.push({
        id: "verify.adb-crash-buffer",
        status: hits.length ? "fail" : "pass",
        message: hits.length
          ? `Detected ${hits.length} crash block(s) for '${pkg}' in logcat crash buffer: ${hits[0]}`
          : `Zero crash blocks for '${pkg}' in logcat -b crash`,
      });
    } catch {
      checks.push({ id: "verify.adb-crash-buffer", status: "skip", message: "Could not read logcat -b crash buffer" });
    }

    // v3.10.1: classify known engine crash patterns from logcat.
    let crashClasses = [];
    let fullLogOut = "";
    try {
      fullLogOut = execAdbSync(adbBin, ["-s", deviceSerial, "logcat", "-d"], {
        stdio: ["ignore", "pipe", "ignore"], maxBuffer: EXEC_MAX_BUFFER,
      }).toString();
      crashClasses = classifyCrashLog(fullLogOut);
    } catch {}
    if (args.smoke) {
      required.push("verify.smoke-boot", "verify.crash-classification");
      const alive = checks.some((c) => c.id === "verify.adb-alive" && c.status === "pass");
      checks.push({
        id: "verify.crash-classification",
        status: crashClasses.length ? "fail" : "pass",
        message: crashClasses.length
          ? crashClasses.map((c) => `${c.id}: ${c.diagnosis}`).join("; ")
          : "No known engine crash pattern in logcat after smoke launch",
        ...(crashClasses.length ? { repair_hint: crashClasses[0].repair_hint } : {}),
      });
      checks.push({
        id: "verify.smoke-boot",
        status: alive && !crashClasses.length ? "pass" : "fail",
        message: alive && !crashClasses.length
          ? `Smoke-boot: '${pkg}' alive after ${waitSec}s, no classified crash (screenshot/logcat captured in receipt checks)`
          : `Smoke-boot failed for '${pkg}': ${crashClasses.length ? crashClasses.map((c) => c.id).join(", ") : "process not alive"}`,
        ...(crashClasses.length ? { repair_hint: crashClasses[0].repair_hint } : {}),
      });
      // Screenshot evidence (best effort; visual judgement stays human).
      try {
        const shot = execAdbSync(adbBin, ["-s", deviceSerial, "exec-out", "screencap", "-p"], { maxBuffer: 64 * 1024 * 1024 });
        checks.push({ id: "verify.smoke-screenshot", status: shot.length > 100 ? "pass" : "warn", message: `Smoke-boot screenshot captured (${shot.length} bytes); VISUAL signoff still needs a human` });
      } catch {
        checks.push({ id: "verify.smoke-screenshot", status: "warn", message: "Smoke-boot screenshot capture failed" });
      }
      // INPUT checkpoints: --tap x,y (repeatable via comma list x,y;x,y)
      if (args.tap) {
        required.push("verify.input-checkpoints");
        const taps = String(args.tap).split(";").map((t) => t.split(",").map(Number)).filter((t) => t.length === 2 && t.every(Number.isFinite));
        let tapOk = taps.length > 0;
        for (const [x, y] of taps) {
          try {
            execAdbSync(adbBin, ["-s", deviceSerial, "shell", "input", "tap", String(x), String(y)], { stdio: "ignore" });
            sleepMs(300);
          } catch { tapOk = false; }
        }
        checks.push({
          id: "verify.input-checkpoints",
          status: tapOk ? "pass" : "fail",
          message: tapOk ? `Sent ${taps.length} tap checkpoint(s); INPUT gate judgement still needs human signoff` : "Tap checkpoint input failed",
        });
      }
    }

    // Android 11+ exit-info inspection
    try {
      const exitOut = execAdbSync(adbBin, ["-s", deviceSerial, "shell", "dumpsys", "activity", "exit-info", pkg], {
        stdio: ["ignore", "pipe", "ignore"],
        maxBuffer: EXEC_MAX_BUFFER,
      }).toString();
      const badExits = inspectExitInfo(exitOut, launchTimestampMs);
      checks.push({
        id: "verify.adb-exit-info",
        status: badExits.length ? "fail" : "pass",
        message: badExits.length
          ? `dumpsys activity exit-info reported ${badExits.length} abnormal exit(s) for '${pkg}': ${badExits[0]}`
          : `dumpsys activity exit-info clean for '${pkg}'`,
      });
    } catch {
      checks.push({ id: "verify.adb-exit-info", status: "skip", message: "Could not query dumpsys activity exit-info" });
    }

    // Aggregate memory across main process & subprocesses (e.g. `:godot`)
    try {
      let totalPssKb = 0;
      const targets = procs.length > 0 ? procs.map((p) => p.name) : [pkg];
      for (const procName of targets) {
        const memOut = execAdbSync(adbBin, ["-s", deviceSerial, "shell", "dumpsys", "meminfo", procName], {
          stdio: ["ignore", "pipe", "ignore"],
          maxBuffer: EXEC_MAX_BUFFER,
        }).toString();
        const pssM = memOut.match(/TOTAL\s+PSS:\s*(\d+)/i) || memOut.match(/TOTAL\s+(\d+)/);
        if (pssM) totalPssKb += Number(pssM[1]);
      }
      checks.push({
        id: "verify.adb-meminfo",
        status: "pass",
        message: totalPssKb > 0 ? `dumpsys meminfo '${pkg}': TOTAL PSS = ${totalPssKb} KB` : `dumpsys meminfo '${pkg}': resident PSS unavailable`,
      });
    } catch {
      checks.push({ id: "verify.adb-meminfo", status: "skip", message: "Could not query dumpsys meminfo" });
    }

    // PortifyHealth heartbeat & Stub Debt Ledger (supports both native tags AND WebView `chromium` console!)
    let healthRaw = "";
    if (args["health-log"]) {
      const hlPath = path.resolve(args["health-log"]);
      if (fs.existsSync(hlPath)) healthRaw = fs.readFileSync(hlPath, "utf8");
    } else {
      try {
        healthRaw = execAdbSync(
          adbBin,
          ["-s", deviceSerial, "logcat", "-d", "-s", "PortifyHealth", "PortifyStub", "PortifyFallback", "chromium"],
          { stdio: ["ignore", "pipe", "ignore"], maxBuffer: EXEC_MAX_BUFFER }
        ).toString();
      } catch {}
    }

    const matrixUpdates = {};
    const bootOk =
      checks.some((c) => c.id === "verify.adb-alive" && c.status === "pass") &&
      checks.some((c) => c.id === "verify.adb-crash-buffer" && c.status === "pass") &&
      checks.some((c) => c.id === "verify.adb-exit-info" && c.status === "pass");
    matrixUpdates.BOOT = {
      status: bootOk ? "pass" : "fail",
      reason: bootOk ? "Process alive, zero crashes, clean exit-info" : "Process missing, crashed, or abnormal exit",
      receipt: `gate-verify-${lane}.json`,
    };

    // v3.6.0 enforce: health + PERF are always evaluated on Android lanes;
    // a missing heartbeat is a failure, not a silent skip.
    const samples = parseHealthLog(healthRaw);
    const healthLane = evaluateHealthLane({
      samples,
      args,
      plan,
      checks,
      required,
      matrixUpdates,
      receiptName: `gate-verify-${lane}.json`,
      perfRequired: true,
      projectDir,
      rawLog: `${healthRaw}\n${fullLogOut}`,
    });
    behaviorSummary = {
      expectations: {
        expects_video: healthLane.expectations.expectsVideo,
        expects_audio: healthLane.expectations.expectsAudio,
        video_min_seconds: healthLane.expectations.videoMinSeconds,
        sources: healthLane.expectations.sources,
        overrides: healthLane.expectations.overrides,
      },
      gate_bypass: healthLane.behavior.bypass,
    };

    // v3.11.0 compat-layer PERF adapter: measured evidence with
    // provenance, or INCOMPLETE when N/A is claimed without one.
    const adapterDecl = plan?.performance?.adapter || null;
    const perfNaReason = typeof plan?.performance?.not_applicable_reason === "string"
      ? plan.performance.not_applicable_reason.trim() : "";
    if (adapterDecl) {
      required.push("health.perf-adapter");
      let evidence = null;
      try {
        if (adapterDecl.kind === "gfxinfo") {
          const out = execAdbSync(adbBin, ["-s", deviceSerial, "shell", "dumpsys", "gfxinfo", pkg, "framestats"], {
            stdio: ["ignore", "pipe", "ignore"], maxBuffer: EXEC_MAX_BUFFER,
          }).toString();
          evidence = parseGfxinfoFramestats(out);
        } else if (adapterDecl.kind === "log-fps") {
          const logPath = path.resolve(projectDir, String(args["perf-log"] || adapterDecl.log_file || ""));
          evidence = parseFpsLog(fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : "");
        }
      } catch (err) {
        evidence = { samples: 0, p99_ms: null, median_ms: null, provenance: `${adapterDecl.kind} adapter failed: ${err.message}` };
      }
      const budget = resolvePerfBudget(PORTIFY_ROOT, plan, { p99MsMax: args["perf-p99-ms"], mode: args["perf-mode"] });
      const evaluated = evaluatePerfAdapter(evidence, { p99MsMax: budget.p99MsMax, minSamples: budget.minSamples });
      checks.push(evaluated.check);
      if (evaluated.gateUpdate) {
        matrixUpdates.PERF = { ...evaluated.gateUpdate, receipt: `gate-verify-${lane}.json` };
      }
      perfAdapterSummary = { kind: adapterDecl.kind, ...evidence };
    } else if (plan?.selected_path === "compat-layer" && perfNaReason) {
      required.push("health.perf-adapter");
      checks.push({
        id: "health.perf-adapter",
        status: "warn",
        message: `compat-layer PERF not_applicable_reason ("${perfNaReason}") without a declared performance.adapter (gfxinfo|log-fps) or health emitter: INCOMPLETE, not a free pass (v3.11.0)`,
        repair_hint: "Declare performance.adapter in port-plan.json or emit PortifyHealth from the shell; N/A alone no longer closes PERF for compat-layer.",
      });
      // Do not let the N/A write a PERF gate that looks resolved.
      delete matrixUpdates.PERF;
      perfAdapterSummary = { kind: null, provenance: "none declared; compat-layer N/A without adapter" };
    }

    const stubDebt = parseStubDebt(healthRaw);
    if (stubDebt.total_stub_calls > 0 || stubDebt.total_fallback_calls > 0) {
      checks.push({
        id: "verify.stub-debt",
        status: "warn",
        message: `Stub Debt Ledger: ${stubDebt.unique_stubs} stub(s) (${stubDebt.total_stub_calls} calls), ${stubDebt.unique_fallbacks} interpreter fallback(s) (${stubDebt.total_fallback_calls} calls)`,
      });
    }

    // Optional Automated Lifecycle Torture Suite (`--torture`)
    if (args.torture && bootOk) {
      required.push("verify.adb-torture-lifecycle");
      const tRes = runAdbLifecycleTorture(adbBin, deviceSerial, pkg, {
        lockCycles: args["lock-cycles"] ?? 3,
      });
      checks.push(...tRes.checks);
      tortureResults = { passed: tRes.passed, lock_cycles: tRes.lock_cycles };
      matrixUpdates.LIFECYCLE = {
        status: tRes.passed ? "pass" : "fail",
        reason: tRes.checks[0]?.message || "",
        receipt: `gate-verify-${lane}.json`,
      };
    }

    if (args.shot || args.capture) {
      required.push("verify.visual-sanity");
      try {
        const pngBuf = args.shot
          ? fs.readFileSync(path.resolve(args.shot))
          : execAdbSync(adbBin, ["-s", deviceSerial, "exec-out", "screencap", "-p"], {
              maxBuffer: 64 * 1024 * 1024,
            });
        const img = decodePng(pngBuf);
        const stats = frameStats(img);
        const cls = classifyFrame(stats, {
          id: args.checkpoint || `${lane}-capture`,
          expects_motion: Boolean(args["expects-motion"]),
        });
        const vStatus = cls.outcome === "pass" ? "pass" : cls.outcome === "review" ? "warn" : "fail";
        checks.push({ id: "verify.visual-sanity", status: vStatus, message: cls.reason });
        matrixUpdates.VISUAL = {
          status: cls.outcome === "pass" ? "pass" : cls.outcome === "fail" ? "fail" : "not_run",
          reason: cls.reason,
          receipt: `gate-verify-${lane}.json`,
        };
      } catch (e) {
        checks.push({ id: "verify.visual-sanity", status: "fail", message: `Visual sanity check failed: ${e.message}` });
        matrixUpdates.VISUAL = { status: "fail", reason: e.message, receipt: `gate-verify-${lane}.json` };
      }
    }

    // v3.11.0 scenario runner: declarative runtime steps with per-step
    // receipt; INPUT/LIFECYCLE/VIDEO/VISUAL evidence comes from asserted
    // behavior, not from input merely sent or a single screenshot.
    if (args.scenario) {
      required.push("verify.scenario");
      scenarioResult = executeScenarioFile({ args, projectDir, plan, checks, pkg, adbBin, deviceSerial, lane });
      if (scenarioResult?.gate_evidence?.input) {
        matrixUpdates.INPUT = { status: "pass", reason: `scenario '${scenarioResult.id}': input followed by asserted state`, receipt: `gate-verify-${lane}.json` };
      }
      if (scenarioResult?.gate_evidence?.lifecycle) {
        matrixUpdates.LIFECYCLE = { status: "pass", reason: `scenario '${scenarioResult.id}': save loaded after force-stop/relaunch`, receipt: `gate-verify-${lane}.json` };
      }
      if (scenarioResult?.gate_evidence?.video) {
        matrixUpdates.VIDEO = { status: "pass", reason: `scenario '${scenarioResult.id}': video_frames advanced over asserted duration`, receipt: `gate-verify-${lane}.json` };
      }
      if (scenarioResult?.gate_evidence?.visual && !matrixUpdates.VISUAL) {
        matrixUpdates.VISUAL = { status: "pass", reason: `scenario '${scenarioResult.id}': asserted frame non-blank`, receipt: `gate-verify-${lane}.json` };
      }
    }

    updateMatrix(projectDir, plan?.game_id || "unknown", matrixUpdates, {
      repoCommit: gitCommit,
      apkSha256: apkSha,
      deviceClass: deviceFingerprint?.device_class || "unknown",
      fingerprintSha256: deviceFingerprint?.fingerprint_sha256 || null,
    });
  } catch (err) {
    checks.push({ id: "verify.adb-device", status: "fail", message: err.message });
  }

  return { deviceSerial, tortureResults, deviceGuard, deviceFingerprint, scenarioResult, behaviorSummary, perfAdapterSummary };
}

function runPcLane({ args, projectDir, plan, checks, required, gitCommit }) {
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

export function cmdVerify(args) {
  const projectDir = path.resolve(args.project || ".");
  const lane = args.lane || "headless";
  if (!VALID_LANES.includes(lane)) {
    console.error(`Unknown verification lane '${lane}'. Valid lanes: ${VALID_LANES.join(", ")}`);
    process.exit(2);
  }

  if (args["perf-mode"] !== undefined && !["enforce", "warn"].includes(args["perf-mode"])) {
    console.error(`Invalid --perf-mode '${args["perf-mode"]}'. Valid modes: enforce, warn (there is no off; declare performance.not_applicable_reason in port-plan.json to opt out).`);
    process.exit(2);
  }
  if (args["perf-p99-ms"] !== undefined && !(Number(args["perf-p99-ms"]) > 0)) {
    console.error(`Invalid --perf-p99-ms '${args["perf-p99-ms"]}': expected a positive number of milliseconds.`);
    process.exit(2);
  }

  const emulatorAdapter = args["ref-emu"] ? String(args["ref-emu"]).toLowerCase() : null;

  const { checks, plan } = validateProjectContracts(PORTIFY_ROOT, projectDir);
  const required = ["schema.port-plan", "schema.port-profile", "schema.controls"];
  // v3.10.0: shared localization gate in every lane; recomputed from the
  // current localization.json, never from a stale gate-loc receipt.
  const locGate = evaluateLocalizationGate({ projectDir, plan, portifyRoot: PORTIFY_ROOT });
  checks.push(...locGate.checks);
  required.push(...locGate.required);
  if (args["require-verified-hooks"]) {
    required.push("controls.hook-verification");
  }
  const apkPath = args.apk ? path.resolve(args.apk) : null;
  const apkSha = apkPath && fs.existsSync(apkPath) ? sha256File(apkPath) : null;
  const gitInfo = getGitInfo(projectDir);
  let deviceSerial = null;
  let tortureResults = undefined;
  let deviceGuard = undefined;
  let deviceFingerprint = null;
  let scenarioResult = null;
  let behaviorSummary = null;
  let perfAdapterSummary = null;

  if (lane === "headless") {
    const isAndroidTarget = plan && (plan.target_platform === "android-arm64" || plan.target_platform === "android-armv7-legacy");
    const isLegacy32 = plan && plan.target_platform === "android-armv7-legacy";
    const minSdk = plan?.packaging?.min_sdk ?? 26;

    // v3.0.0 source_identity manifest check (strict dump pinning)
    if (plan?.source_identity) {
      const si = plan.source_identity;
      const siErrs = [];
      if (si.expected_hashes) {
        for (const [algo, val] of Object.entries(si.expected_hashes)) {
          if (algo === "sha256" && !/^[0-9a-f]{64}$/i.test(val)) siErrs.push(`sha256 '${val}' malformed`);
          if (algo === "sha1" && !/^[0-9a-f]{40}$/i.test(val)) siErrs.push(`sha1 '${val}' malformed`);
          if (algo === "crc32" && !/^[0-9a-f]{8}$/i.test(val)) siErrs.push(`crc32 '${val}' malformed`);
        }
      }
      checks.push({
        id: "verify.source-identity",
        status: siErrs.length ? "fail" : "pass",
        message: siErrs.length
          ? `Invalid source_identity hashes: ${siErrs.join("; ")}`
          : `source_identity declared (title_id=${si.title_id || "-"}, region=${si.region || "-"}, revision=${si.revision || "-"})`,
      });
    }

    // v3.0.0 ARM32-only libs gate already handled above with required.push("verify.arm32-only-libs")

    // 1. Original APK branding check
    if (isAndroidTarget) {
      required.push("verify.apk-branding");
      const appName = (plan.packaging?.app_name || "").trim();
      const iconSource = (plan.packaging?.icon_source || "").trim();
      if (!appName || GENERIC_APP_NAMES.has(appName.toLowerCase())) {
        checks.push({
          id: "verify.apk-branding",
          status: "fail",
          message: `packaging.app_name ('${appName || "missing"}') must be the original game title, not a generic placeholder`,
        });
      } else if (!iconSource) {
        checks.push({
          id: "verify.apk-branding",
          status: "warn",
          message: `packaging.app_name='${appName}' set, but packaging.icon_source is missing (APK must use original game icon)`,
        });
      } else {
        checks.push({
          id: "verify.apk-branding",
          status: "pass",
          message: `Original APK branding configured: app_name='${appName}', icon_source='${iconSource}'`,
        });
      }
    }

    if (isLegacy32) {
      checks.push({
        id: "verify.legacy-armv7-relaxation",
        status: "warn",
        message: "Target is android-armv7-legacy (32-bit, 4 KB page size). Incompatible with 64-bit-only and 16 KB-only devices.",
      });
    }

    // 2. Strict clean-shell commercial asset check
    let apkEntries = null;
    if (apkPath && fs.existsSync(apkPath)) {
      try {
        apkEntries = listZipEntries(apkPath);
      } catch (err) {
        checks.push({ id: "verify.apk-zip-parse", status: "fail", message: `Invalid APK/ZIP structure: ${err.message}` });
      }
    }

    // v3.10.1: container-index verification, required for Android
    // headless. Bundled mode no longer skips APK contents, and headless
    // without the final APK is INCOMPLETE, never PASSED without artifact.
    if (isAndroidTarget) {
      required.push("verify.container-index");
      if (!apkPath || !fs.existsSync(apkPath)) {
        checks.push({
          id: "verify.container-index",
          status: "warn",
          message: "No --apk supplied: headless cannot verify the final artifact's container index, so the verdict is INCOMPLETE (boot also untested)",
          repair_hint: "Pass --apk <final.apk>; two field ports passed headless without artifact checks and force-closed on device.",
        });
      } else {
        const ci = inspectContainerIndex(apkPath, { plan, deep: Boolean(args.deep) });
        checks.push({
          id: "verify.container-index",
          status: ci.status,
          message: ci.summary,
          ...(ci.repair_hint ? { repair_hint: ci.repair_hint } : {}),
        });
      }
    }

    // v3.0.0 ARM32-only libs detection: armeabi-v7a present without arm64-v8a on an arm64 target
    if (apkEntries && plan?.target_platform === "android-arm64") {
      const hasV7a = apkEntries.some((e) => /^lib\/armeabi-v7a\/.+\.so$/i.test(e.name));
      const hasV8a = apkEntries.some((e) => /^lib\/arm64-v8a\/.+\.so$/i.test(e.name));
      if (hasV7a && !hasV8a) {
        required.push("verify.arm32-only-libs");
        checks.push({
          id: "verify.arm32-only-libs",
          status: "fail",
          message: "APK contains only armeabi-v7a native libs (no arm64-v8a) — installs fail on Snapdragon 8 Elite and other ARM32-dropped SoCs.",
          repair_hint: "Recompile native code ARM32→ARM64 via static-recomp, or target android-armv7-legacy for legacy 32-bit devices only.",
        });
      } else if (hasV7a && hasV8a) {
        checks.push({ id: "verify.arm32-only-libs", status: "pass", message: "APK ships both armeabi-v7a and arm64-v8a native libs" });
      }
    }

    // v3.11.0: dex-only shell marker. No native libs at all means arm64
    // native runtime was never exercised; label it instead of letting a
    // dex-only APK look arm64-proven. Warn only: WebView shells are a
    // legitimate shape, the label is the honesty.
    if (apkEntries && plan?.target_platform === "android-arm64") {
      const nativeLibs = apkEntries.filter((e) => /^lib\/.+\.so$/i.test(e.name));
      const arm64Libs = nativeLibs.filter((e) => /^lib\/arm64-v8a\/.+\.so$/i.test(e.name));
      checks.push({
        id: "verify.arm64-runtime",
        status: arm64Libs.length > 0 ? "pass" : "warn",
        message: arm64Libs.length > 0
          ? `APK ships ${arm64Libs.length} arm64-v8a native lib(s); arm64 runtime still requires a device/AVD lane to prove loading`
          : nativeLibs.length === 0
            ? "dex-only: arm64 native runtime untested (APK ships no .so; WebView/dex shell only)"
            : "APK ships native libs but none for arm64-v8a: arm64 native runtime untested",
      });
    }

    // v3.0.0 recomp-progress.json validation (if present in project)
    const rpPath = path.join(projectDir, "recomp-progress.json");
    if (fs.existsSync(rpPath)) {
      const rpRes = readJsonSafe(rpPath);
      if (rpRes.ok) {
        const p = rpRes.data;
        const rpErrs = [];
        const total = Number(p.total_functions || 0);
        const rec = Number(p.recompiled_functions || 0);
        const ver = Number(p.verified_functions || 0);
        const fb = Number(p.fallback_functions || 0);
        if (rec + fb > total) rpErrs.push(`recompiled(${rec})+fallback(${fb}) > total(${total})`);
        if (ver > rec) rpErrs.push(`verified(${ver}) > recompiled(${rec})`);
        checks.push({
          id: "verify.recomp-progress",
          status: rpErrs.length ? "fail" : "pass",
          message: rpErrs.length
            ? `recomp-progress.json inconsistent: ${rpErrs.join("; ")}`
            : `recomp-progress.json consistent (${rec}/${total} recompiled, ${ver} verified, ${fb} fallback)`,
        });
      } else {
        checks.push({ id: "verify.recomp-progress", status: "fail", message: `Invalid recomp-progress.json: ${rpRes.error}` });
      }
    }

    if (plan && plan.packaging && plan.packaging.mode === "decoupled-shell") {
      required.push("verify.clean-shell-assets");
      const shellDir = args["shell-dir"]
        ? path.resolve(args["shell-dir"])
        : plan.packaging.shell_dir
        ? path.resolve(projectDir, plan.packaging.shell_dir)
        : projectDir;

      if (!fs.existsSync(shellDir) || !fs.statSync(shellDir).isDirectory()) {
        checks.push({
          id: "verify.clean-shell-assets",
          status: "fail",
          message: `Shell directory does not exist: ${shellDir}`,
          repair_hint: "Check --shell-dir or port-plan.json -> packaging.shell_dir for typos.",
        });
      } else {
        const files = walkFiles(shellDir, Infinity, 0, [], CLEAN_SHELL_IGNORED_DIRS);
        const forbidden = [];
        for (const f of files) {
          const rel = path.relative(shellDir, f).replace(/\\/g, "/");
          if (COMMERCIAL_ASSET_REGEX.test(f)) {
            forbidden.push(rel);
          } else if (GENERIC_BINARY_EXT_REGEX.test(f)) {
            const magic = detectCommercialBinaryMagic(f);
            if (magic) forbidden.push(`${rel} [${magic}]`);
          }
        }
        checks.push({
          id: "verify.clean-shell-assets",
          status: forbidden.length ? "fail" : "pass",
          message: forbidden.length
            ? `Commercial/binary game files found in shell dir (${shellDir}): ${forbidden.slice(0, 10).join(", ")}`
            : `Zero commercial/binary game archives bundled in shell dir (${path.relative(projectDir, shellDir) || "."})`,
          ...(forbidden.length ? { repair_hint: "Remove commercial ROMs/ISOs/archives from the decoupled-shell directory." } : {}),
        });

        // PortMaster ethical DRM compliance gate: block Steam emulators / DRM-bypass tools
        const drmTools = detectSteamEmulatorArtifacts(files.map((f) => path.relative(shellDir, f).replace(/\\/g, "/")));
        if (drmTools.length > 0) {
          required.push("verify.clean-drm-compliance");
          checks.push({
            id: "verify.clean-drm-compliance",
            status: "fail",
            message: `Forbidden DRM-bypass / Steam-emulator tooling detected in shell dir: ${drmTools.join(", ")}`,
            repair_hint: "Remove Steam emulator / DRM-stripping tools; use compliant offline-Steam stubs (SteamAPI_Init=false) or DRM-free SKU.",
          });
        }

        // PortMaster linux-arm64 packaging hygiene gate (LF endings, zero symlinks, <90MB, licenses)
        if (plan.target_platform === "linux-arm64") {
          const pmChecks = auditLinuxArm64PortMasterShell(shellDir);
          for (const pc of pmChecks) {
            if (pc.status === "fail" || pc.id === "verify.linux-arm64-symlinks" || pc.id === "verify.linux-arm64-lf-scripts") {
              required.push(pc.id);
            }
            checks.push(pc);
          }
        }
      }

      if (apkPath && fs.existsSync(apkPath)) {
        required.push("verify.clean-shell-apk-entries");
        if (!apkEntries) {
          checks.push({ id: "verify.clean-shell-apk-entries", status: "fail", message: "Could not inspect APK ZIP entries" });
        } else {
          const badApk = apkEntries.filter((e) => COMMERCIAL_ASSET_REGEX.test(e.name)).map((e) => e.name);
          checks.push({
            id: "verify.clean-shell-apk-entries",
            status: badApk.length ? "fail" : "pass",
            message: badApk.length
              ? `Commercial game files found inside decoupled-shell APK: ${badApk.slice(0, 8).join(", ")}`
              : `Inspected ${apkEntries.length} APK ZIP entries — zero commercial game archives leaked`,
          });
        }
      }
    }

    // 3. Pure-Node ELF64/ELF32 16 KB LOAD alignment, TEXTREL & Android 10 statx inspection (+ llvm-objdump cross-check)
    let soFiles = [];
    let tempSoDir = null;
    if (args["so-dir"]) {
      soFiles = walkFiles(path.resolve(args["so-dir"]), 4, 0, [], CLEAN_SHELL_IGNORED_DIRS).filter((f) => f.endsWith(".so"));
    } else if (apkPath && fs.existsSync(apkPath) && apkEntries) {
      try {
        tempSoDir = fs.mkdtempSync(path.join(os.tmpdir(), "portify-so-"));
        const abiPattern = isLegacy32 ? /^lib\/armeabi-v7a\/.+\.so$/i : /^lib\/arm64-v8a\/.+\.so$/i;
        soFiles = extractZipEntries(apkPath, (e) => abiPattern.test(e.name), tempSoDir);
      } catch (err) {
        checks.push({ id: "verify.16kb-elf", status: "fail", message: `Failed to auto-extract .so from APK: ${err.message}` });
      }
    }

    if (args["so-dir"] || apkPath) {
      if (!isLegacy32) required.push("verify.16kb-elf");
      if (soFiles.length === 0) {
        checks.push({
          id: "verify.16kb-elf",
          status: isLegacy32 ? "skip" : "warn",
          message: apkPath
            ? `No native .so found inside ${path.basename(apkPath)} (pure Dalvik/DEX/WebView APK or missing arm64 native libs)`
            : `No .so files found in ${args["so-dir"]}`,
        });
      } else {
        const unaligned = [];
        const textrelLibs = [];
        const statxLibs = [];
        const objdumpBin = resolveTool("llvm-objdump");

        for (const so of soFiles) {
          const elf = inspectElfFile(so);
          const base = path.basename(so);
          if (!elf.valid) {
            unaligned.push(`${base} (${elf.error})`);
            continue;
          }
          if (!elf.aligned16Kb) {
            const reason = !elf.congruent16Kb
              ? `non-16KB congruent p_vaddr/p_offset`
              : `align=0x${elf.minLoadAlign.toString(16)}`;
            unaligned.push(`${base} (${reason})`);
          }
          if (elf.hasTextrel) textrelLibs.push(base);
          if (elf.importsStatx && minSdk <= 29) statxLibs.push(base);

          // Optional secondary check with NDK llvm-objdump when installed on host
          if (objdumpBin && elf.aligned16Kb) {
            try {
              const out = execToolSync(objdumpBin, ["-p", so], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: EXEC_MAX_BUFFER }).toString();
              const loads = out.split(/\r?\n/).filter((l) => l.includes("LOAD"));
              if (loads.length === 0 || loads.some((l) => !/2\*\*(14|15|16)\b/.test(l))) {
                unaligned.push(`${base} (llvm-objdump <2**14)`);
              }
            } catch {}
          }
        }

        checks.push({
          id: "verify.16kb-elf",
          status: unaligned.length ? (isLegacy32 ? "warn" : "fail") : "pass",
          message: unaligned.length
            ? `ELF PT_LOAD alignment < 16 KB (0x4000): ${unaligned.join(", ")}`
            : `All ${soFiles.length} .so libraries aligned to >= 16 KB (pure-Node ELF${objdumpBin ? " + llvm-objdump" : ""})`,
          ...(unaligned.length ? { repair_hint: "Recompile all native .so libraries with NDK r28+ or -Wl,-z,max-page-size=16384." } : {}),
        });

        required.push("verify.elf-hardening");
        const hardenErrs = [];
        if (textrelLibs.length) hardenErrs.push(`TEXTREL relocations banned on Android API 23+: ${textrelLibs.join(", ")}`);
        if (statxLibs.length) hardenErrs.push(`imports statx() in .dynsym with min_sdk=${minSdk} (Android 10 SIGSYS): ${statxLibs.join(", ")}`);
        checks.push({
          id: "verify.elf-hardening",
          status: hardenErrs.length ? "fail" : "pass",
          message: hardenErrs.length
            ? hardenErrs.join(" | ")
            : `All ${soFiles.length} .so libraries clean of DT_TEXTREL and forbidden seccomp symbols`,
          ...(hardenErrs.length ? { repair_hint: "Compile all native libraries with -fPIC and -DBOOST_FILESYSTEM_DISABLE_STATX (when min_sdk <= 29)." } : {}),
        });

        // v2.0.0 PortMaster-inspired ELF DT_NEEDED dependency closure, versioned SONAME & host-library anti-poisoning gate
        const depAudit = auditElfDependencyClosure(soFiles, plan?.target_platform || "android-arm64");
        required.push("verify.elf-dependency-closure");
        checks.push({
          id: "verify.elf-dependency-closure",
          status: depAudit.missingDeps.length ? "fail" : "pass",
          message: depAudit.missingDeps.length
            ? `Unresolved ELF DT_NEEDED dependencies: ${depAudit.missingDeps.slice(0, 8).map((d) => `${d.file} -> ${d.needed}`).join(", ")}`
            : `All ELF DT_NEEDED dependencies resolved cleanly across ${depAudit.inspectedCount} library(ies) + target OS public ABI`,
          ...(depAudit.missingDeps.length
            ? { repair_hint: "Bundle missing arm64 .so (e.g. libc++_shared.so) or statically link non-system dependencies." }
            : {}),
        });
        if (depAudit.versionedSonames.length > 0) {
          required.push("verify.elf-versioned-soname");
          checks.push({
            id: "verify.elf-versioned-soname",
            status: "fail",
            message: `Android-incompatible versioned SONAME(s) in DT_NEEDED: ${depAudit.versionedSonames.slice(0, 6).map((d) => `${d.file} -> ${d.needed}`).join(", ")}`,
            repair_hint: "Strip version suffixes (e.g. patchelf --replace-needed libfoo.so.1 libfoo.so) because Android PackageManager drops .so.<N> files.",
          });
        }
        if (depAudit.poisonedLibs.length > 0) {
          required.push("verify.elf-host-poisoning");
          checks.push({
            id: "verify.elf-host-poisoning",
            status: "fail",
            message: `Host-managed system/GPU libraries bundled in package: ${depAudit.poisonedLibs.map((p) => `${p.file} (${p.reason})`).join("; ")}`,
            repair_hint: "Remove host-owned GPU/libc/SDL libraries from the package; link dynamically against target OS/CFW libraries.",
          });
        }
      }
    } else {
      checks.push({
        id: "verify.16kb-elf",
        status: "skip",
        message: "Pass --so-dir <dir> or --apk <file.apk> to run pure-Node ELF 16 KB / TEXTREL / statx check",
      });
    }
    if (tempSoDir) fs.rmSync(tempSoDir, { recursive: true, force: true });

    // 4. APK 16 KB ZIP offset alignment, apksigner verify & aapt2 binary branding
    if (apkPath) {
      if (!isLegacy32) required.push("verify.16kb-apk");
      const zipalignBin = resolveTool("zipalign");
      const allArm64Sos = (apkEntries || []).filter((e) => /^lib\/arm64-v8a\/.+\.so$/i.test(e.name));
      const compressedSos = allArm64Sos.filter((e) => e.method !== 0).map((e) => e.name);
      const storedSos = allArm64Sos.filter((e) => e.method === 0);
      const badZipOffsets = storedSos.filter((e) => e.dataOffset < 0 || e.dataOffset % 16384 !== 0).map((e) => e.name);

      if (compressedSos.length > 0 && !isLegacy32) {
        checks.push({
          id: "verify.16kb-apk",
          status: "fail",
          message: `arm64-v8a .so entries are DEFLATE-compressed inside APK (fails mmap/install on Android 15+ with extractNativeLibs=false): ${compressedSos.slice(0, 6).join(", ")}`,
          repair_hint: "Set jniLibs.useLegacyPackaging = false (store .so uncompressed) and run `zipalign -P 16 -f 4` before signing.",
        });
      } else if (zipalignBin) {
        try {
          execToolSync(zipalignBin, ["-v", "-c", "-P", "16", "4", apkPath], { stdio: "pipe", maxBuffer: EXEC_MAX_BUFFER });
          checks.push({
            id: "verify.16kb-apk",
            status: badZipOffsets.length ? "fail" : "pass",
            message: badZipOffsets.length
              ? `Uncompressed .so inside APK not aligned to 16 KB ZIP offset: ${badZipOffsets.join(", ")}`
              : `zipalign -P 16 & ZIP .so 16 KB page offsets verified for ${path.basename(apkPath)}`,
          });
        } catch {
          checks.push({
            id: "verify.16kb-apk",
            status: isLegacy32 ? "warn" : "fail",
            message: `zipalign -P 16 failed for ${path.basename(apkPath)}`,
            repair_hint: "Run `zipalign -P 16 -f 4 input.apk aligned.apk` before `apksigner sign`.",
          });
        }
      } else if (apkEntries) {
        if (badZipOffsets.length > 0) {
          checks.push({
            id: "verify.16kb-apk",
            status: isLegacy32 ? "warn" : "fail",
            message: `Pure-Node ZIP check found uncompressed .so misaligned to 16 KB boundary: ${badZipOffsets.join(", ")}`,
            repair_hint: "Align uncompressed native libraries to 16384-byte boundaries using `zipalign -P 16 4`.",
          });
        } else if (storedSos.length > 0) {
          checks.push({
            id: "verify.16kb-apk",
            status: "pass",
            message: `Pure-Node ZIP check verified ${storedSos.length} uncompressed arm64 .so entry/entries aligned to 16 KB boundaries`,
          });
        } else {
          checks.push({
            id: "verify.16kb-apk",
            status: "skip",
            message: "zipalign not found in PATH/SDK and APK contains 0 uncompressed arm64 .so entries to verify directly",
          });
        }
      }

      // APK Signature check when apksigner is available. On Windows the SDK
      // ships apksigner as apksigner.bat; execToolSync routes .bat/.cmd shims
      // through the shell (direct spawn throws since Node 18.20).
      const apksignerBin = resolveTool("apksigner");
      if (apksignerBin) {
        try {
          execToolSync(apksignerBin, ["verify", "--verbose", apkPath], { stdio: "pipe", maxBuffer: EXEC_MAX_BUFFER });
          checks.push({ id: "verify.apk-signature", status: "pass", message: `APK v2/v3 signature verified (${path.basename(apksignerBin)})` });
        } catch {
          checks.push({
            id: "verify.apk-signature",
            status: "fail",
            message: `APK signature verification failed for ${path.basename(apkPath)}`,
            repair_hint: "Sign the zipaligned APK with your backed-up release keystore via `apksigner sign`.",
          });
        }
      }

      const aapt2Bin = resolveTool("aapt2");
      if (!aapt2Bin) {
        checks.push({ id: "verify.apk-binary-branding", status: "skip", message: "aapt2 not found in PATH or Android SDK build-tools" });
      } else {
        required.push("verify.apk-binary-branding");
        try {
          const badging = execToolSync(aapt2Bin, ["dump", "badging", apkPath], {
            stdio: ["ignore", "pipe", "pipe"],
            maxBuffer: EXEC_MAX_BUFFER,
          }).toString();
          const labelM = badging.match(/application-label:'([^']+)'/);
          const iconM = badging.match(/application-icon-\d+:'([^']+)'/) || badging.match(/icon='([^']+)'/);
          const apkLabel = labelM ? labelM[1] : "";
          const apkIcon = iconM ? iconM[1] : "";
          if (!apkLabel || GENERIC_APP_NAMES.has(apkLabel.toLowerCase())) {
            checks.push({
              id: "verify.apk-binary-branding",
              status: "fail",
              message: `APK embedded label ('${apkLabel || "missing"}') is generic; must match original game title`,
            });
          } else if (!apkIcon) {
            checks.push({
              id: "verify.apk-binary-branding",
              status: "warn",
              message: `APK embedded label='${apkLabel}', but no application-icon entry detected`,
            });
          } else {
            checks.push({
              id: "verify.apk-binary-branding",
              status: "pass",
              message: `APK binary branding verified via aapt2: label='${apkLabel}', icon='${apkIcon}'`,
            });
          }
        } catch (err) {
          checks.push({ id: "verify.apk-binary-branding", status: "fail", message: `aapt2 dump badging failed: ${err.message}` });
        }
      }
    } else {
      checks.push({ id: "verify.16kb-apk", status: "skip", message: "Pass --apk <file.apk> to verify 16 KB APK alignment, signature & aapt2 branding" });
    }
  } else if (lane === "adb" || lane === "avd") {
    const adbRes = runAndroidDeviceLane({
      lane,
      args,
      projectDir,
      plan,
      checks,
      required,
      apkSha,
      gitCommit: gitInfo.commit,
    });
    deviceSerial = adbRes.deviceSerial;
    tortureResults = adbRes.tortureResults;
    deviceGuard = adbRes.deviceGuard;
    deviceFingerprint = adbRes.deviceFingerprint || null;
    scenarioResult = adbRes.scenarioResult || null;
    behaviorSummary = adbRes.behaviorSummary || null;
    perfAdapterSummary = adbRes.perfAdapterSummary || null;
  } else if (lane === "pc") {
    runPcLane({ args, projectDir, plan, checks, required, gitCommit: gitInfo.commit });
  } else if (lane === "parity") {
    required.push("verify.parity-block-ssim");
    const refShot = args["ref-shot"] ? path.resolve(args["ref-shot"]) : null;
    const portShot = args["port-shot"] ? path.resolve(args["port-shot"]) : null;
    if (!refShot || !portShot || !fs.existsSync(refShot) || !fs.existsSync(portShot)) {
      checks.push({
        id: "verify.parity-block-ssim",
        status: "skip",
        message: "Pass --ref-shot <ref.png> and --port-shot <port.png> to run 16x9 block-grid SSIM parity (returns INCOMPLETE without reference)",
      });
    } else {
      try {
        const refImg = decodePng(fs.readFileSync(refShot));
        const portImg = decodePng(fs.readFileSync(portShot));
        const outDiff = args["out-diff"] ? path.resolve(args["out-diff"]) : null;
        const cpRes = readJsonSafe(path.join(projectDir, "checkpoints.json"));
        const cp = cpRes.ok && args.checkpoint ? (cpRes.data.checkpoints || []).find((c) => c.id === args.checkpoint) : null;
        const pRes = blockGridParity(refImg, portImg, {
          gridCols: Number(args.cols || 16),
          gridRows: Number(args.rows || 9),
          masks: cp?.masks || [],
          refCrop: cp?.ref_crop || null,
          portCrop: cp?.port_crop || cp?.crop || cpRes.data?.default_crop || null,
          autoCropBars: Boolean(args["auto-crop-bars"] || cp?.auto_crop_bars),
          minMeanSsim: args["min-mean-ssim"] !== undefined ? Number(args["min-mean-ssim"]) : 0.85,
          minBlockSsim: args["min-block-ssim"] !== undefined ? Number(args["min-block-ssim"]) : 0.75,
          generateDiff: Boolean(outDiff),
        });
        if (outDiff && pRes.diff_png) {
          fs.mkdirSync(path.dirname(outDiff), { recursive: true });
          fs.writeFileSync(outDiff, pRes.diff_png);
        }
        checks.push({
          id: "verify.parity-block-ssim",
          status: pRes.passed ? "pass" : "fail",
          message: pRes.aspect_mismatch
            ? pRes.error
            : `Block-grid (${pRes.grid}, compared=${pRes.dimensions.compared}${pRes.resampled ? " resampled" : ""}) SSIM: mean=${pRes.mean_ssim}, worst_block=(${pRes.worst_block.row},${pRes.worst_block.col})=${pRes.worst_block.ssim}, failed_blocks=${pRes.failed_blocks_count}`,
          ...(pRes.aspect_mismatch
            ? { repair_hint: "Add port_crop in checkpoints.json to exclude status bars/letterboxes, or pass --auto-crop-bars." }
            : {}),
        });
        updateMatrix(
          projectDir,
          plan?.game_id || "unknown",
          {
            PARITY: {
              status: pRes.passed ? "pass" : "fail",
              reason: pRes.aspect_mismatch ? pRes.error : `mean_ssim=${pRes.mean_ssim}, worst_block=${pRes.worst_block.ssim}`,
              receipt: "gate-verify-parity.json",
            },
          },
          { repoCommit: gitInfo.commit, apkSha256: apkSha, deviceClass: "headless" }
        );
      } catch (err) {
        checks.push({ id: "verify.parity-block-ssim", status: "fail", message: `Parity comparison failed: ${err.message}` });
      }
    }
  }

  if (lane === "headless" && args.scenario) {
    // Headless scenario: local steps only (asset transport against the
    // import result, schema/hash-lock). Device steps fail by name;
    // nothing here proves boot.
    required.push("verify.scenario");
    scenarioResult = executeScenarioFile({ args, projectDir, plan, checks, pkg: plan?.packaging?.package_name, adbBin: null, deviceSerial: null, lane });
  }

  if (lane === "headless" && args["require-perf"]) {
    let healthRaw = "";
    if (args["health-log"] && fs.existsSync(path.resolve(args["health-log"]))) {
      healthRaw = fs.readFileSync(path.resolve(args["health-log"]), "utf8");
    }
    const matrixUpdates = {};
    evaluateHealthLane({
      samples: parseHealthLog(healthRaw),
      args,
      plan,
      checks,
      required,
      matrixUpdates,
      receiptName: "gate-verify-headless.json",
      perfRequired: true,
      projectDir,
      rawLog: healthRaw,
    });
    if (Object.keys(matrixUpdates).length > 0) {
      updateMatrix(projectDir, plan?.game_id || "unknown", matrixUpdates, { repoCommit: gitInfo.commit, apkSha256: apkSha, deviceClass: "headless" });
    }
  }

  // Bifrost device report (v3.8.0): required device evidence when supplied.
  // Synthetic fixtures, stub-advertising reports, and GPU mismatches against
  // --expect-gpu are refused as evidence. This never substitutes for the
  // health/PERF gates above; missing frame_p99_ms still fails.
  let bifrostSummary = null;
  if (args["bifrost-report"] !== undefined) {
    required.push("verify.bifrost-report");
    if (args["bifrost-report"] === true) {
      checks.push({
        id: "verify.bifrost-report",
        status: "fail",
        message: "--bifrost-report needs a file path: portify verify --bifrost-report <device-report.json>",
      });
    } else {
      const loaded = loadBifrostReport(path.resolve(String(args["bifrost-report"])));
      if (!loaded.ok) {
        checks.push({
          id: "verify.bifrost-report",
          status: "fail",
          message: `Bifrost device report refused as evidence: ${loaded.errors.join("; ")}`,
          repair_hint: "Capture a schema-v1 report on the target device with Bifrost (bifrost_bench --probe-json).",
        });
      } else {
        bifrostSummary = loaded.summary;
        const refusals = [];
        if (bifrostSummary.synthetic) {
          refusals.push("report is synthetic (fixture, not captured from hardware) and cannot serve as device evidence");
        }
        if (bifrostSummary.stub_advertised.length > 0) {
          refusals.push(
            `report advertises stub-class feature(s) ${bifrostSummary.stub_advertised.join(", ")} stock does not provide (compat mode or bad report); stub advertising is not evidence`
          );
        }
        if (args["expect-gpu"] !== undefined) {
          const expected = String(args["expect-gpu"]).toLowerCase();
          if (!bifrostSummary.gpu_name.toLowerCase().includes(expected)) {
            refusals.push(`GPU mismatch: expected '${args["expect-gpu"]}' but report is from '${bifrostSummary.gpu_name}'`);
          }
        }
        const failedMicro = bifrostSummary.micro_tests.failed + bifrostSummary.micro_tests.crashed + bifrostSummary.micro_tests.timeout;
        if (failedMicro > 0) {
          refusals.push(`Bifrost micro-tests not clean on ${bifrostSummary.gpu_name}: ${JSON.stringify(bifrostSummary.micro_tests)}`);
        }
        checks.push({
          id: "verify.bifrost-report",
          status: refusals.length ? "fail" : "pass",
          message: refusals.length
            ? `Bifrost device evidence refused: ${refusals.join("; ")}`
            : `Bifrost device evidence accepted: ${describeBifrostSummary(bifrostSummary)}`,
          ...(refusals.length
            ? { repair_hint: "Re-capture the report on the actual target device in honest mode, or drop --bifrost-report." }
            : {}),
        });
      }
    }
  }

  const evidence = evidenceChecks(projectDir, {
    requiredIds: parseRequiredEvidence(args),
    artifactPath: args["evidence-artifact"] ? path.resolve(String(args["evidence-artifact"])) : null,
    requireSigned: Boolean(args["require-signed"]),
  });
  checks.push(...evidence.checks);
  required.push(...evidence.requiredChecks);

  const result = overall(required, checks);
  // v3.10.1: explicit boot status. Headless PASSED is never presented
  // as boot-proven; only a device-lane receipt for the same APK sha
  // with alive+crash checks passing counts as tested.
  let boot = "untested";
  if (lane === "adb" || lane === "avd") {
    boot = checks.some((c) => c.id === "verify.adb-alive" && c.status === "pass") &&
      checks.some((c) => c.id === "verify.adb-crash-buffer" && c.status === "pass")
      ? "tested" : "failed";
  } else if (lane === "headless" && apkSha) {
    for (const f of ["gate-verify-adb.json", "gate-verify-avd.json"]) {
      try {
        const prev = JSON.parse(fs.readFileSync(path.join(projectDir, "receipts", f), "utf8"));
        if (prev.apk_sha256 === apkSha && prev.boot === "tested") boot = "tested";
      } catch {}
    }
  }
  const { outPath, receipt } = writeReceipt(projectDir, `gate-verify-${lane}.json`, {
    command: "verify",
    lane,
    timestamp: new Date().toISOString(),
    apk_sha256: apkSha,
    boot,
    device_serial: deviceSerial,
    ...(deviceFingerprint ? { device_fingerprint: deviceFingerprint, device_class: deviceFingerprint.device_class } : {}),
    ...(bifrostSummary ? { bifrost_report: bifrostSummary } : {}),
    evidence_summary: evidence.summary,
    ...(tortureResults ? { torture_results: tortureResults } : {}),
    ...(deviceGuard ? { device_guard: deviceGuard } : {}),
    ...(scenarioResult ? { scenario: scenarioResult } : {}),
    ...(behaviorSummary ? { behavior: behaviorSummary } : {}),
    ...(perfAdapterSummary ? { perf_adapter: perfAdapterSummary } : {}),
    result,
    passed: result === "PASSED",
    required_checks: required,
    checks,
    artifacts: apkPath ? [apkPath] : [],
  });

  printSummary(`verify (${lane})`, receipt, outPath);
  process.exitCode = exitCodeForResult(result);
}
