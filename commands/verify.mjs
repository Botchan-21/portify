/** `portify verify` — lane orchestration; lane implementations live in commands/verify/. */
import fs from "node:fs";
import path from "node:path";
import { readJsonSafe, validateProjectContracts } from "../lib/schema.mjs";
import { evaluateLocalizationGate } from "../lib/loc-gate.mjs";
import { decodePng, blockGridParity } from "../lib/visual.mjs";
import { updateMatrix, parseHealthLog } from "../lib/matrix.mjs";
import { loadBifrostReport, describeBifrostSummary } from "../lib/bifrost-report.mjs";
import { evidenceChecks, parseRequiredEvidence } from "../lib/evidence-integration.mjs";
import { PORTIFY_ROOT, VALID_LANES, overall, exitCodeForResult, sha256File, getGitInfo, writeReceipt, printSummary } from "./_shared.mjs";
import { evaluateHealthLane } from "./verify/health-lane.mjs";
import { executeScenarioFile } from "./verify/scenario-file.mjs";
import { runAndroidDeviceLane } from "./verify/android-lane.mjs";
import { runPcLane } from "./verify/pc-lane.mjs";
import { runHeadlessLane } from "./verify/headless-lane.mjs";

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
    runHeadlessLane({ args, projectDir, plan, checks, required, apkPath, apkSha });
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
