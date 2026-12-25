/** runtime-conformance: v3.11.0 sabotage contracts + v3.11.1 structure gate.
 * Split verbatim from test/portify.test.mjs in v3.11.1 Phase C. */
import test from "node:test";
import { assert, fs, path, os, spawnSync, __dirname, CLI, makeSolidPng, runCli, makeTempProject, makeZip, editJson, installMockAdb, mockAdbBody, makePe } from "./helpers.mjs";

// v3.11.0 phase 0 sabotage contracts. Each test below was RED on the 3.10.1
// tree and turns green in the phase that closes its gap (field report:
// runtime conformance & device truth, dogfooded on 3.9.0). They are never
// weakened to reach green; new-lib imports are dynamic so the file loads
// while a phase is still unimplemented.
// ---------------------------------------------------------------------------
test("v3.11.0 sabotage: doctor accepts binary_only compat-layer from the path registry, still refuses engine-rebuild", async () => {
  const { loadPathRegistry, validatePathRegistry, codeOriginVerdict } = await import("../lib/paths.mjs");
  const registry = loadPathRegistry(path.resolve(__dirname, ".."));
  assert.deepEqual(validatePathRegistry(registry), [], "every registry path carries an explicit code_origin verdict");
  assert.equal(codeOriginVerdict(registry, "compat-layer", "binary_only").verdict, "pass");
  assert.equal(codeOriginVerdict(registry, "engine-rebuild", "binary_only").verdict, "fail");
  assert.equal(codeOriginVerdict(registry, "remote-stream", "binary_only").verdict, "warn");
  const { root, proj } = makeTempProject("compatdoctor");
  try {
    editJson(path.join(proj, "port-profile.json"), (p) => { p.game.code_origin = "binary_only"; });
    editJson(path.join(proj, "port-plan.json"), (p) => { p.selected_path = "compat-layer"; });
    let r = runCli(["doctor", "--project", proj]);
    let rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-doctor.json"), "utf8"));
    assert.equal(rec.checks.find((c) => c.id === "doctor.code-origin").status, "pass", r.stdout);
    editJson(path.join(proj, "port-plan.json"), (p) => { p.selected_path = "engine-rebuild"; });
    r = runCli(["doctor", "--project", proj]);
    rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-doctor.json"), "utf8"));
    const co = rec.checks.find((c) => c.id === "doctor.code-origin");
    assert.equal(co.status, "fail", r.stdout);
    assert.match(co.message, /compat-layer/, "failure message only suggests paths whose registry verdict passes");
    assert.doesNotMatch(co.message, /registry pass: [^)]*engine-rebuild/, "suggested living families come from registry pass verdicts only");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.11.0 sabotage: rpgmv shim emits parseable PortifyHealth with frame_p99 only after 30 frames", async () => {
  const vm = await import("node:vm");
  const { parseHealthLog } = await import("../lib/matrix.mjs");
  const shim = fs.readFileSync(path.resolve(__dirname, "..", "templates/shells/rpgmv-webview/portify-rpgmv-shim.js"), "utf8");
  assert.match(shim, /requestAnimationFrame/);
  assert.match(shim, /PortifyBridge\.health|bridge\.health|\.health\(/);
  const healthLines = [];
  let rafCb = null;
  let intervalCb = null;
  const windowObj = {
    PortifyBridge: { health: (line) => healthLines.push(line), trace: () => {} },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    SceneManager: { _scene: { constructor: { name: "Scene_Map" } } },
    performance: { now: () => 0 },
    requestAnimationFrame: (cb) => { rafCb = cb; return 1; },
    setInterval: (cb) => { intervalCb = cb; return 1; },
    document: undefined,
  };
  const documentObj = {
    readyState: "complete",
    addEventListener: () => {},
    querySelectorAll: () => [],
  };
  windowObj.document = documentObj;
  const sandbox = { window: windowObj, document: documentObj, console: { log: () => {}, error: () => {} }, setInterval: windowObj.setInterval, requestAnimationFrame: windowObj.requestAnimationFrame, performance: windowObj.performance };
  vm.createContext(sandbox);
  vm.runInContext(shim, sandbox);
  assert.equal(typeof rafCb, "function", "shim starts a rAF loop");
  assert.equal(typeof intervalCb, "function", "shim starts a periodic health emitter");
  // 10 frames: below the 30-frame floor, frame_p99_ms must be omitted, not 0.
  let t = 0;
  for (let i = 0; i < 10; i++) { const cb = rafCb; rafCb = null; t += 16.7; cb(t); }
  intervalCb();
  let samples = parseHealthLog(healthLines.map((l) => `PortifyHealth: ${l}`).join("\n"));
  assert.ok(samples.length >= 1, `health line emitted: ${healthLines.join(" | ")}`);
  assert.equal(samples[0].frame_p99_ms, null, "p99 omitted below 30 frames");
  for (let i = 0; i < 40; i++) { const cb = rafCb; rafCb = null; t += 16.7; cb(t); }
  intervalCb();
  samples = parseHealthLog(healthLines.map((l) => `PortifyHealth: ${l}`).join("\n"));
  const last = samples[samples.length - 1];
  assert.ok(last.frame >= 50, `frame counter advances (${last.frame})`);
  assert.ok(last.frame_p99_ms > 0 && last.frame_p99_ms < 40, `frame_p99_ms measured (${last.frame_p99_ms})`);
  assert.equal(last.state, "gameplay");
});

test("v3.11.0 sabotage: AVD 4KB pages fail a 16KB claim; dex-only APK is labeled arm64-untested", () => {
  const { root, proj } = makeTempProject("avd16kb");
  try {
    editJson(path.join(proj, "port-plan.json"), (p) => { p.packaging.package_name = "id.portify.avd16kb"; });
    const env = installMockAdb(root, mockAdbBody({
      serial: "emulator-5554", pageSize: 4096, pkg: "id.portify.avd16kb",
      props: ["[ro.product.model]: [sdk_gphone64_arm64]", "[ro.build.version.sdk]: [34]", "[ro.product.cpu.abi]: [arm64-v8a]", "[ro.kernel.qemu]: [1]", "[ro.hardware]: [ranchu]"].join("\\n"),
    }));
    let r = runCli(["verify", "--project", proj, "--lane", "avd", "--wait", "0"], env);
    let rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-verify-avd.json"), "utf8"));
    assert.equal(rec.checks.find((c) => c.id === "verify.avd-16kb-page").status, "fail", r.stdout);
    assert.notEqual(rec.result, "PASSED");
    assert.equal(rec.device_fingerprint.device_class, "avd");
    assert.equal(rec.device_fingerprint.page_size, 4096);
    // Declining the claim explicitly: warn label, not a silent pass.
    editJson(path.join(proj, "port-plan.json"), (p) => {
      p.packaging.page_size_16kb = false;
      p.packaging.constraint_relaxation = { approved_by_user: true, reason: "legacy test" };
    });
    r = runCli(["verify", "--project", proj, "--lane", "avd", "--wait", "0"], env);
    rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-verify-avd.json"), "utf8"));
    const declined = rec.checks.find((c) => c.id === "verify.avd-16kb-page");
    assert.equal(declined.status, "warn", r.stdout);
    assert.match(declined.message, /16 KB runtime unproven/);
    // Dex-only APK in headless: explicit arm64-untested marker.
    const apk = path.join(root, "dex.apk");
    fs.writeFileSync(apk, makeZip([{ name: "AndroidManifest.xml", data: Buffer.from("<manifest/>"), method: 0 }, { name: "classes.dex", data: Buffer.from("dex\n035\0"), method: 0 }]));
    r = runCli(["verify", "--project", proj, "--lane", "headless", "--apk", apk]);
    rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-verify-headless.json"), "utf8"));
    const arm = rec.checks.find((c) => c.id === "verify.arm64-runtime");
    assert.ok(arm, r.stdout);
    assert.equal(arm.status, "warn");
    assert.match(arm.message, /dex-only: arm64 native runtime untested/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.11.0 sabotage: playable_ok requires BOOT+PERF physical provenance; AVD-only and legacy unknown fail", async () => {
  const { createDefaultMatrix, recomputePlayableOk, MATRIX_GATES } = await import("../lib/matrix.mjs");
  const build = (bootClass, perfClass) => {
    const m = createDefaultMatrix("prov-game", "abc1234");
    for (const g of MATRIX_GATES) m.gates[g] = { status: "pass", reason: "ok", repo_commit: "abc1234", device_class: "avd" };
    if (bootClass !== undefined) m.gates.BOOT.device_class = bootClass; else delete m.gates.BOOT.device_class;
    if (perfClass !== undefined) m.gates.PERF.device_class = perfClass; else delete m.gates.PERF.device_class;
    m.human_signoff = { approved: true, reviewer: "QA", repo_commit: "abc1234" };
    return m;
  };
  assert.equal(recomputePlayableOk(build("avd", "avd")), false, "AVD-only BOOT+PERF is not playable_ok");
  assert.equal(recomputePlayableOk(build(undefined, undefined)), false, "legacy matrix without provenance is unknown, not physical");
  assert.equal(recomputePlayableOk(build("physical", "avd")), false, "PERF must be physical too");
  assert.equal(recomputePlayableOk(build("physical", "physical")), true, "BOOT+PERF physical, rest may be AVD");
  const na = build("physical", "avd");
  na.gates.PERF = { status: "not_applicable", reason: "turn-based text game, no frame budget", repo_commit: "abc1234" };
  assert.equal(recomputePlayableOk(na), true, "PERF not_applicable with reason is exempt from physical provenance");
});

test("v3.11.0 sabotage: scenario runner fails on missing asset and unknown step, passes save/relaunch/input evidence", async () => {
  const { validateScenario } = await import("../lib/scenario.mjs");
  assert.ok(validateScenario({ schema_version: "1.0", id: "x", steps: [{ type: "teleport" }] }).length > 0, "unknown step type is an error");
  assert.deepEqual(validateScenario({ schema_version: "1.0", id: "x", steps: [{ type: "launch" }, { type: "assert_state", state: "gameplay" }] }), []);
  const { root, proj } = makeTempProject("scenariogame");
  try {
    editJson(path.join(proj, "port-plan.json"), (p) => { p.packaging.package_name = "id.portify.scenariogame"; });
    const assets = path.join(root, "assets");
    fs.mkdirSync(path.join(assets, "img/system"), { recursive: true });
    fs.writeFileSync(path.join(assets, "img/system/IconSet.png"), makeSolidPng(8, 8, 200, 30, 30));
    const scenario = {
      schema_version: "1.0", id: "boot-save-continue",
      steps: [
        { type: "launch" },
        { type: "wait_for", state: "gameplay", timeout_ms: 5000 },
        { type: "assert_asset_transport", transport: "local", assets: [{ path: "img/system/IconSet.png", mime: "image/png" }] },
        { type: "tap", x: 100, y: 200 },
        { type: "assert_state", state: "gameplay" },
        { type: "force_stop" },
        { type: "relaunch" },
        { type: "assert_save_loaded", state: "gameplay" },
      ],
    };
    const scenarioFile = path.join(root, "scenario.json");
    fs.writeFileSync(scenarioFile, JSON.stringify(scenario), "utf8");
    const env = installMockAdb(root, mockAdbBody({ pkg: "id.portify.scenariogame" }));
    let r = runCli(["verify", "--project", proj, "--lane", "adb", "--wait", "0", "--force-device", "--scenario", scenarioFile, "--scenario-assets", assets], env);
    let rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-verify-adb.json"), "utf8"));
    assert.equal(rec.checks.find((c) => c.id === "verify.scenario").status, "pass", r.stdout);
    assert.ok(rec.scenario.steps.every((s) => s.status === "pass"), JSON.stringify(rec.scenario.steps));
    const matrix = JSON.parse(fs.readFileSync(path.join(proj, "verification-matrix.json"), "utf8"));
    assert.equal(matrix.gates.INPUT.status, "pass", "INPUT from state transition after tap, not tap sent");
    assert.equal(matrix.gates.LIFECYCLE.status, "pass", "LIFECYCLE from save/relaunch evidence");
    assert.equal(matrix.gates.BOOT.device_class, "physical");
    // Sabotage: delete the PNG from the import result -> asset step must FAIL by name.
    fs.rmSync(path.join(assets, "img/system/IconSet.png"));
    r = runCli(["verify", "--project", proj, "--lane", "adb", "--wait", "0", "--force-device", "--scenario", scenarioFile, "--scenario-assets", assets], env);
    rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-verify-adb.json"), "utf8"));
    assert.equal(rec.checks.find((c) => c.id === "verify.scenario").status, "fail", r.stdout);
    assert.match(JSON.stringify(rec.scenario.steps), /IconSet\.png/);
    assert.notEqual(rec.result, "PASSED");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.11.0 sabotage: watchdog video skip is GATE_BYPASS and fails VIDEO even with non-black frames", async () => {
  const { detectGateBypass, deriveExpectations } = await import("../lib/behavior.mjs");
  const bypass = detectGateBypass("VideoPlayer.isReady timeout after 30000ms; watchdog released wait; video_skipped=1\nPortifyHealth: run=r frame=10");
  assert.ok(bypass.length >= 1, JSON.stringify(bypass));
  assert.deepEqual(detectGateBypass("all quiet, video playing"), []);
  const exp = deriveExpectations({ plan: { runtime_expectations: { expects_video: true } }, args: { "no-video": true } });
  assert.equal(exp.expectsVideo, true, "flag may not subtract a plan-derived expectation without a recorded reason");
  assert.ok(exp.violations.length >= 1);
  const exp2 = deriveExpectations({ plan: { runtime_expectations: { expects_video: true } }, args: { "no-video": true, "expectation-reason": "cutscene removed in this build, verified in asset audit" } });
  assert.equal(exp2.expectsVideo, false);
  assert.match(exp2.overrides.join(" "), /cutscene removed/);
  // End-to-end: plan declares video, health log carries a watchdog skip.
  const { root, proj } = makeTempProject("bypassgame");
  try {
    editJson(path.join(proj, "port-plan.json"), (p) => {
      p.packaging.package_name = "id.portify.bypassgame";
      p.runtime_expectations = { expects_video: true, video_min_seconds: 2 };
    });
    const env = installMockAdb(root, mockAdbBody({
      pkg: "id.portify.bypassgame",
      extra: `else if (args.includes("logcat -d") && !args.includes("PortifyHealth")) process.stdout.write("VideoPlayer STUCK rs=0 watchdog timeout, skipping video\\n");`,
    }));
    const r = runCli(["verify", "--project", proj, "--lane", "adb", "--wait", "0", "--force-device"], env);
    const rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-verify-adb.json"), "utf8"));
    assert.equal(rec.checks.find((c) => c.id === "health.gate-bypass")?.status, "fail", r.stdout);
    const matrix = JSON.parse(fs.readFileSync(path.join(proj, "verification-matrix.json"), "utf8"));
    assert.equal(matrix.gates.VIDEO.status, "fail", "watchdog skip cannot pass VIDEO");
    assert.notEqual(rec.result, "PASSED");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.11.0 sabotage: template conformance headless is labeled runtime-untested; tampered import receipt refused; template claims carry test IDs", async () => {
  const { lintTemplateClaims } = await import("../lib/claims.mjs");
  const repoRoot = path.resolve(__dirname, "..");
  assert.deepEqual(lintTemplateClaims(repoRoot), [], "every strong template README claim has a test ID or UNVERIFIED marker");
  const { root, proj } = makeTempProject("conformance");
  try {
    let r = runCli(["template", "conformance", "--template", "rpgmv-webview", "--project", proj]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "template-conformance-rpgmv-webview.json"), "utf8"));
    assert.equal(rec.device_class, "headless");
    assert.match(rec.result_label || rec.result, /runtime untested|UNMEASURED/i);
    assert.ok(rec.checks.some((c) => c.id === "template.conformance.fixture-assets" && c.status === "pass"));
    // Import: genuine receipt accepted with provenance label, tampered refused.
    const importFile = path.join(root, "import.json");
    fs.copyFileSync(path.join(proj, "receipts", "template-conformance-rpgmv-webview.json"), importFile);
    r = runCli(["template", "conformance", "--template", "rpgmv-webview", "--project", proj, "--import-receipt", importFile]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const tampered = JSON.parse(fs.readFileSync(importFile, "utf8"));
    tampered.device_class = "physical";
    fs.writeFileSync(importFile, JSON.stringify(tampered), "utf8");
    r = runCli(["template", "conformance", "--template", "rpgmv-webview", "--project", proj, "--import-receipt", importFile]);
    assert.notEqual(r.status, 0, "tampered conformance receipt must be refused");
    assert.match(r.stdout + r.stderr, /digest|tamper/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.11.0 sabotage: Win32 PE probe reads imports; d3d12 on Mali-G57 is a doctor blocker, d3d11 is DXVK-conditional", async () => {
  const { inspectPeImports } = await import("../lib/pe-probe.mjs");
  const { root, proj } = makeTempProject("win32compat");
  try {
    const src = path.join(root, "game");
    fs.mkdirSync(src, { recursive: true });
    const exe = path.join(src, "game.exe");
    fs.writeFileSync(exe, makePe({ imports: ["d3d12.dll", "dxgi.dll", "kernel32.dll"] }));
    const probe = inspectPeImports(exe);
    assert.equal(probe.arch, "x64");
    assert.deepEqual(probe.imports.map((s) => s.toLowerCase()).sort(), ["d3d12.dll", "dxgi.dll", "kernel32.dll"]);
    assert.equal(probe.graphics_api, "d3d12");
    editJson(path.join(proj, "port-plan.json"), (p) => { p.selected_path = "compat-layer"; p.source_platform = "windows-x64"; });
    editJson(path.join(proj, "port-profile.json"), (p) => { p.game.code_origin = "binary_only"; });
    let r = runCli(["doctor", "--project", proj, "--source", src, "--tier", "tier-4gb-mid"]);
    let rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-doctor.json"), "utf8"));
    const dx12 = rec.checks.find((c) => c.id.startsWith("doctor.win32-compat"));
    assert.ok(dx12, r.stdout);
    assert.equal(dx12.status, "fail", "d3d12 need vs Mali-G57 tier capability lowers the verdict at doctor time");
    assert.match(dx12.message, /d3d12/i);
    assert.notEqual(rec.feasibility, "feasible");
    fs.writeFileSync(exe, makePe({ imports: ["d3d11.dll", "dxgi.dll"] }));
    r = runCli(["doctor", "--project", proj, "--source", src, "--tier", "tier-4gb-mid"]);
    rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-doctor.json"), "utf8"));
    const dx11 = rec.checks.find((c) => c.id.startsWith("doctor.win32-compat"));
    assert.equal(dx11.status, "warn", r.stdout);
    assert.match(dx11.message, /DXVK/);
    const profile = (rec.class_profiles || []).find((p) => p.profile_id === "win32-compat-layer");
    assert.ok(profile, "win32-compat-layer class profile reported");
    assert.equal(profile.graphics_api, "d3d11");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.11.0 sabotage: compat-layer PERF N/A without adapter is INCOMPLETE; gfxinfo/log adapter carries provenance", async () => {
  const { parseGfxinfoFramestats, parseFpsLog } = await import("../lib/perf-adapter.mjs");
  // PROFILEDATA rows: flags,IntendedVsync,Vsync,...,FrameCompleted (ns).
  const gfx = parseGfxinfoFramestats("---PROFILEDATA---\n0,1000000,17000000,0,0,0,0,0,0,0,0,0,0,18000000\n0,2000000,18000000,0,0,0,0,0,0,0,0,0,0,19000000\n---PROFILEDATA---\n");
  assert.ok(gfx.samples >= 2 && gfx.p99_ms > 0, JSON.stringify(gfx));
  assert.match(gfx.provenance, /SurfaceFlinger|gfxinfo/i);
  const fps = parseFpsLog("fps=60\nfps=58\nFPS: 59\n");
  assert.ok(fps.samples === 3 && fps.p99_ms > 16 && fps.p99_ms < 20, JSON.stringify(fps));
  const { root, proj } = makeTempProject("compatperf");
  try {
    editJson(path.join(proj, "port-plan.json"), (p) => {
      p.selected_path = "compat-layer";
      p.packaging.package_name = "id.portify.compatperf";
      p.performance = { not_applicable_reason: "compat shell emits no PortifyHealth" };
    });
    const env = installMockAdb(root, mockAdbBody({ pkg: "id.portify.compatperf" }));
    let r = runCli(["verify", "--project", proj, "--lane", "adb", "--wait", "0", "--force-device"], env);
    let rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-verify-adb.json"), "utf8"));
    assert.equal(rec.checks.find((c) => c.id === "health.perf-adapter")?.status, "warn", r.stdout);
    assert.equal(rec.result, "INCOMPLETE", "compat-layer N/A without adapter cannot pass");
    // With a declared log-fps adapter, PERF is measured with provenance.
    const perfLog = path.join(root, "fps.log");
    fs.writeFileSync(perfLog, Array.from({ length: 30 }, () => "fps=60").join("\n") + "\n", "utf8");
    editJson(path.join(proj, "port-plan.json"), (p) => {
      p.performance = { adapter: { kind: "log-fps", log_file: perfLog } };
    });
    r = runCli(["verify", "--project", proj, "--lane", "adb", "--wait", "0", "--force-device"], env);
    rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-verify-adb.json"), "utf8"));
    const adapter = rec.checks.find((c) => c.id === "health.perf-adapter");
    assert.equal(adapter.status, "pass", r.stdout);
    assert.match(adapter.message, /provenance/i);
    const matrix = JSON.parse(fs.readFileSync(path.join(proj, "verification-matrix.json"), "utf8"));
    assert.equal(matrix.gates.PERF.status, "pass");
    assert.match(matrix.gates.PERF.reason, /adapter|fps/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.11.0 sabotage: doctor --bundle is redacted, validate enforces min version, checkpoint request is one-hash-one-query", () => {
  const { root, proj } = makeTempProject("bundlecheck");
  try {
    const bundleFile = path.join(root, "bundle.json");
    let r = runCli(["doctor", "--project", proj, "--bundle", bundleFile]);
    assert.equal(r.status === 0 || r.status === 1 || r.status === 3, true, r.stdout);
    const bundleRaw = fs.readFileSync(bundleFile, "utf8");
    const bundle = JSON.parse(bundleRaw);
    assert.equal(bundle.kind, "portify-doctor-bundle");
    assert.ok(bundle.portify_version);
    assert.ok(!bundleRaw.includes(proj), "bundle must not leak the absolute project path");
    assert.ok(!bundleRaw.includes(os.homedir()), "bundle must not leak the home path");
    // Min version: project requiring a newer CLI fails validate clearly.
    editJson(path.join(proj, "port-plan.json"), (p) => { p.min_portify_version = "99.0.0"; });
    r = runCli(["validate", "--project", proj]);
    assert.notEqual(r.status, 0, r.stdout);
    let rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-validate.json"), "utf8"));
    assert.equal(rec.checks.find((c) => c.id === "validate.min-version").status, "fail");
    editJson(path.join(proj, "port-plan.json"), (p) => { delete p.min_portify_version; p.portify_version = "3.9.0"; });
    r = runCli(["validate", "--project", proj]);
    rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-validate.json"), "utf8"));
    const drift = rec.checks.find((c) => c.id === "validate.min-version");
    assert.equal(drift.status, "warn", r.stdout);
    assert.match(drift.message, /3\.10|3\.11|gate/i);
    // Checkpoint: hypothesis mandatory, same frozen hash cannot be queried twice.
    r = runCli(["checkpoint", "request", "--project", proj]);
    assert.notEqual(r.status, 0, "hypothesis is mandatory");
    r = runCli(["checkpoint", "request", "--project", proj, "--hypothesis", "BOOT passes on physical device"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    r = runCli(["checkpoint", "request", "--project", proj, "--hypothesis", "second query on same frozen state"]);
    assert.notEqual(r.status, 0, "one hash, one query");
    assert.match(r.stdout + r.stderr, /already|one hash/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.11.1 structure gate: catalogs name every playbook/module/command and links resolve", () => {
  const repoRoot = path.resolve(__dirname, "..");
  const r = spawnSync(process.execPath, [path.join(repoRoot, "scripts", "check-structure.mjs")], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /check-structure: PASS/);
});

test("runtime setup guidance is official/manual and packaged Unity is not scored as runtime-swappable", async () => {
  const { computeFeasibilityScores, matchEngineSetupGuide } = await import("../lib/runtime.mjs");
  const root = path.resolve(__dirname, "..");
  const unity = matchEngineSetupGuide(root, "Unity Mono");
  assert.equal(unity.id, "unity");
  assert.equal(unity.manual_install_only, true);

  const binaryOnly = computeFeasibilityScores({ engines: ["Unity Mono"], codeOrigin: "binary_only" });
  assert.equal(binaryOnly.ranked_paths.find((p) => p.path === "engine-runtime-swap").score, 5);
  assert.match(binaryOnly.ranked_paths.find((p) => p.path === "engine-runtime-swap").note, /packaged Unity PC player/i);

  const sourceProject = computeFeasibilityScores({ engines: ["Unity Mono"], codeOrigin: "source" });
  assert.equal(sourceProject.ranked_paths.find((p) => p.path === "engine-rebuild").score, 78);

  const res = runCli(["runtime", "setup", "--engine", "Unity", "--to", "android-arm64", "--artifact", "packaged-pc"]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /https:\/\/unity\.com\/download/);
  assert.match(res.stdout, /does not convert a packaged PC player/i);
  assert.match(res.stdout, /will not download, install/i);
});

test("v3.12.0 engine profiles: source-vs-packaged verdicts, exact version, editor discovery", async () => {
  const { resolveEngineProfile } = await import("../lib/runtime.mjs");
  const root = path.resolve(__dirname, "..");

  // Packaged PC builds are blocked for runtime-swap, never routed to an editor download.
  for (const engine of ["unity-mono", "unity-il2cpp", "unreal-4", "unreal-5", "gamemaker-yyc"]) {
    const packaged = resolveEngineProfile(root, { engine, artifact: "packaged-pc" });
    assert.equal(packaged.verdict, "blocked", `${engine} packaged-pc must be blocked`);
    assert.equal(packaged.route, "engine-runtime-swap");
  }
  assert.match(
    resolveEngineProfile(root, { engine: "unity-il2cpp", artifact: "packaged-pc" }).reasons.join(" "),
    /CIL\/dnlib patching does not apply/
  );

  // Source project without exact version is INCOMPLETE, not "use latest".
  const noVersion = resolveEngineProfile(root, { engine: "unity-mono", artifact: "source-project" });
  assert.equal(noVersion.verdict, "incomplete");
  assert.ok(noVersion.missing.some((m) => /exact Unity version/.test(m)));

  // Exact version + existing editor path = conditional rebuild, with the
  // explicit unknown that existence does not prove version/modules.
  const ready = resolveEngineProfile(root, {
    engine: "unreal-5", artifact: "source-project", version: "5.4.4", editorPath: process.execPath,
  });
  assert.equal(ready.verdict, "conditional");
  assert.equal(ready.route, "engine-rebuild");
  assert.equal(ready.editor_discovery.status, "found");
  assert.match(ready.editor_discovery.detail, /NOT proven by existence/);

  // Nonexistent editor path drops conditional back to incomplete.
  const missingEditor = resolveEngineProfile(root, {
    engine: "unreal-5", artifact: "source-project", version: "5.4.4",
    editorPath: path.join(root, "no-such-editor-binary"),
  });
  assert.equal(missingEditor.verdict, "incomplete");
  assert.equal(missingEditor.editor_discovery.status, "not_found");

  // Unknown engine is refused, unknown-pc stays frontier/incomplete.
  assert.equal(resolveEngineProfile(root, { engine: "cryengine", artifact: "packaged-pc" }).verdict, "unknown_engine");
  const unknown = resolveEngineProfile(root, { engine: "unknown-pc", artifact: "packaged-pc" });
  assert.equal(unknown.verdict, "incomplete");
  assert.equal(unknown.maturity, "frontier");

  // CLI exit codes: 1 blocked, 3 incomplete, 0 conditional. Bare --version
  // still prints the CLI version; --engine-version reaches the profile.
  assert.equal(runCli(["runtime", "profile", "--engine", "unity-il2cpp", "--artifact", "packaged-pc"]).status, 1);
  assert.equal(runCli(["runtime", "profile", "--engine", "unity-mono", "--artifact", "source-project"]).status, 3);
  const cliReady = runCli(["runtime", "profile", "--engine", "unreal-5", "--artifact", "source-project",
    "--engine-version", "5.4.4", "--editor-path", process.execPath, "--json"]);
  assert.equal(cliReady.status, 0, cliReady.stdout + cliReady.stderr);
  assert.equal(JSON.parse(cliReady.stdout).verdict, "conditional");
  assert.match(runCli(["--version"]).stdout, /^3\.12\.0/);
});
