/** perf-bifrost: PERF gate phases, claims/docs sync, encrypted PKG, exec shims, Bifrost reports.
 * Split verbatim from test/portify.test.mjs in v3.11.1 Phase C. */
import test from "node:test";
import { assert, fs, path, os, spawnSync, __dirname, runCli, makeTempProject, perfHarness, makeZip, syntheticVitaPkg } from "./helpers.mjs";

test("v3.6.0 phase 1: 3 FPS port fails PERF with numbers, SOAK untouched", async () => {
  const { log, evalPerf, check } = await perfHarness();
  const slow = evalPerf(log([333, 333, 333, 333, 333]));
  assert.equal(check(slow)?.status, "fail", "median p99 333 ms vs 50 ms budget must fail health.perf");
  assert.equal(slow.gateUpdates.PERF?.status, "fail");
  assert.match(check(slow)?.message || "", /333/);
  assert.match(check(slow)?.message || "", /50/);
  assert.equal(slow.gateUpdates.SOAK, undefined, "perf check must never write SOAK");
});

test("v3.6.0 phase 1: missing or invalid frame_p99_ms fails closed by default", async () => {
  const { budget, log, evalPerf, check } = await perfHarness();
  const missing = evalPerf(log([null, null, null, null, null]));
  assert.equal(check(missing)?.status, "fail", "legacy log without frame_p99_ms must fail in default enforce mode");
  assert.equal(missing.gateUpdates.PERF?.status, "fail");

  const warned = evalPerf(log([333, 333, 333, 333, 333]), { ...budget, mode: "warn" });
  assert.equal(check(warned)?.status, "warn", "explicit warn mode downgrades the failure");
  assert.equal(warned.gateUpdates.PERF, undefined, "warn mode must not write PERF");

  for (const bad of ["abc", 0]) {
    const ev = evalPerf(log([bad, bad, bad, bad, bad]));
    assert.equal(check(ev)?.status, "fail", `frame_p99_ms=${bad} must fail, not silently pass`);
    assert.equal(ev.gateUpdates.PERF?.status, "fail");
    assert.match(check(ev)?.message || "", /invalid/i);
  }

  const few = evalPerf(log([30, 31]));
  assert.equal(check(few)?.status, "fail", "fewer heartbeats than minSamples must fail in enforce mode");
  assert.match(check(few)?.message || "", /insufficient/i);
});

test("v3.6.0 phase 1: within-budget median passes, outlier and loading do not fail it", async () => {
  const { log, evalPerf, check } = await perfHarness();
  const fast = evalPerf(log([28, 30, 31, 29, 32]));
  assert.equal(check(fast)?.status, "pass");
  assert.equal(fast.gateUpdates.PERF?.status, "pass");
  assert.equal(fast.gateUpdates.SOAK, undefined);

  const outlier = evalPerf(log([30, 31, 29, 400, 30]));
  assert.equal(check(outlier)?.status, "pass", "one 400 ms outlier must not fail the median");
  assert.equal(outlier.gateUpdates.PERF?.status, "pass");
  assert.match(check(outlier)?.message || "", /400/, "worst sample is named in the message");

  const loading = evalPerf(
    log([30, 31, 29, 30, 32, 900, 900, 900, 900, 900], [
      "gameplay", "gameplay", "gameplay", "gameplay", "gameplay",
      "loading", "loading", "loading", "loading", "loading",
    ])
  );
  assert.equal(check(loading)?.status, "pass", "loading-state samples are excluded from the median");
  assert.equal(loading.gateUpdates.PERF?.status, "pass");
});

test("v3.6.0 phase 1: perf opt-out requires a written reason", async () => {
  const { budget, log, evalPerf, check } = await perfHarness();
  const blank = evalPerf(log([null, null, null, null, null]), { ...budget, notApplicableReason: "   " });
  assert.equal(check(blank)?.status, "fail", "blank notApplicableReason is not an opt-out");

  const off = evalPerf(log([333, 333, 333, 333, 333]), { ...budget, mode: "off" });
  assert.equal(check(off)?.status, "fail", "mode off is not provided and must not opt out");
  assert.equal(off.gateUpdates.PERF?.status, "fail");

  const reason = "Turn-based title; frame pacing is not a playability factor";
  const optedOut = evalPerf(log([null, null, null, null, null]), { ...budget, notApplicableReason: reason });
  assert.equal(check(optedOut)?.status, "skip");
  assert.equal(optedOut.gateUpdates.PERF?.status, "not_applicable");
  assert.ok((optedOut.gateUpdates.PERF?.reason || "").includes(reason), "PERF reason quotes the opt-out reason");
});

