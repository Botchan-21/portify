/** `portify template conformance` (v3.11.0) */
import fs from "node:fs";
import path from "node:path";
import { PORTIFY_ROOT, SHELL_TEMPLATE_MAP, overall, exitCodeForResult, writeReceipt, printSummary, resolveTool, computeReceiptDigest, EXEC_MAX_BUFFER } from "./_shared.mjs";
import { lintTemplateClaims } from "../lib/claims.mjs";
import { runScenario, validateScenario } from "../lib/scenario.mjs";
import { parseHealthLog } from "../lib/matrix.mjs";
import { collectDeviceFingerprint } from "../lib/device-fingerprint.mjs";
import { execAdbSync, selectAdbSerial, parseForegroundPackage, isLauncherPackage, sleepMs } from "../lib/adb.mjs";

const FIXTURES = {
  "rpgmv-webview": "templates/conformance/rpgmv-webview-fixture",
};

function resolveTemplateName(raw) {
  if (!raw) return null;
  if (SHELL_TEMPLATE_MAP[raw]) return SHELL_TEMPLATE_MAP[raw];
  if (Object.values(SHELL_TEMPLATE_MAP).includes(raw)) return raw;
  return null;
}

function headlessConformanceChecks(template) {
  const checks = [];
  const templateDir = path.join(PORTIFY_ROOT, "templates", "shells", template);
  const fixtureRel = FIXTURES[template];
  const fixtureDir = fixtureRel ? path.join(PORTIFY_ROOT, fixtureRel) : null;

  const templateFiles = fs.existsSync(templateDir) ? fs.readdirSync(templateDir) : [];
  checks.push({
    id: "template.conformance.template-files",
    status: templateFiles.length > 0 ? "pass" : "fail",
    message: templateFiles.length > 0
      ? `Template ${template} present (${templateFiles.join(", ")})`
      : `Template ${template} not found under templates/shells/`,
  });

  if (!fixtureDir || !fs.existsSync(fixtureDir)) {
    checks.push({
      id: "template.conformance.fixture-assets",
      status: "warn",
      message: `No conformance fixture for template ${template}: runtime claims stay UNVERIFIED (fixture-first rule, v3.11.0)`,
    });
  } else {
    const problems = [];
    const icon = path.join(fixtureDir, "img/system/IconSet.png");
    if (!fs.existsSync(icon)) problems.push("img/system/IconSet.png missing");
    else {
      const head = fs.readFileSync(icon).subarray(0, 8);
      if (!head.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) problems.push("IconSet.png is not a PNG");
    }
    const mp4 = path.join(fixtureDir, "movies/probe.mp4");
    if (!fs.existsSync(mp4)) problems.push("movies/probe.mp4 missing");
    else {
      const bytes = fs.readFileSync(mp4);
      const moov = bytes.indexOf("moov");
      const mdat = bytes.indexOf("mdat");
      if (moov === -1 || mdat === -1) problems.push("probe.mp4 lacks moov/mdat atoms");
      else if (moov < mdat) problems.push("probe.mp4 moov is not trailing (fixture must exercise suffix-range probes)");
    }
    if (!fs.existsSync(path.join(fixtureDir, "audio/se.ogg"))) problems.push("audio/se.ogg missing");
    if (!fs.existsSync(path.join(fixtureDir, "index.html")) || !fs.existsSync(path.join(fixtureDir, "fixture.js"))) {
      problems.push("fixture index.html/fixture.js missing");
    }
    checks.push({
      id: "template.conformance.fixture-assets",
      status: problems.length ? "fail" : "pass",
      message: problems.length
        ? `Fixture integrity failed: ${problems.join("; ")}`
        : "Fixture assets intact: PNG signature, trailing-moov MP4 (suffix-range probe), OGG, index/fixture scripts (own synthetic assets, no commercial content)",
    });

    // Local asset-transport step through the real scenario runner.
    const localRun = runScenario(
      {
        schema_version: "1.0",
        id: `${template}-fixture-local`,
        steps: [{
          type: "assert_asset_transport",
          transport: "local",
          assets: [
            { path: "img/system/IconSet.png", mime: "image/png" },
            { path: "movies/probe.mp4", mime: "video/mp4" },
            { path: "audio/se.ogg", mime: "audio/ogg" },
          ],
        }],
      },
      { assetRoot: fixtureDir }
    );
    checks.push({
      id: "template.conformance.asset-transport-local",
      status: localRun.passed ? "pass" : "fail",
      message: localRun.steps[0]?.detail || "local asset transport step did not run",
    });

    const scenarioFile = path.join(fixtureDir, "scenario-device.json");
    let scenarioErrors = ["scenario-device.json missing"];
    if (fs.existsSync(scenarioFile)) {
      try {
        scenarioErrors = validateScenario(JSON.parse(fs.readFileSync(scenarioFile, "utf8")));
      } catch (err) {
        scenarioErrors = [`scenario-device.json invalid JSON: ${err.message}`];
      }
    }
    checks.push({
      id: "template.conformance.scenario-schema",
      status: scenarioErrors.length ? "fail" : "pass",
      message: scenarioErrors.length
        ? `Device scenario invalid: ${scenarioErrors.join("; ")}`
        : "Device scenario validates (boot, transport, input, video, save/relaunch); executing it needs an AVD/physical device",
    });
  }

  if (template === "rpgmv-webview") {
    const shim = fs.readFileSync(path.join(templateDir, "portify-rpgmv-shim.js"), "utf8");
    const emitterOk = /requestAnimationFrame/.test(shim) && /frame_p99_ms/.test(shim) && /\.health\(/.test(shim);
    checks.push({
      id: "template.conformance.shim-health-emitter",
      status: emitterOk ? "pass" : "fail",
      message: emitterOk
        ? "Shim contains the PortifyHealth emitter the verify lane requires (rAF ring, frame_p99_ms, bridge health); synthetic-harness proven, real-device pilot UNMEASURED"
        : "Shim is missing the health emitter; a project from this template cannot pass the Android lane",
    });
  }

  const claimFindings = lintTemplateClaims(PORTIFY_ROOT, template);
  checks.push({
    id: "template.conformance.claim-markers",
    status: claimFindings.length ? "fail" : "pass",
    message: claimFindings.length
      ? `Template README strong claims without evidence markers: ${claimFindings.map((f) => `${f.file}:${f.line}`).join(", ")}`
      : "Every strong claim in the template README carries a [test:<id>] or UNVERIFIED marker",
  });
  return checks;
}

function importConformanceReceipt({ args, projectDir, template }) {
  const importPath = path.resolve(String(args["import-receipt"]));
  let imported;
  try {
    imported = JSON.parse(fs.readFileSync(importPath, "utf8"));
  } catch (err) {
    console.error(`Conformance receipt import refused: unreadable (${err.message})`);
    process.exitCode = 1;
    return;
  }
  const expectedDigest = computeReceiptDigest(imported);
  if (!imported.digest_sha256 || imported.digest_sha256 !== expectedDigest) {
    console.error(
      `Conformance receipt import refused: digest mismatch (tampered or unsigned receipt; recorded ${imported.digest_sha256 || "none"}, recomputed ${expectedDigest}). Provenance cannot be relabeled by editing the file.`
    );
    process.exitCode = 1;
    return;
  }
  if (imported.template && imported.template !== template) {
    console.error(`Conformance receipt import refused: receipt is for template '${imported.template}', not '${template}'`);
    process.exitCode = 1;
    return;
  }
  const checks = [{
    id: "template.conformance.import",
    status: "pass",
    message: `Imported conformance receipt digest-verified; provenance device_class=${imported.device_class || "unknown"} result=${imported.result || "unknown"} (import proves the receipt was not edited, not that the run was honest)`,
  }];
  const { outPath, receipt } = writeReceipt(projectDir, `template-conformance-${template}.json`, {
    command: "template-conformance",
    lane: "import",
    timestamp: new Date().toISOString(),
    template,
    device_class: imported.device_class || "unknown",
    device_fingerprint: imported.device_fingerprint || null,
    imported_digest_sha256: imported.digest_sha256,
    result: imported.result === "PASSED" ? "PASSED" : "INCOMPLETE",
    result_label: `Imported conformance receipt (device_class=${imported.device_class || "unknown"}; provenance as recorded by the producing run)`,
    passed: imported.result === "PASSED",
    required_checks: ["template.conformance.import"],
    checks,
    artifacts: [importPath],
  });
  printSummary(`template conformance (${template}, import)`, receipt, outPath);
  process.exitCode = exitCodeForResult(receipt.result);
}

function deviceConformance({ args, projectDir, template, lane }) {
  const checks = headlessConformanceChecks(template);
  const required = checks.map((c) => c.id);
  required.push("template.conformance.device-scenario");
  const pkg = args.package || null;
  const fixtureDir = path.join(PORTIFY_ROOT, FIXTURES[template] || "");
  let fingerprint = null;
  let scenarioResult = null;

  const adbBin = resolveTool("adb");
  const devSel = adbBin ? selectAdbSerial(adbBin, args.serial, lane === "avd") : { ok: false, error: "adb not found" };
  if (!pkg || !devSel.ok) {
    checks.push({
      id: "template.conformance.device-scenario",
      status: "warn",
      message: `Device conformance not run (${!pkg ? "no --package supplied" : devSel.error}): runtime conformance for ${template} is UNMEASURED, not passed. Build the fixture into the shell, install it, and re-run with --lane ${lane} --package <pkg> --force-device on a dedicated device/AVD.`,
    });
  } else {
    const serial = devSel.serial;
    const execAdb = (adbArgs) => execAdbSync(adbBin, ["-s", serial, ...adbArgs], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: EXEC_MAX_BUFFER }).toString();
    let pageSize = null;
    try { pageSize = Number(execAdb(["shell", "getconf", "PAGE_SIZE"]).trim()) || null; } catch {}
    fingerprint = collectDeviceFingerprint(execAdb, { serial, lane, pageSize });
    // Foreground guard: never drive a daily-use phone uninvited.
    let foreground = null;
    try {
      foreground = parseForegroundPackage(execAdb(["shell", "dumpsys", "window", "windows"]));
    } catch {}
    if (fingerprint.device_class === "physical" && !args["force-device"] && foreground !== pkg && !isLauncherPackage(foreground)) {
      checks.push({
        id: "template.conformance.device-scenario",
        status: "warn",
        message: `Refusing to drive physical device while '${foreground || "unknown"}' is in the foreground; pass --force-device on a dedicated device (recorded). Runtime conformance UNMEASURED.`,
      });
    } else {
      const scenario = JSON.parse(fs.readFileSync(path.join(fixtureDir, "scenario-device.json"), "utf8"));
      const readLog = (tags) => {
        try { return execAdb(["logcat", "-d", "-s", ...tags]); } catch { return ""; }
      };
      scenarioResult = runScenario(scenario, {
        execAdb,
        pkg,
        assetRoot: fixtureDir,
        sleepMs,
        healthSamples: () => parseHealthLog(readLog(["PortifyHealth"])),
        traceLog: () => readLog(["PortifyTrace", "PortifyAsset", "PortifyHealth"]),
        screenshot: () => {
          try {
            return execAdbSync(adbBin, ["-s", serial, "exec-out", "screencap", "-p"], { maxBuffer: 64 * 1024 * 1024 });
          } catch { return null; }
        },
      });
      const failed = scenarioResult.steps.find((s) => s.status === "fail");
      checks.push({
        id: "template.conformance.device-scenario",
        status: scenarioResult.passed ? "pass" : "fail",
        message: scenarioResult.passed
          ? `Device scenario passed on ${fingerprint.device_class} (${fingerprint.model || "unknown model"}, sdk=${fingerprint.sdk ?? "?"}, webview=${fingerprint.webview_version || "unknown"})`
          : `Device scenario failed at step ${failed?.index} (${failed?.type}): ${failed?.detail}`,
      });
    }
  }

  const result = overall(required, checks);
  const { outPath, receipt } = writeReceipt(projectDir, `template-conformance-${template}.json`, {
    command: "template-conformance",
    lane,
    timestamp: new Date().toISOString(),
    template,
    device_class: fingerprint?.device_class || "unknown",
    ...(fingerprint ? { device_fingerprint: fingerprint } : {}),
    ...(scenarioResult ? { scenario: scenarioResult } : {}),
    result,
    result_label: result === "PASSED"
      ? `PASSED (${fingerprint?.device_class || lane} conformance)`
      : `${result} (runtime conformance UNMEASURED or failed; see checks)`,
    passed: result === "PASSED",
    required_checks: required,
    checks,
    artifacts: [],
  });
  printSummary(`template conformance (${template}, ${lane})`, receipt, outPath);
  process.exitCode = exitCodeForResult(result);
}

