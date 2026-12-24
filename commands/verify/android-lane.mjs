/** `portify verify` android-lane (split from commands/verify.mjs in v3.11.1 Phase C; behavior unchanged). */
import fs from "node:fs";
import path from "node:path";
import { sleepMs, selectAdbSerial, findPackageProcesses, inspectExitInfo, inspectCrashBuffer, runAdbLifecycleTorture, execAdbSync, parseForegroundPackage, isLauncherPackage } from "../../lib/adb.mjs";
import { decodePng, frameStats, classifyFrame } from "../../lib/visual.mjs";
import { updateMatrix, parseHealthLog, parseStubDebt } from "../../lib/matrix.mjs";
import { resolvePerfBudget } from "../../lib/perf.mjs";
import { classifyCrashLog } from "../../lib/crash-classify.mjs";
import { collectDeviceFingerprint } from "../../lib/device-fingerprint.mjs";
import { parseGfxinfoFramestats, parseFpsLog, evaluatePerfAdapter } from "../../lib/perf-adapter.mjs";
import { PORTIFY_ROOT, EXEC_MAX_BUFFER, resolveTool } from "../_shared.mjs";
import { evaluateHealthLane } from "./health-lane.mjs";
import { executeScenarioFile } from "./scenario-file.mjs";

export function runAndroidDeviceLane({ lane, args, projectDir, plan, checks, required, apkSha, gitCommit }) {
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