test("v3.6.0 phase 1: legacy 1.0 matrix without PERF is not playable_ok", async () => {
  const { MATRIX_GATES, recomputePlayableOk } = await perfHarness();
  assert.ok(MATRIX_GATES.includes("PERF"), "PERF is the ninth matrix gate");
  const legacy = {
    schema_version: "1.0",
    game_id: "legacy-game",
    gates: Object.fromEntries(
      ["BOOT", "VISUAL", "INPUT", "AUDIO", "VIDEO", "LIFECYCLE", "PARITY", "SOAK"].map((g) => [
        g,
        { status: "pass", reason: "ok", repo_commit: "abc1234" },
      ])
    ),
    human_signoff: { approved: true, reviewer: "QA", repo_commit: "abc1234" },
    playable_ok: true,
  };
  assert.equal(recomputePlayableOk(legacy), false, "pre-PERF playable_ok lapses until PERF passes or is not_applicable with a reason");
});

// v3.6.0 phase 2: portify_pal.h frame-time telemetry. The header must emit
// frame_p99_ms/frame_avg_ms once >=30 frames are recorded via
// portify_record_frame(), omit them below that, and keep the
// portify_report_health() signature unchanged.
test("v3.6.0 phase 2: portify_pal.h emits frame_p99_ms telemetry", async (t) => {
  const repoRoot = path.resolve(__dirname, "..");
  const headerPath = path.join(repoRoot, "templates", "sdk", "portify_pal.h");
  const header = fs.readFileSync(headerPath, "utf8");
  assert.match(header, /portify_record_frame/, "header provides portify_record_frame(ctx)");
  assert.match(header, /frame_p99_ms/, "heartbeat carries frame_p99_ms");
  assert.match(header, /frame_avg_ms/, "heartbeat carries frame_avg_ms");
  assert.match(header, /PORTIFY_FRAME_RING_MAX\s+240/, "ring buffer holds the last 240 frames");
  assert.match(header, /PORTIFY_FRAME_MIN_SAMPLES\s+30/, "fields omitted below 30 recorded frames");
  assert.match(header, /QueryPerformanceCounter/, "Windows uses a wall-clock monotonic counter, not CPU clock()");
  assert.match(
    header,
    /portify_report_health\(\s*PortifyRuntimeContext \*ctx,\s*uint64_t frame,\s*uint32_t draws,\s*uint32_t present_err,\s*uint64_t audio_frames,\s*float audio_peak,\s*uint32_t xrun,\s*uint64_t video_frames\s*\)/,
    "portify_report_health signature is unchanged for existing callers"
  );

  const { parseHealthLog } = await import("../lib/matrix.mjs");
  const parsed = parseHealthLog(
    "PortifyHealth: run=r1 frame=3600 draws=214 present_err=0 audio_frames=2880000 audio_peak=0.41 xrun=0 video_frames=0 frame_p99_ms=31.25 frame_avg_ms=16.70 state=gameplay"
  );
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].frame_p99_ms, 31.25, "new heartbeat format parses to numeric frame_p99_ms");

  const findCompiler = (names) =>
    names.find((name) => {
      const probe = spawnSync(name, ["--version"], { encoding: "utf8" });
      return !probe.error && probe.status === 0;
    });
  const cc = findCompiler(["cc", "gcc", "clang"]);
  const cxx = findCompiler(["c++", "g++", "clang++"]);
  if (!cc && !cxx) {
    t.skip("no C/C++ compiler on this machine; header syntax/runtime compile not exercised");
    return;
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-pal-"));
  try {
    const src = path.join(root, "pal_smoke.c");
    fs.writeFileSync(
      src,
      [
        '#include "portify_pal.h"',
        "static void busy_ms(double ms) {",
        "    clock_t start = clock();",
        "    volatile double sink = 0;",
        "    while (((double)(clock() - start) * 1000.0 / (double)CLOCKS_PER_SEC) < ms) sink += 1.0;",
        "    (void)sink;",
        "}",
        "int main(void) {",
        "    PortifyRuntimeContext ctx;",
        '    portify_init_context(&ctx, "gameplay");',
        "    portify_report_health(&ctx, 1, 10, 0, 48000, 0.3f, 0, 0);",
        "    for (int i = 0; i < 41; i++) { portify_record_frame(&ctx); busy_ms(2.0); }",
        "    portify_report_health(&ctx, 42, 10, 0, 96000, 0.3f, 0, 0);",
        "    return 0;",
        "}",
        "",
      ].join("\n"),
      "utf8"
    );
    const includeDir = path.join(repoRoot, "templates", "sdk");
    if (cc) {
      const syntax = spawnSync(cc, ["-std=c11", "-Wall", "-Wextra", "-fsyntax-only", "-I", includeDir, src], { encoding: "utf8" });
      assert.equal(syntax.status, 0, `C11 syntax check failed: ${syntax.stderr}`);
    }
    if (cxx) {
      const syntax = spawnSync(cxx, ["-std=c++17", "-Wall", "-Wextra", "-fsyntax-only", "-x", "c++", "-I", includeDir, src], { encoding: "utf8" });
      assert.equal(syntax.status, 0, `C++17 syntax check failed: ${syntax.stderr}`);
    }
    if (cc) {
      const exe = path.join(root, process.platform === "win32" ? "pal_smoke.exe" : "pal_smoke");
      const build = spawnSync(cc, ["-std=c11", "-Wall", "-Wextra", "-I", includeDir, src, "-o", exe], { encoding: "utf8" });
      assert.equal(build.status, 0, `C11 build failed: ${build.stderr}`);
      const run = spawnSync(exe, [], { encoding: "utf8", timeout: 30000 });
      assert.equal(run.status, 0, `smoke program failed: ${run.stderr}`);
      const lines = String(run.stderr).split(/\r?\n/).filter((l) => l.includes("PortifyHealth"));
      assert.equal(lines.length, 2, `expected two heartbeats, got: ${run.stderr}`);
      assert.ok(!lines[0].includes("frame_p99_ms"), "below 30 recorded frames the field is omitted, not 0");
      const samples = parseHealthLog(lines[1]);
      assert.equal(samples.length, 1);
      assert.ok(
        Number.isFinite(samples[0].frame_p99_ms) && samples[0].frame_p99_ms > 0,
        `recorded heartbeat carries a positive frame_p99_ms, got: ${lines[1]}`
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// v3.6.0 phase 3: perf_budget per SoC tier, performance block in the
// port-plan schema, and resolvePerfBudget precedence cli > plan > tier >
// default-tier.
test("v3.6.0 phase 3: resolvePerfBudget precedence and performance schema", async () => {
  const repoRoot = path.resolve(__dirname, "..");
  const { resolvePerfBudget } = await import("../lib/perf.mjs");
  const { loadSocTiers } = await import("../lib/runtime.mjs");
  const { loadSchema, validateAgainstJsonSchema } = await import("../lib/schema.mjs");

  const { tiers } = loadSocTiers(repoRoot);
  assert.equal(tiers.length, 4);
  for (const tier of tiers) {
    assert.ok(tier.perf_budget, `${tier.id} declares perf_budget`);
    assert.ok(tier.perf_budget.p99_ms_max > 0 && tier.perf_budget.min_samples >= 1);
    assert.equal(tier.perf_budget.provisional, true, `${tier.id} budget is marked provisional`);
  }

  // default-tier: no plan performance at all -> tier-4gb-mid budget, enforce.
  const fallback = resolvePerfBudget(repoRoot, {});
  assert.equal(fallback.source, "default-tier");
  assert.equal(fallback.tierId, "tier-4gb-mid");
  assert.equal(fallback.tierDeclared, false);
  assert.equal(fallback.p99MsMax, 50);
  assert.equal(fallback.mode, "enforce");

  // tier: declared target tier supplies the budget.
  const tiered = resolvePerfBudget(repoRoot, { performance: { target_tier: "tier-2gb-entry" } });
  assert.equal(tiered.source, "tier");
  assert.equal(tiered.tierDeclared, true);
  assert.equal(tiered.p99MsMax, 50);
  const flagship = resolvePerfBudget(repoRoot, { performance: { target_tier: "tier-8gb-flagship" } });
  assert.equal(flagship.p99MsMax, 25);
  assert.equal(flagship.targetFps, 60);

  // plan: explicit p99 wins over tier; declared target_fps derives 1.5 intervals.
  const planned = resolvePerfBudget(repoRoot, {
    performance: { target_tier: "tier-8gb-flagship", p99_ms_max: 40, min_samples: 8, mode: "warn" },
  });
  assert.equal(planned.source, "plan");
  assert.equal(planned.p99MsMax, 40);
  assert.equal(planned.minSamples, 8);
  assert.equal(planned.mode, "warn");
  const derived = resolvePerfBudget(repoRoot, { performance: { target_tier: "tier-8gb-flagship", target_fps: 30 } });
  assert.equal(derived.source, "plan");
  assert.equal(derived.p99MsMax, 50, "a 30 FPS title is not failed by the flagship 60 FPS budget");

  // cli: overrides plan and tier.
  const cli = resolvePerfBudget(
    repoRoot,
    { performance: { target_tier: "tier-2gb-entry", p99_ms_max: 40 } },
    { p99MsMax: 33, mode: "warn" }
  );
  assert.equal(cli.source, "cli");
  assert.equal(cli.p99MsMax, 33);
  assert.equal(cli.mode, "warn");

  // opt-out reason is carried through; unknown tier falls back honestly.
  const opted = resolvePerfBudget(repoRoot, { performance: { not_applicable_reason: "Turn-based title" } });
  assert.equal(opted.notApplicableReason, "Turn-based title");
  const unknown = resolvePerfBudget(repoRoot, { performance: { target_tier: "tier-99gb" } });
  assert.equal(unknown.source, "default-tier");
  assert.equal(unknown.tierDeclared, false);

  // Schema: performance block validates, mode off and blank reason refused,
  // legacy plan without performance stays valid.
  const schema = loadSchema(repoRoot, "port-plan.schema.json");
  const demoPlan = JSON.parse(fs.readFileSync(path.join(repoRoot, "examples", "demo-port", "port-plan.json"), "utf8"));
  assert.deepEqual(validateAgainstJsonSchema(demoPlan, schema), [], "legacy plan without performance remains valid");
  const withPerf = { ...demoPlan, performance: { target_tier: "tier-2gb-entry", target_fps: 30, mode: "enforce" } };
  assert.deepEqual(validateAgainstJsonSchema(withPerf, schema), []);
  const offMode = { ...demoPlan, performance: { mode: "off" } };
  assert.ok(validateAgainstJsonSchema(offMode, schema).length > 0, "mode off is not provided");
  const blankReason = { ...demoPlan, performance: { not_applicable_reason: "   " } };
  assert.ok(validateAgainstJsonSchema(blankReason, schema).length > 0, "blank opt-out reason is rejected");
  const zeroBudget = { ...demoPlan, performance: { p99_ms_max: 0 } };
  assert.ok(validateAgainstJsonSchema(zeroBudget, schema).length > 0, "p99_ms_max must be positive");
});

// v3.6.0 phase 4: PERF gate wiring — verify lanes enforce health.perf,
// matrix schema 1.1, legacy matrix migration.
test("v3.6.0 phase 4: verify enforces PERF, warn is INCOMPLETE, migrate adds PERF not_run", async () => {
  const { root, proj } = makeTempProject("perfgate");
  try {
    const planPath = path.join(proj, "port-plan.json");
    const plan = JSON.parse(fs.readFileSync(planPath, "utf8"));
    plan.performance = { target_tier: "tier-2gb-entry" };
    fs.writeFileSync(planPath, JSON.stringify(plan, null, 2) + "\n", "utf8");

    const healthLog = path.join(root, "health-333.log");
    fs.writeFileSync(
      healthLog,
      [0, 1, 2, 3, 4]
        .map(
          (i) =>
            `PortifyHealth: run=perf1 frame=${100 + i * 60} draws=40 present_err=0 audio_frames=${48000 * (i + 1)} audio_peak=0.3 xrun=0 frame_p99_ms=333 frame_avg_ms=333 state=gameplay`
        )
        .join("\n") + "\n",
      "utf8"
    );

    // Enforce (default): 333 ms median vs tier-2gb 50 ms budget fails verify + PERF.
    const rFail = runCli(["verify", "--project", proj, "--lane", "headless", "--require-perf", "--health-log", healthLog]);
    assert.equal(rFail.status, 1, `3 FPS fixture must FAIL verify, got ${rFail.status}\n${rFail.stdout}`);
    const receipt = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-verify-headless.json"), "utf8"));
    assert.equal(receipt.result, "FAILED");
    assert.ok(receipt.required_checks.includes("health.perf"), "health.perf is a required check");
    const perfCheck = receipt.checks.find((c) => c.id === "health.perf");
    assert.equal(perfCheck.status, "fail");
    assert.match(perfCheck.message, /333/);
    assert.match(perfCheck.message, /50/);
    let matrix = JSON.parse(fs.readFileSync(path.join(proj, "verification-matrix.json"), "utf8"));
    assert.equal(matrix.schema_version, "1.2"); // v3.11.0: per-gate device provenance
    assert.equal(matrix.gates.PERF.status, "fail");
    assert.equal(matrix.gates.PERF.receipt, "gate-verify-headless.json");
    assert.equal(matrix.gates.SOAK.status, "not_run", "perf never writes SOAK");
    assert.equal(matrix.playable_ok, false);

    // Warn mode: receipt INCOMPLETE (never PASSED), PERF gate not rewritten.
    const rWarn = runCli([
      "verify", "--project", proj, "--lane", "headless", "--require-perf", "--health-log", healthLog, "--perf-mode", "warn",
    ]);
    assert.equal(rWarn.status, 3, `warn mode must be INCOMPLETE, got ${rWarn.status}\n${rWarn.stdout}`);
    const warnReceipt = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-verify-headless.json"), "utf8"));
    assert.equal(warnReceipt.result, "INCOMPLETE");
    assert.equal(warnReceipt.checks.find((c) => c.id === "health.perf").status, "warn");
    matrix = JSON.parse(fs.readFileSync(path.join(proj, "verification-matrix.json"), "utf8"));
    assert.equal(matrix.gates.PERF.status, "fail", "warn mode does not rewrite PERF");

    // Invalid perf flags are refused, not silently enforced.
    assert.equal(runCli(["verify", "--project", proj, "--lane", "headless", "--perf-mode", "off"]).status, 2);

    // Legacy 1.0 matrix: migrate adds PERF not_run with provenance, playable_ok lapses.
    const legacy = {
      schema_version: "1.0",
      game_id: "perfgate",
      gates: Object.fromEntries(
        ["BOOT", "VISUAL", "INPUT", "AUDIO", "VIDEO", "LIFECYCLE", "PARITY", "SOAK"].map((g) => [
          g,
          { status: "pass", reason: "ok", repo_commit: "abc1234" },
        ])
      ),
      human_signoff: { approved: true, reviewer: "QA", repo_commit: "abc1234" },
      playable_ok: true,
    };
    fs.writeFileSync(path.join(proj, "verification-matrix.json"), JSON.stringify(legacy, null, 2) + "\n", "utf8");
    const { migrateArtifacts, inspectArtifacts } = await import("../lib/migrate.mjs");
    assert.equal(inspectArtifacts(proj).find((a) => a.file === "verification-matrix.json").status, "older");
    const migrated = migrateArtifacts(proj);
    assert.equal(migrated.ok, true, JSON.stringify(migrated.errors));
    matrix = JSON.parse(fs.readFileSync(path.join(proj, "verification-matrix.json"), "utf8"));
    assert.equal(matrix.schema_version, "1.2"); // v3.11.0 migrate target (provenance unknown, never invented physical)
    assert.equal(matrix.migrated_from, "1.0");
    assert.equal(matrix.gates.BOOT.device_class, "unknown");
    assert.equal(matrix.gates.PERF.status, "not_run", "migration never invents a PERF pass");
    assert.equal(matrix.playable_ok, false, "pre-PERF playable_ok lapses");
    assert.equal(inspectArtifacts(proj).find((a) => a.file === "verification-matrix.json").status, "current");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// v3.6.0 phase 5: claims lint covers smoothness claims; docs/version sync.
test("v3.6.0 phase 5: smooth claims need a PASSED verify receipt; 3.6.0 docs in sync", async () => {
  const { lintClaims } = await import("../lib/claims.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-claims-perf-"));
  try {
    fs.writeFileSync(path.join(root, "NOTES.md"), "The port runs smooth at 60 fps now.\nIt is not smooth yet on Mali.\n", "utf8");
    const flagged = lintClaims(root);
    assert.ok(
      flagged.findings.some((f) => f.claim === "smooth" && f.line === 1),
      "unsupported smooth/60 fps claim is flagged"
    );
    assert.ok(!flagged.findings.some((f) => f.line === 2), "negated smoothness claim is ignored");
    fs.mkdirSync(path.join(root, "receipts"), { recursive: true });
    fs.writeFileSync(path.join(root, "receipts", "gate-verify.json"), JSON.stringify({ result: "PASSED" }) + "\n", "utf8");
    assert.equal(lintClaims(root).findings.length, 0, "PASSED verify receipt supports the claim");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }

  const repoRoot = path.resolve(__dirname, "..");
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  assert.equal(pkg.version, "3.12.0"); // v3.12.0 toolchain adapters & maturity honesty
  for (const rel of ["README.md", "SPEC.md", "docs/TUTORIAL.md", "bin/portify.mjs"]) {
    assert.ok(fs.readFileSync(path.join(repoRoot, rel), "utf8").includes("v3.12.0"), `${rel} header is v3.12.0`);
  }
  const changelog = fs.readFileSync(path.join(repoRoot, "CHANGELOG.md"), "utf8");
  assert.match(changelog, /## 3\.6\.0/);
  assert.match(changelog, /enforce/i);
  const playbook = fs.readFileSync(path.join(repoRoot, "references", "performance.md"), "utf8");
  assert.match(playbook, /frame_p99_ms/);
  assert.match(playbook, /provisional/i, "budget numbers are marked provisional");
  assert.match(playbook, /not.*written|never invented/i, "Mali quirk absence is stated, not invented");
  const skill = fs.readFileSync(path.join(repoRoot, "SKILL.md"), "utf8");
  assert.match(skill, /9-Gate Verification Matrix/);
  assert.match(skill, /references\/performance\.md/);
});

// v3.7.0 Input Honesty: encrypted PlayStation PKG detection (bare, in ZIP
// stored/deflated, with/without license), misnamed-.pkg sabotage, and the
// no-source doctor cap. Fixtures are synthetic headers only — no game data.
test("v3.7.0: encrypted Vita PKG (bare and in ZIP) is BLOCKED_PROVEN missing_input", async () => {
  const { detectPsPkg } = await import("../lib/probes.mjs");
  const detected = detectPsPkg(syntheticVitaPkg().subarray(0, 0x100));
  assert.equal(detected.platform, "ps-vita");
  assert.equal(detected.titleId, "PCSG00406");
  assert.equal(detectPsPkg(Buffer.from("not a pkg")), null);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-pkg-"));
  try {
    const project = path.join(root, "proj");
    let res = runCli(["init", "--dir", project, "--id", "pkg-test", "--from", "ps-vita", "--to", "windows-x64", "--path", "embedded-emulator"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const pkg = syntheticVitaPkg();
    const cases = {
      "game.pkg": pkg,
      "deflated.zip": makeZip([{ name: "obfuscated.pkg", data: pkg, method: 8, level: 0 }]),
      "stored.zip": makeZip([{ name: "game.pkg", data: pkg, method: 0 }]),
    };
    for (const [name, bytes] of Object.entries(cases)) {
      const src = path.join(root, name);
      fs.writeFileSync(src, bytes);
      res = runCli(["doctor", "--project", project, "--source", src]);
      assert.equal(res.status, 1, `${name} doctor must fail\n${res.stdout}`);
      assert.match(res.stdout, /BLOCKED_PROVEN/);
      assert.match(res.stdout, /PCSG00406/, `${name} content ID is reported`);
      const receipt = JSON.parse(fs.readFileSync(path.join(project, "receipts", "gate-doctor.json"), "utf8"));
      assert.equal(receipt.feasibility, "blocked_proven");
      const blocker = receipt.blockers.find((b) => b.signature === "encrypted-pkg-no-license");
      assert.ok(blocker, `${name} blocker present`);
      assert.equal(blocker.status, "BLOCKED_PROVEN");
      assert.equal(blocker.proof.type, "missing_input");
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.7.0: PKG with license is CONDITIONAL; misnamed .pkg is not blocked", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-pkg-lic-"));
  try {
    const project = path.join(root, "proj");
    let res = runCli(["init", "--dir", project, "--id", "pkg-lic", "--from", "ps-vita", "--to", "windows-x64", "--path", "embedded-emulator"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const pkg = syntheticVitaPkg();
    const withLicense = path.join(root, "with-license.zip");
    fs.writeFileSync(
      withLicense,
      makeZip([
        { name: "game.pkg", data: pkg, method: 8 },
        { name: "sce_sys/package/work.bin", data: Buffer.alloc(512, 1), method: 8 },
      ])
    );
    res = runCli(["doctor", "--project", project, "--source", withLicense]);
    assert.equal(res.status, 0, res.stdout);
    assert.match(res.stdout, /CONDITIONAL/);
    assert.match(res.stdout, /doctor\.ps-pkg-license/);
    assert.doesNotMatch(res.stdout, /BLOCKED_PROVEN/);

    const fake = path.join(root, "fake.zip");
    fs.writeFileSync(fake, makeZip([{ name: "game.pkg", data: Buffer.from("plain text, not a pkg"), method: 8 }]));
    res = runCli(["doctor", "--project", project, "--source", fake]);
    assert.equal(res.status, 0, res.stdout);
    assert.match(res.stdout, /doctor\.ps-pkg-invalid/);
    assert.doesNotMatch(res.stdout, /BLOCKED_PROVEN/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.7.0: doctor without --source is capped at CONDITIONAL, never FEASIBLE", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-nosrc-"));
  try {
    const project = path.join(root, "proj");
    let res = runCli(["init", "--dir", project, "--id", "nosrc", "--from", "ps-vita", "--to", "windows-x64", "--path", "embedded-emulator"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    res = runCli(["doctor", "--project", project]);
    assert.match(res.stdout, /doctor\.no-source/);
    assert.match(res.stdout, /Feasibility : CONDITIONAL/);
    assert.doesNotMatch(res.stdout, /Feasibility : FEASIBLE/);
    const receipt = JSON.parse(fs.readFileSync(path.join(project, "receipts", "gate-doctor.json"), "utf8"));
    assert.equal(receipt.feasibility, "conditional");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// v3.7.1: Windows .bat/.cmd tool shims (the SDK's apksigner.bat above all)
// must run through the shell. Direct execFileSync spawn of a .bat throws
// since Node 18.20 (CVE-2024-27980), which verify reported as a false
// "APK signature verification failed" on correctly signed APKs.
test("v3.7.1: execToolSync runs .bat/.cmd shims on Windows, binaries elsewhere", async () => {
  const { execToolSync } = await import("../lib/exec-tool.mjs");
  const { execAdbSync } = await import("../lib/adb.mjs");
  assert.equal(execAdbSync, execToolSync, "execAdbSync stays an alias of the generic helper");

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-exec-tool-"));
  try {
    let toolBin;
    if (process.platform === "win32") {
      toolBin = path.join(root, "apksigner.bat");
      fs.writeFileSync(toolBin, "@echo off\r\necho SHIM-OK %*\r\n", "utf8");
    } else {
      toolBin = path.join(root, "apksigner");
      fs.writeFileSync(toolBin, '#!/bin/sh\necho "SHIM-OK $@"\n', "utf8");
      fs.chmodSync(toolBin, 0o755);
    }
    const apkPath = path.join(root, "path with space", "app.apk");
    const out = execToolSync(toolBin, ["verify", "--verbose", apkPath], { stdio: "pipe" }).toString();
    assert.match(out, /SHIM-OK verify --verbose/);
    assert.ok(out.includes("app.apk"), `apk path reaches the shim: ${out}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }

  // Wiring: every resolveTool() result in verify/tooling goes through the
  // shim-safe helper, never a bare execFileSync that throws on .bat.
  const repoRoot = path.resolve(__dirname, "..");
  for (const rel of ["commands/verify/headless-lane.mjs", "lib/tooling.mjs"]) {
    const src = fs.readFileSync(path.join(repoRoot, rel), "utf8");
    assert.doesNotMatch(src, /execFileSync\((objdumpBin|zipalignBin|apksignerBin|aapt2Bin|glslangBin)/, `${rel} spawns no resolved tool directly`);
    assert.match(src, /execToolSync\(/, `${rel} uses execToolSync`);
  }
  const verifySrc = fs.readFileSync(path.join(repoRoot, "commands/verify/headless-lane.mjs"), "utf8");
  assert.match(verifySrc, /execToolSync\(apksignerBin, \["verify", "--verbose", apkPath\]/);
});

// DEP0190: passing an args array with `shell: true` makes Node join the
// args unescaped and warn. The Windows shim path must build one pre-quoted
// command string instead, quoting the shim path too (SDK paths contain
// spaces) and keeping cmd.exe metacharacters inside quotes.
test("execToolSync shim command is one pre-quoted string (no DEP0190 args array)", async () => {
  const { buildWindowsShimCommand } = await import("../lib/exec-tool.mjs");
  assert.equal(
    buildWindowsShimCommand("C:\\Android SDK\\apksigner.bat", ["verify", "--verbose", "C:\\my apps\\a&b.apk"]),
    '"C:\\Android SDK\\apksigner.bat" verify --verbose "C:\\my apps\\a&b.apk"',
  );
  assert.equal(buildWindowsShimCommand("tool.cmd", []), "tool.cmd");
  assert.equal(
    buildWindowsShimCommand("tool.cmd", ['say "hi"']),
    'tool.cmd "say \\"hi\\""',
  );

  const repoRoot = path.resolve(__dirname, "..");
  const src = fs.readFileSync(path.join(repoRoot, "lib", "exec-tool.mjs"), "utf8");
  assert.match(src, /windowsVerbatimArguments: true/);
  assert.match(src, /"\/d", "\/s", "\/c"/);
  assert.doesNotMatch(src, /\{ \.\.\.options, shell: true \}/);
});

// v3.8.0 Bifrost report wiring: strict schema-v1 validator, doctor evidence
// that never upgrades feasibility, verify evidence refusals. The Mali-G57
// fixture is a real device capture (Infinix X678B, Bifrost 1.5.0 probe);
// negative fixtures are mutations of it.
test("v3.8.0: Bifrost device report validator accepts real Mali-G57 capture, refuses mutations", async () => {
  const { loadBifrostReport, validateBifrostDeviceReport, summarizeBifrostReport } =
    await import("../lib/bifrost-report.mjs");
  const repoRoot = path.resolve(__dirname, "..");
  const fixture = path.join(repoRoot, "test", "fixtures", "bifrost-device-report-mali-g57.json");
  const loaded = loadBifrostReport(fixture);
  assert.equal(loaded.ok, true, loaded.errors.join("; "));
  assert.equal(loaded.summary.gpu_name, "Mali-G57 MC2");
  assert.equal(loaded.summary.synthetic, false);
  assert.equal(loaded.summary.extension_delta, 5);
  assert.equal(loaded.summary.bc_available, true);
  assert.deepEqual(loaded.summary.stub_advertised, []);
  const caps = Object.fromEntries(loaded.summary.capabilities.map((c) => [c.id, c.class]));
  assert.equal(caps.texture_compression_bc, "approx");
  assert.equal(caps.timeline_semaphore, "native", "stock driver has timeline natively");
  assert.equal(caps.dynamic_rendering, "variant");
  assert.equal(caps.fill_mode_non_solid, "stub");
  assert.equal(caps.logic_op, "stub");

  const base = JSON.parse(fs.readFileSync(fixture, "utf8"));
  const mutate = (fn) => { const d = structuredClone(base); fn(d); return validateBifrostDeviceReport(d); };
  assert.ok(mutate((d) => { d.schema_version = 2; }).some((e) => /schema_version/.test(e)), "unknown schema refused");
  assert.ok(mutate((d) => { d.kind = "something-else"; }).some((e) => /kind/.test(e)), "unknown kind refused");
  assert.ok(mutate((d) => { d.device_serial = "ABC123"; }).some((e) => /privacy/.test(e)), "privacy field refused");
  assert.ok(mutate((d) => { d.vendor_id = "arm"; }).some((e) => /vendor_id/.test(e)));
  assert.ok(mutate((d) => { d.native_extensions.push(d.native_extensions[0]); }).some((e) => /duplicates/.test(e)));
  assert.ok(mutate((d) => { d.micro_tests = [{ group: "x", status: "ok" }]; }).some((e) => /micro_tests/.test(e)));

  const stubbed = structuredClone(base);
  stubbed.bifrost.fillModeNonSolid = true;
  assert.deepEqual(summarizeBifrostReport(stubbed).stub_advertised, ["fill_mode_non_solid"]);
  const noBc = structuredClone(base);
  noBc.bifrost.textureCompressionBC = false;
  assert.equal(summarizeBifrostReport(noBc).bc_available, false);
});

test("v3.8.0: doctor --bifrost-report adds evidence, never upgrades the no-source cap", async () => {
  const repoRoot = path.resolve(__dirname, "..");
  const fixture = path.join(repoRoot, "test", "fixtures", "bifrost-device-report-mali-g57.json");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-bifrost-doctor-"));
  try {
    const project = path.join(root, "proj");
    let res = runCli(["init", "--dir", project, "--id", "bifrost-doctor", "--from", "windows-x64", "--to", "android-arm64", "--path", "compat-layer"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    res = runCli(["doctor", "--project", project, "--bifrost-report", fixture]);
    assert.match(res.stdout, /doctor\.bifrost-report/);
    assert.match(res.stdout, /Mali-G57 MC2/);
    assert.match(res.stdout, /Feasibility : CONDITIONAL/, "report alone must not lift the no-source cap");
    const receipt = JSON.parse(fs.readFileSync(path.join(project, "receipts", "gate-doctor.json"), "utf8"));
    assert.equal(receipt.bifrost_report.gpu_name, "Mali-G57 MC2");
    assert.equal(receipt.bifrost_report.extension_delta, 5);

    const bad = path.join(root, "bad.json");
    fs.writeFileSync(bad, JSON.stringify({ schema_version: 99, kind: "bifrost-device-report" }), "utf8");
    res = runCli(["doctor", "--project", project, "--bifrost-report", bad]);
    assert.match(res.stdout, /Bifrost device report refused/);
    assert.notEqual(res.status, 0, "refused report fails doctor");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.8.0: verify --bifrost-report refuses synthetic, stub-advertised, and GPU mismatch", async () => {
  const repoRoot = path.resolve(__dirname, "..");
  const fixture = path.join(repoRoot, "test", "fixtures", "bifrost-device-report-mali-g57.json");
  const base = JSON.parse(fs.readFileSync(fixture, "utf8"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-bifrost-verify-"));
  try {
    const project = path.join(root, "proj");
    let res = runCli(["init", "--dir", project, "--id", "bifrost-verify", "--from", "windows-x64", "--to", "android-arm64", "--path", "compat-layer"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);

    res = runCli(["verify", "--project", project, "--bifrost-report", fixture, "--expect-gpu", "Mali-G57"]);
    assert.match(res.stdout, /\[PASS\] verify\.bifrost-report/);
    const receipt = JSON.parse(fs.readFileSync(path.join(project, "receipts", "gate-verify-headless.json"), "utf8"));
    assert.equal(receipt.bifrost_report.gpu_name, "Mali-G57 MC2");

    res = runCli(["verify", "--project", project, "--bifrost-report", fixture, "--expect-gpu", "Adreno"]);
    assert.match(res.stdout, /GPU mismatch/);
    assert.equal(res.status, 1);

    const synthetic = path.join(root, "synthetic.json");
    fs.writeFileSync(synthetic, JSON.stringify({ ...base, synthetic: true }), "utf8");
    res = runCli(["verify", "--project", project, "--bifrost-report", synthetic]);
    assert.match(res.stdout, /synthetic/);
    assert.equal(res.status, 1);

    const stubbed = structuredClone(base);
    stubbed.bifrost.logicOp = true;
    const stubFile = path.join(root, "stub.json");
    fs.writeFileSync(stubFile, JSON.stringify(stubbed), "utf8");
    res = runCli(["verify", "--project", project, "--bifrost-report", stubFile]);
    assert.match(res.stdout, /stub-class/);
    assert.equal(res.status, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});


// v3.9.0 phase 1: auditable tool/evidence contracts. These tests are
// intentionally red until phases 2-6 land; fixtures are synthetic and
// generated in temp directories only.