export function cmdTemplate(args) {
  const sub = args._[1];
  if (sub !== "conformance") {
    console.error("Usage: portify template conformance --template rpgmv-webview [--project <dir>] [--lane headless|avd|adb] [--package <pkg>] [--serial <id>] [--force-device] [--import-receipt <file>]");
    process.exit(2);
  }
  const template = resolveTemplateName(args.template);
  if (!template) {
    console.error(`Unknown --template '${args.template}'. Valid: ${Object.entries(SHELL_TEMPLATE_MAP).map(([k, v]) => `${k} (${v})`).join(", ")}`);
    process.exit(2);
  }
  const projectDir = path.resolve(args.project || ".");
  fs.mkdirSync(projectDir, { recursive: true });
  if (args["import-receipt"]) {
    importConformanceReceipt({ args, projectDir, template });
    return;
  }
  const lane = args.lane || "headless";
  if (!["headless", "avd", "adb"].includes(lane)) {
    console.error(`Unknown --lane '${lane}'. Valid: headless, avd, adb`);
    process.exit(2);
  }
  if (lane !== "headless") {
    deviceConformance({ args, projectDir, template, lane });
    return;
  }
  const checks = headlessConformanceChecks(template);
  const required = checks.filter((c) => c.id !== "template.conformance.fixture-assets" || FIXTURES[template]).map((c) => c.id);
  const result = overall(required, checks);
  const { outPath, receipt } = writeReceipt(projectDir, `template-conformance-${template}.json`, {
    command: "template-conformance",
    lane: "headless",
    timestamp: new Date().toISOString(),
    template,
    device_class: "headless",
    result,
    result_label: result === "PASSED"
      ? "PASSED (headless; runtime untested — AVD/physical conformance UNMEASURED)"
      : `${result} (headless conformance; runtime untested)`,
    passed: result === "PASSED",
    required_checks: required,
    checks,
    artifacts: FIXTURES[template] ? [FIXTURES[template]] : [],
  });
  printSummary(`template conformance (${template}, headless)`, receipt, outPath);
  process.exitCode = exitCodeForResult(result);
}
