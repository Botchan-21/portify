/** container-index: v3.10.1 container-index, smoke-boot, extractors, patch bundles, asset risk.
 * Split verbatim from test/portify.test.mjs in v3.11.1 Phase C. */
import test from "node:test";
import { assert, fs, path, os, spawnSync, sha256Text, runCli, installMockAdbShim, makeTempProject, makeZip, makePck, makeRpa3 } from "./helpers.mjs";

test("v3.10.1 sabotage: APK with .rpa inside fails container-index; headless without --apk is INCOMPLETE", () => {
  const { root, proj } = makeTempProject("rpainside", ["--from", "windows-x64", "--path", "engine-runtime-swap", "--template", "renpy", "--mode", "bundled-standalone"]);
  try {
    const apk = path.join(root, "game.apk");
    fs.writeFileSync(apk, makeZip([
      { name: "AndroidManifest.xml", data: Buffer.from("<manifest/>"), method: 0 },
      { name: "assets/game/archive.rpa", data: makeRpa3([{ name: "script.rpyc", data: Buffer.from("synthetic") }]), method: 0 },
    ]));
    const r = runCli(["verify", "--project", proj, "--lane", "headless", "--apk", apk]);
    assert.notEqual(r.status, 0, `APK with .rpa inside must not pass headless\n${r.stdout}`);
    const rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-verify-headless.json"), "utf8"));
    assert.ok(rec.required_checks.includes("verify.container-index"), "container-index is required");
    const ci = rec.checks.find((c) => c.id === "verify.container-index");
    assert.equal(ci.status, "fail");
    assert.match(ci.message, /archive\.rpa/);
    assert.match(ci.repair_hint || "", /loose/i);

    const rNoApk = runCli(["verify", "--project", proj, "--lane", "headless"]);
    assert.equal(rNoApk.status, 3, `headless Android without --apk must be INCOMPLETE, got ${rNoApk.status}\n${rNoApk.stdout}`);
    const rec2 = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-verify-headless.json"), "utf8"));
    assert.equal(rec2.result, "INCOMPLETE");
    assert.equal(rec2.boot, "untested");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.10.1 sabotage: stale Godot sparsepck index size fails container-index by name", () => {
  const { root, proj } = makeTempProject("sparsepck", ["--from", "windows-x64", "--path", "engine-runtime-swap", "--template", "godot4", "--mode", "bundled-standalone"]);
  try {
    const script = Buffer.from("extends Node\n# patched script, longer than the index remembers\n");
    const sparse = makePck([{ path: "res://main.gd", data: script, size: script.length - 20 }]);
    const apk = path.join(root, "game.apk");
    fs.writeFileSync(apk, makeZip([
      { name: "AndroidManifest.xml", data: Buffer.from("<manifest/>"), method: 0 },
      { name: "assets.sparsepck", data: sparse, method: 0 },
      { name: "assets/main.gd", data: script, method: 0 },
    ]));
    const r = runCli(["verify", "--project", proj, "--lane", "headless", "--apk", apk]);
    assert.notEqual(r.status, 0, `stale sparsepck must not pass headless\n${r.stdout}`);
    const rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-verify-headless.json"), "utf8"));
    const ci = rec.checks.find((c) => c.id === "verify.container-index");
    assert.equal(ci.status, "fail");
    assert.match(ci.message, /main\.gd/);
    assert.match(ci.message, new RegExp(`${script.length - 20}`));
    assert.match(ci.message, new RegExp(`${script.length}`));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.10.1 sabotage: doctor does not crash with an APK at the --source root", () => {
  const { root, proj } = makeTempProject("doctorapk");
  try {
    const src = path.join(root, "src-with-apk");
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, "bundled.apk"), makeZip([
      { name: "AndroidManifest.xml", data: Buffer.from("<manifest/>"), method: 0 },
      { name: "lib/armeabi-v7a/libgame.so", data: Buffer.from("synthetic"), method: 0 },
    ]));
    const r = runCli(["doctor", "--project", proj, "--source", src]);
    assert.doesNotMatch(`${r.stdout}\n${r.stderr}`, /RangeError|Buffer\.alloc/, `doctor must not crash on APK input\n${r.stdout}\n${r.stderr}`);
    assert.ok(fs.existsSync(path.join(proj, "receipts", "gate-doctor.json")), "doctor receipt written");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.10.1 sabotage: UI-only localization cannot pass while detected dialogue is uncovered", () => {
  const { root, proj } = makeTempProject("loccoverage", ["--localization", "translated", "--from-lang", "en", "--to-lang", "id"]);
  try {
    assert.equal(runCli(["loc", "init", "--project", proj, "--from", "en", "--to", "id"]).status, 0);
    const locPath = path.join(proj, "localization.json");
    const loc = JSON.parse(fs.readFileSync(locPath, "utf8"));
    const ev = (ctx, at, target) => ({ context_id: ctx, actor: "synthetic", at, target_sha256: sha256Text(target) });
    loc.entries = Array.from({ length: 46 }, (_, i) => {
      const target = `Teks UI ${i}`;
      return {
        id: `ui-${i}`, speaker: "", source: `UI text ${i}`, target, tokens: [],
        box: { width_px: 440, max_lines: 3, font: "main" }, max_bytes: null,
        source_sha256: sha256Text(`UI text ${i}`), target_sha256: sha256Text(target),
        status: { pass1: "done", pass2: "done", pass3: "done" },
        pass_evidence: {
          pass1: ev("ctx-a", "2026-12-23T00:00:00Z", target),
          pass2: ev("ctx-b", "2026-12-23T01:00:00Z", target),
          pass3: ev("ctx-c", "2026-12-23T02:00:00Z", target),
        },
      };
    });
    loc.extraction = { engine: "renpy", detected_strings: 8461, sources_read: ["game/script.rpy"] };
    loc.human_signoff = { approved: true, reviewer: "Synthetic Reviewer", date: "2026-12-23" };
    fs.writeFileSync(locPath, JSON.stringify(loc, null, 2) + "\n", "utf8");
    const r = runCli(["loc", "verify", "--project", proj]);
    assert.equal(r.status, 3, `uncovered dialogue must be INCOMPLETE (exit 3), got ${r.status}\n${r.stdout}`);
    const rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-loc.json"), "utf8"));
    assert.equal(rec.result, "INCOMPLETE");
    assert.ok(rec.required_checks.includes("loc.coverage"), "loc.coverage is required");
    const cov = rec.checks.find((c) => c.id === "loc.coverage");
    assert.notEqual(cov.status, "pass");
    assert.match(cov.message, /8461/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.10.1 sabotage: engine crash patterns are classified with a repair hint", async () => {
  const { classifyCrashLog } = await import("../lib/crash-classify.mjs");
  const cases = [
    ["renpy", "Exception: LabelNotFound: label 'start' not found"],
    ["renpy", "error: decompressing tokenizer buffer failed"],
    ["godot", "ERROR: Failed to load sparsepck entry res://main.gd (size mismatch)"],
    ["native", "java.lang.UnsatisfiedLinkError: dlopen failed: library not found"],
  ];
  for (const [engine, line] of cases) {
    const hits = classifyCrashLog(line);
    assert.ok(hits.length >= 1, `${line} must be classified`);
    assert.equal(hits[0].engine, engine);
    assert.ok(hits[0].repair_hint.length > 10, "repair hint present");
  }
  assert.equal(classifyCrashLog("all quiet, game running").length, 0);
});

test("v3.10.1 phase 1: doctor detects APK ABI past a >64KB central directory and survives giant tables", async () => {
  const { detectApkArm32Only } = await import("../lib/probes.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-test-"));
  try {
    const entries = [{ name: "AndroidManifest.xml", data: Buffer.from("<manifest/>"), method: 0 }];
    for (let i = 0; i < 3000; i++) entries.push({ name: `assets/padding/entry-${i}.txt`, data: Buffer.from("x"), method: 0 });
    entries.push({ name: "lib/armeabi-v7a/libgame.so", data: Buffer.from("synthetic"), method: 0 });
    const apk = path.join(root, "big.apk");
    fs.writeFileSync(apk, makeZip(entries));
    const detected = detectApkArm32Only(apk);
    assert.ok(detected, "APK detected via central directory");
    assert.equal(detected.arm32Only, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  const { root: root2, proj } = makeTempProject("doctorbigcsv");
  try {
    fs.writeFileSync(path.join(proj, "huge.csv"), "a,b\r\n" + "x,y\n".repeat(800000), "utf8");
    const r = runCli(["doctor", "--project", proj]);
    assert.ok(fs.existsSync(path.join(proj, "receipts", "gate-doctor.json")), `doctor completes with giant csv\n${r.stdout}\n${r.stderr}`);
  } finally {
    fs.rmSync(root2, { recursive: true, force: true });
  }
});

test("v3.10.1 phase 2: clean loose-files APK passes container-index; duplicate and CRC-corrupt entries fail by name", async () => {
  const { inspectContainerIndex, parseRpaIndex } = await import("../lib/container-index.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-test-"));
  try {
    const clean = path.join(root, "clean.apk");
    fs.writeFileSync(clean, makeZip([
      { name: "AndroidManifest.xml", data: Buffer.from("<manifest/>"), method: 0 },
      { name: "assets/game/script.rpyc", data: Buffer.from("synthetic loose script"), method: 8 },
      { name: "assets.sparsepck", data: makePck([{ path: "res://main.gd", data: Buffer.from("extends Node\n") }]), method: 0 },
      { name: "assets/main.gd", data: Buffer.from("extends Node\n"), method: 0 },
    ]));
    assert.equal(inspectContainerIndex(clean).status, "pass", inspectContainerIndex(clean).summary);

    const dup = path.join(root, "dup.apk");
    fs.writeFileSync(dup, makeZip([
      { name: "assets/a.txt", data: Buffer.from("one"), method: 0 },
      { name: "assets/a.txt", data: Buffer.from("two"), method: 0 },
    ]));
    const dupRes = inspectContainerIndex(dup);
    assert.equal(dupRes.status, "fail");
    assert.match(dupRes.summary, /duplicate.*assets\/a\.txt/);

    const corrupt = Buffer.from(makeZip([{ name: "assets/a.txt", data: Buffer.from("hello world"), method: 0 }]));
    corrupt[30 + "assets/a.txt".length] ^= 0xff; // flip payload byte, index CRC now lies
    const corruptPath = path.join(root, "corrupt.apk");
    fs.writeFileSync(corruptPath, corrupt);
    const corruptRes = inspectContainerIndex(corruptPath);
    assert.equal(corruptRes.status, "fail");
    assert.match(corruptRes.summary, /CRC mismatch/);

    const rpa = parseRpaIndex(makeRpa3([{ name: "script.rpyc", data: Buffer.from("abc") }, { name: "gui.rpyc", data: Buffer.from("defg") }]));
    assert.equal(rpa.ok, true, rpa.error);
    assert.deepEqual(rpa.files.map((f) => [f.path, f.size]), [["script.rpyc", 3], ["gui.rpyc", 4]]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.10.1 phase 3: smoke-boot install+launch+classify via mock adb; headless label says boot untested", () => {
  const { root, proj } = makeTempProject("smokeboot");
  try {
    const mockBin = path.join(root, "mock-bin");
    fs.mkdirSync(mockBin, { recursive: true });
    const logFile = path.join(root, "adb-argv.log");
    fs.writeFileSync(path.join(mockBin, "adb"),
      `#!${process.execPath}\nconst fs = require("node:fs");\nconst args = process.argv.slice(2).join(" ");\nfs.appendFileSync(${JSON.stringify(logFile)}, args + "\\n");\nif (args === "devices") process.stdout.write("List of devices attached\\nMOCKDEV05\\tdevice\\n");\nelse if (args.includes("getconf PAGE_SIZE")) process.stdout.write("16384\\n");\nelse if (args.includes("pm path")) process.stdout.write("package:/data/app/id.portify.smokeboot/base.apk\\n");\nelse if (args.includes("dumpsys window")) process.stdout.write("  mCurrentFocus=Window{a u0 com.android.launcher3/com.android.launcher3.Launcher}\\n");\nelse if (args.includes("install -r")) process.stdout.write("Success\\n");\nelse if (args.includes("shell ps -A")) process.stdout.write("USER PID PPID VSZ RSS WCHAN ADDR S NAME\\nu0_a100 5001 100 0 0 0 0 S id.portify.smokeboot\\n");\nelse if (args.includes("exec-out screencap")) process.stdout.write(Buffer.alloc(2048, 7));\nelse if (args.includes("PortifyHealth")) { for (let i = 0; i < 5; i++) process.stdout.write("PortifyHealth: run=r1 frame=" + (100 + i * 60) + " draws=40 present_err=0 audio_frames=" + (48000 * (i + 1)) + " audio_peak=0.3 xrun=0 frame_p99_ms=30 state=gameplay\\n"); }\n`,
      { mode: 0o755 });
    installMockAdbShim(mockBin);
    const apk = path.join(root, "game.apk");
    fs.writeFileSync(apk, makeZip([{ name: "AndroidManifest.xml", data: Buffer.from("<manifest/>"), method: 0 }]));
    const env = { PATH: `${mockBin}${path.delimiter}${process.env.PATH}` };
    const r = runCli(["verify", "--project", proj, "--lane", "adb", "--apk", apk, "--install", apk, "--smoke", "--wait", "0", "--tap", "100,200;300,400"], env);
    const rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-verify-adb.json"), "utf8"));
    assert.equal(rec.checks.find((c) => c.id === "verify.adb-install").status, "pass", r.stdout);
    assert.equal(rec.checks.find((c) => c.id === "verify.smoke-boot").status, "pass", r.stdout);
    assert.equal(rec.checks.find((c) => c.id === "verify.crash-classification").status, "pass");
    assert.equal(rec.checks.find((c) => c.id === "verify.input-checkpoints").status, "pass");
    assert.equal(rec.boot, "tested");
    assert.match(fs.readFileSync(logFile, "utf8"), /install -r/);
    assert.match(fs.readFileSync(logFile, "utf8"), /input tap 100 200/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.10.1 phase 4: Ren'Py/Godot extractors emit chunks; same-context chunk evidence fails; text images gate", () => {
  const { root, proj } = makeTempProject("locextract", ["--localization", "translated", "--from-lang", "en", "--to-lang", "id"]);
  try {
    const renpySrc = path.join(root, "renpy-src", "game");
    fs.mkdirSync(renpySrc, { recursive: true });
    fs.writeFileSync(path.join(renpySrc, "script.rpy"), 'label start:\n    e "Hello there, traveler."\n    "Narration line one."\n    e "Second line here."\n', "utf8");
    let r = runCli(["loc", "extract", "--engine", "renpy", "--source", path.join(root, "renpy-src"), "--project", proj, "--from", "en", "--to", "id"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    let loc = JSON.parse(fs.readFileSync(path.join(proj, "localization.json"), "utf8"));
    assert.equal(loc.schema_version, "1.2");
    assert.equal(loc.extraction.detected_strings, 3);
    assert.equal(loc.chunks.length, 1);
    assert.equal(loc.chunks[0].string_count, 3);
    assert.equal(loc.chunks[0].status.pass1, "pending");

    const godotSrc = path.join(root, "godot-src");
    fs.mkdirSync(godotSrc, { recursive: true });
    fs.writeFileSync(path.join(godotSrc, "translations.csv"), "keys,en,id\nHELLO,Hello,Halo\nBYE,Goodbye,Sampai jumpa\n", "utf8");
    fs.writeFileSync(path.join(godotSrc, "main.gd"), 'extends Node\nfunc _ready():\n\tprint(tr("START_GAME"))\n', "utf8");
    r = runCli(["loc", "extract", "--engine", "godot", "--source", godotSrc, "--project", proj, "--from", "en", "--to", "id", "--force"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    loc = JSON.parse(fs.readFileSync(path.join(proj, "localization.json"), "utf8"));
    assert.equal(loc.extraction.detected_strings, 3);

    // Complete the chunk honestly except pass2 reuses pass1 context.
    const targetHash = loc.chunks[0].target_sha256;
    for (const chunk of loc.chunks) {
      chunk.status = { pass1: "done", pass2: "done", pass3: "done" };
      chunk.pass_evidence = {
        pass1: { context_id: "ctx-a", actor: "synthetic", at: "2026-12-23T00:00:00Z", target_sha256: chunk.target_sha256 },
        pass2: { context_id: "ctx-a", actor: "synthetic", at: "2026-12-23T01:00:00Z", target_sha256: chunk.target_sha256 },
        pass3: { context_id: "ctx-c", actor: "synthetic", at: "2026-12-23T02:00:00Z", target_sha256: chunk.target_sha256 },
      };
    }
    assert.ok(targetHash);
    loc.text_images = [{ path: "images/title.png", status: "pending" }];
    loc.human_signoff = { approved: true, reviewer: "Synthetic Reviewer", date: "2026-12-23" };
    fs.writeFileSync(path.join(proj, "localization.json"), JSON.stringify(loc, null, 2) + "\n", "utf8");
    r = runCli(["loc", "verify", "--project", proj]);
    assert.equal(r.status, 1, `same-context chunk evidence must FAIL\n${r.stdout}`);
    const rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-loc.json"), "utf8"));
    assert.equal(rec.checks.find((c) => c.id === "loc.context-separation").status, "fail");
    assert.equal(rec.checks.find((c) => c.id === "loc.coverage").status, "pass");
    assert.notEqual(rec.checks.find((c) => c.id === "loc.text-images").status, "pass");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.10.1 phase 5: patch-bundle fixes stale sparsepck; wrong-sha and native entries refused", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-test-"));
  try {
    const script = Buffer.from("extends Node\n# patched, longer\n");
    const stale = makePck([{ path: "res://main.gd", data: script, size: script.length - 10 }]);
    const apk = path.join(root, "game.apk");
    fs.writeFileSync(apk, makeZip([
      { name: "AndroidManifest.xml", data: Buffer.from("<manifest/>"), method: 0 },
      { name: "assets.sparsepck", data: stale, method: 0 },
      { name: "assets/main.gd", data: script, method: 0 },
    ]));
    const entriesDir = path.join(root, "entries");
    fs.mkdirSync(entriesDir, { recursive: true });
    fs.writeFileSync(path.join(entriesDir, "assets.sparsepck"), makePck([{ path: "res://main.gd", data: script }]));
    const bundle = path.join(root, "bundle");
    let r = runCli(["patch", "create", "--apk", apk, "--entries", entriesDir, "--out", bundle]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(fs.existsSync(path.join(bundle, "apply.mjs")));
    const manifest = JSON.parse(fs.readFileSync(path.join(bundle, "manifest.json"), "utf8"));
    assert.equal(manifest.entries[0].name, "assets.sparsepck");

    const patched = path.join(root, "patched.apk");
    r = runCli(["patch", "apply", "--bundle", bundle, "--apk", apk, "--out", patched]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Container-index after patch: pass/);

    // Standalone apply script agrees.
    const patched2 = path.join(root, "patched2.apk");
    const rApply = spawnSync(process.execPath, [path.join(bundle, "apply.mjs"), apk, patched2], { encoding: "utf8" });
    assert.equal(rApply.status, 0, rApply.stdout + rApply.stderr);

    // Wrong APK sha refused.
    const other = path.join(root, "other.apk");
    fs.writeFileSync(other, makeZip([{ name: "AndroidManifest.xml", data: Buffer.from("<manifest/>"), method: 0 }]));
    r = runCli(["patch", "apply", "--bundle", bundle, "--apk", other, "--out", path.join(root, "nope.apk")]);
    assert.equal(r.status, 1);
    assert.match(r.stderr + r.stdout, /does not match/);

    // Native entry refused at create time.
    const nativeDir = path.join(root, "native-entries", "lib", "arm64-v8a");
    fs.mkdirSync(nativeDir, { recursive: true });
    fs.writeFileSync(path.join(nativeDir, "libgame.so"), Buffer.from("synthetic"));
    r = runCli(["patch", "create", "--apk", apk, "--entries", path.join(root, "native-entries"), "--out", path.join(root, "bundle2")]);
    assert.equal(r.status, 1);
    assert.match(r.stderr + r.stdout, /refusing/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.10.1 phase 6: asset risk checklist names VIDEO/PERF items; dashboard shows coverage honestly", () => {
  const { root, proj } = makeTempProject("assetrisk");
  try {
    const src = path.join(root, "src");
    fs.mkdirSync(src, { recursive: true });
    const png = Buffer.alloc(24);
    png[0] = 0x89; png[1] = 0x50; png[2] = 0x4e; png[3] = 0x47;
    png.writeUInt32BE(1920, 16);
    png.writeUInt32BE(3240, 20);
    fs.writeFileSync(path.join(src, "background.png"), png);
    fs.writeFileSync(path.join(src, "intro.webm"), Buffer.from("synthetic V_VP9 marker"));
    const r = runCli(["doctor", "--project", proj, "--source", src, "--tier", "tier-4gb-mid"]);
    const rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-doctor.json"), "utf8"));
    const check = rec.checks.find((c) => c.id === "doctor.asset-risk-checklist");
    assert.ok(check, `asset-risk checklist present\n${r.stdout}`);
    assert.match(check.message, /1920x3240/);
    assert.match(check.message, /\[PERF\]/);
    assert.match(check.message, /\[VIDEO\].*VP9/);
    assert.ok(rec.asset_risk_checklist.length >= 2);

    // Dashboard without coverage data must say so, not claim standard.
    const outHtml = path.join(proj, "dash.html");
    assert.equal(runCli(["report", "--project", proj, "--out", outHtml]).status, 0);
    const html = fs.readFileSync(outHtml, "utf8");
    assert.match(html, /unmeasured_gates/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.10.1 phase 7 dogfood: Ren'Py loose passes, Godot stale sparsepck patched, coverage via chunks", () => {
  const { root, proj } = makeTempProject("dogfood3101", ["--from", "windows-x64", "--path", "engine-runtime-swap", "--template", "renpy", "--mode", "bundled-standalone", "--localization", "translated", "--from-lang", "en", "--to-lang", "id"]);
  try {
    // Ren'Py loose-files APK: container-index passes, boot labeled untested.
    const renpyApk = path.join(root, "renpy.apk");
    fs.writeFileSync(renpyApk, makeZip([
      { name: "AndroidManifest.xml", data: Buffer.from("<manifest/>"), method: 0 },
      { name: "assets/game/script.rpyc", data: Buffer.from("synthetic loose"), method: 8 },
    ]));
    let r = runCli(["verify", "--project", proj, "--lane", "headless", "--apk", renpyApk]);
    let rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-verify-headless.json"), "utf8"));
    assert.equal(rec.checks.find((c) => c.id === "verify.container-index").status, "pass", r.stdout);
    assert.equal(rec.boot, "untested");

    // Godot stale sparsepck rejected, patch-bundle fixes it.
    const script = Buffer.from("extends Node\n# longer patched script\n");
    const godotApk = path.join(root, "godot.apk");
    fs.writeFileSync(godotApk, makeZip([
      { name: "AndroidManifest.xml", data: Buffer.from("<manifest/>"), method: 0 },
      { name: "assets.sparsepck", data: makePck([{ path: "res://main.gd", data: script, size: 5 }]), method: 0 },
      { name: "assets/main.gd", data: script, method: 0 },
    ]));
    r = runCli(["verify", "--project", proj, "--lane", "headless", "--apk", godotApk]);
    assert.notEqual(r.status, 0, r.stdout);
    const entriesDir = path.join(root, "fix-entries");
    fs.mkdirSync(entriesDir, { recursive: true });
    fs.writeFileSync(path.join(entriesDir, "assets.sparsepck"), makePck([{ path: "res://main.gd", data: script }]));
    assert.equal(runCli(["patch", "create", "--apk", godotApk, "--entries", entriesDir, "--out", path.join(root, "bundle")]).status, 0);
    assert.equal(runCli(["patch", "apply", "--bundle", path.join(root, "bundle"), "--apk", godotApk, "--out", path.join(root, "godot-fixed.apk")]).status, 0);

    // Dialogue-scale coverage via chunks: 8000 detected, chunk covers all.
    const loc = {
      schema_version: "1.2", game_id: "dogfood3101", source_lang: "en", target_lang: "id",
      pass3_mode: "pass3_layout_lqa", fonts: {}, glossary: [], character_voices: [],
      human_signoff: { approved: true, reviewer: "Synthetic Reviewer", date: "2026-12-23" },
      extraction: { engine: "renpy", detected_strings: 8000, sources_read: ["game/script.rpy"] },
      coverage: { detected_total: 8000, not_applicable: [] },
      chunks: [{
        id: "renpy-chunk-0001", source_ref: "game/script.rpy", string_count: 8000,
        source_sha256: sha256Text("source"), target_sha256: sha256Text("target"),
        status: { pass1: "done", pass2: "done", pass3: "done" },
        pass_evidence: {
          pass1: { context_id: "ctx-a", actor: "t", at: "2026-12-23T00:00:00Z", target_sha256: sha256Text("target") },
          pass2: { context_id: "ctx-b", actor: "e", at: "2026-12-23T01:00:00Z", target_sha256: sha256Text("target") },
          pass3: { context_id: "ctx-c", actor: "l", at: "2026-12-23T02:00:00Z", target_sha256: sha256Text("target") },
        },
      }],
      text_images: [{ path: "images/title.png", status: "verified" }],
      entries: [],
    };
    fs.writeFileSync(path.join(proj, "localization.json"), JSON.stringify(loc, null, 2) + "\n", "utf8");
    r = runCli(["loc", "verify", "--project", proj]);
    assert.equal(r.status, 0, r.stdout);
    rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-loc.json"), "utf8"));
    assert.equal(rec.checks.find((c) => c.id === "loc.coverage").status, "pass");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// v3.11.0 phase 0 sabotage contracts. Each test below was RED on the 3.10.1
// tree and turns green in the phase that closes its gap (field report:
// runtime conformance & device truth, dogfooded on 3.9.0). They are never
// weakened to reach green; new-lib imports are dynamic so the file loads
// while a phase is still unimplemented.
// ---------------------------------------------------------------------------
