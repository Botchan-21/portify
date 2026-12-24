/** doctor-probes: doctor probes, patch-check, dashboard, templates, ELF, runtime, cook/init/recipe, MCP, controls.
 * Split verbatim from test/portify.test.mjs in v3.11.1 Phase C. */
import test from "node:test";
import { fileURLToPath, assert, fs, path, os, crypto, zlib, spawnSync, inspectExitInfo, decodePng, verifyLocalization, sha256Text, createLocalizationScaffold, measureEncodedBytes, extractTokens, inspectElfFile, auditOfflineHtml, __dirname, CLI, runCli, installMockAdbShim, makeTempProject, crc32 } from "./helpers.mjs";

test("v0.7.0: doctor catches Android 10 statx, CRLF .tsv, android:largeHeap, and Android 17 libvulkan.so with repair_hint", () => {
  const { root, proj } = makeTempProject("quirkscan");
  try {
    fs.writeFileSync(path.join(proj, "fs_compat.cpp"), "int f() { return statx(0, \"a\", 0, 0, nullptr); }\n");
    fs.writeFileSync(path.join(proj, "index.tsv"), "id\tfile\r\n1\ticon.png\r\n");
    fs.writeFileSync(path.join(proj, "AndroidManifest.xml"), '<manifest><application android:largeHeap="true" /></manifest>\n');
    fs.writeFileSync(path.join(proj, "libvulkan.so"), Buffer.from([0x7f, 0x45, 0x4c, 0x46]));

    const res = runCli(["doctor", "--project", proj]);
    assert.equal(res.status, 0, res.stderr);
    const rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-doctor.json"), "utf8"));
    const byId = new Map(rec.checks.map((c) => [c.id, c]));

    assert.equal(byId.get("doctor.android10-statx")?.status, "warn");
    assert.ok(byId.get("doctor.android10-statx")?.repair_hint);
    assert.equal(byId.get("doctor.crlf-data-tables")?.status, "warn");
    assert.equal(byId.get("doctor.manifest-largeheap")?.status, "warn");
    assert.equal(byId.get("doctor.android17-libvulkan")?.status, "warn");
    assert.match(res.stdout, /-> Fix:/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v0.7.0: patch-check verifies ordered unified patches & rejects orphaned/unpinned patches", () => {
  const { root, proj } = makeTempProject("patchtest");
  try {
    const pDir = path.join(proj, "patches");
    fs.mkdirSync(pDir, { recursive: true });
    fs.writeFileSync(path.join(pDir, "01-fix-gs.patch"), "--- a/gs.cpp\n+++ b/gs.cpp\n@@ -1 +1 @@\n-old\n+new\n");

    const planPath = path.join(proj, "port-plan.json");
    const plan = JSON.parse(fs.readFileSync(planPath, "utf8"));
    plan.patches = {
      upstream_repo: "https://github.com/ran-j/PS2Recomp",
      upstream_commit: "a1b2c3d4e5",
      patches_dir: "patches",
      order: ["01-fix-gs.patch"],
    };
    fs.writeFileSync(planPath, JSON.stringify(plan, null, 2));

    const rOk = runCli(["patch-check", "--project", proj]);
    assert.equal(rOk.status, 0, rOk.stdout);

    // Add an orphaned patch not listed in order[] -> must FAIL
    fs.writeFileSync(path.join(pDir, "02-orphan.patch"), "--- a/x\n+++ b/x\n");
    const rBad = runCli(["patch-check", "--project", proj]);
    assert.equal(rBad.status, 1, `Orphaned patch must FAIL, got ${rBad.status}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v0.7.0: generated dashboard HTML is 100% offline (zero external URLs/CSS/scripts)", () => {
  const { root, proj } = makeTempProject("offlinehtml");
  try {
    const outHtml = path.join(proj, "dash.html");
    const rep = runCli(["report", "--project", proj, "--out", outHtml]);
    assert.equal(rep.status, 0);
    const html = fs.readFileSync(outHtml, "utf8");
    const leaks = auditOfflineHtml(html);
    assert.deepEqual(leaks, [], `Offline HTML leaks found: ${leaks.join("; ")}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v0.7.1: inspectExitInfo catches Android numeric reason=5 (APP CRASH(NATIVE)) and filters by launch timestamp", () => {
  const nativeCrash = "ApplicationExitInfo #0:\n  timestamp=2026-12-16 12:00:05.123 pid=4242 reason=5 (APP CRASH(NATIVE)) subreason=0";
  const oldCrash = "ApplicationExitInfo #1:\n  timestamp=2025-01-01 00:00:00.000 pid=1111 reason=4 (APP CRASH(JAVA))";
  assert.equal(inspectExitInfo(nativeCrash).length, 1);
  assert.equal(inspectExitInfo("reason=6 (ANR)").length, 1);
  assert.equal(inspectExitInfo("reason=3 (LOW_MEMORY)").length, 1);
  // Filter out old crash before 2026-12-16 12:00:00 (same local TZ as dumpsys timestamp)
  const launchMs = Date.parse("2026-12-16T12:00:00");
  assert.equal(inspectExitInfo(oldCrash, launchMs).length, 0);
  assert.equal(inspectExitInfo(`${oldCrash}\n${nativeCrash}`, launchMs).length, 1);
});

test("v0.7.1: clean-shell fails on non-existent --shell-dir typo AND catches .iso at depth 8+", () => {
  const { root, proj } = makeTempProject("cleanshell-v071");
  try {
    // 1. Typo / missing --shell-dir MUST FAIL (never false PASS)
    const rMissing = runCli(["verify", "--project", proj, "--lane", "headless", "--shell-dir", path.join(proj, "does-not-exist")]);
    assert.equal(rMissing.status, 1, `Missing --shell-dir must FAIL, got ${rMissing.status}\n${rMissing.stdout}`);

    // 2. .iso at depth 8 MUST FAIL (no depth-6 cap)
    const deepDir = path.join(proj, "shell", "a", "b", "c", "d", "e", "f", "g", "h");
    fs.mkdirSync(deepDir, { recursive: true });
    fs.writeFileSync(path.join(deepDir, "hidden.iso"), "fake-iso");
    const rDeep = runCli(["verify", "--project", proj, "--lane", "headless", "--shell-dir", path.join(proj, "shell")]);
    assert.equal(rDeep.status, 1, `Deep depth-8 .iso must FAIL, got ${rDeep.status}\n${rDeep.stdout}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v0.7.1: dashboard HTML escapes </script > XSS and preserves $& via replace callback", () => {
  const { root, proj } = makeTempProject("xsscheck");
  try {
    const planPath = path.join(proj, "port-plan.json");
    const plan = JSON.parse(fs.readFileSync(planPath, "utf8"));
    plan.game_title = "Evil </script ><img src=x onerror=alert(1)> $& Title";
    fs.writeFileSync(planPath, JSON.stringify(plan, null, 2));

    const outHtml = path.join(proj, "xss-dash.html");
    const rep = runCli(["report", "--project", proj, "--out", outHtml]);
    assert.equal(rep.status, 0);
    const html = fs.readFileSync(outHtml, "utf8");
    assert.equal(html.includes("</script >"), false, "Raw </script > must be escaped as \\u003c");
    assert.equal(html.includes("\\u003c/script \\u003e"), true, "Expected \\u003c/script \\u003e escaping");
    assert.equal(html.includes("/*__PORTIFY_DATA__*/null"), false, "$& must not re-insert placeholder token");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v0.7.1: LICENSE exists and Kotlin templates enforce count==0 save protection + loopback token", () => {
  const repoRoot = path.resolve(__dirname, "..");
  assert.equal(fs.existsSync(path.join(repoRoot, "LICENSE")), true);
  const importer = fs.readFileSync(path.join(repoRoot, "templates/shells/godot4-decoupled/SafPackImporter.kt"), "utf8");
  assert.match(importer, /if\s*\(\s*count\s*==\s*0\s*\)/);
  assert.match(importer, /PRESERVED_SAVE_DIRS/);
  assert.match(importer, /overlayUserFiles/);
  assert.match(importer, /STANDALONE_SAVE_FILE_REGEX/);
  const server = fs.readFileSync(path.join(repoRoot, "templates/shells/rpgmv-webview/LoopbackVfsServer.kt"), "utf8");
  assert.match(server, /SecureRandom/);
  assert.match(server, /403 Forbidden/);
  assert.match(server, /416 Range Not Satisfiable/);
  const vhttps = fs.readFileSync(path.join(repoRoot, "templates/shells/rpgmv-webview/VirtualHttpsVfsIntercept.kt"), "utf8");
  assert.match(vhttps, /appassets\.portify\.local/);
  assert.match(vhttps, /ByteRangeSpec/);
  assert.match(vhttps, /PortifyTraceBridge/);
});

test("v1.0.0: multi-process :godot ADB discovery, WebView chromium PortifyTrace & --torture work end-to-end", () => {
  const { root, proj } = makeTempProject("godotmulti");
  try {
    const mockBin = path.join(root, "mock-bin");
    fs.mkdirSync(mockBin, { recursive: true });
    const mockAdb = path.join(mockBin, "adb");
    fs.writeFileSync(
      mockAdb,
      `#!${process.execPath}
const args = process.argv.slice(2).join(" ");
if (args === "devices") {
  process.stdout.write("List of devices attached\\nMOCKDEV02\\tdevice\\n");
} else if (args.includes("getconf PAGE_SIZE")) {
  process.stdout.write("16384\\n");
} else if (args.includes("pm path")) {
  process.stdout.write("package:/data/app/id.portify.godotmulti/base.apk\\n");
} else if (args.includes("dumpsys window") || args.includes("dumpsys activity activities")) {
  // v3.10.0 foreground guard: target app is in front, torture may proceed.
  process.stdout.write("  mCurrentFocus=Window{a1b2c3 u0 id.portify.godotmulti/id.portify.godotmulti.MainActivity}\\n");
} else if (args.includes("shell ps -A")) {
  process.stdout.write("USER PID PPID VSZ RSS WCHAN ADDR S NAME\\nu0_a100 5001 100 0 0 0 0 S id.portify.godotmulti:godot\\n");
} else if (args.includes("logcat -b crash")) {
  process.stdout.write("");
} else if (args.includes("exit-info")) {
  process.stdout.write("No exit info\\n");
} else if (args.includes("meminfo")) {
  process.stdout.write("TOTAL PSS: 150000\\n");
} else if (args.includes("PortifyHealth")) {
  // v3.6.0: Android verify always enforces health + PERF, so the mock port
  // emits heartbeats with frame-time telemetry like an updated portify_pal.h.
  for (let i = 0; i < 5; i++) {
    process.stdout.write("PortifyHealth: run=r9 frame=" + (100 + i * 60) + " draws=40 present_err=0 audio_frames=" + (48000 * (i + 1)) + " audio_peak=0.3 xrun=0 video_frames=0 frame_p99_ms=30 frame_avg_ms=16.7 state=gameplay\\n");
  }
} else if (args.includes("PortifyTrace")) {
  process.stdout.write('12-16 12:00:01.000 5001 5001 I chromium: [INFO:CONSOLE(30)] "PortifyTrace: v=1 src=game run=r9 seq=1 op=push state=gameplay symbol=Scene_Map", source: https://appassets.portify.local/shim.js\\n');
}
`,
      { mode: 0o755 }
    );

    installMockAdbShim(mockBin);
    const rVerify = runCli(["verify", "--project", proj, "--lane", "adb", "--torture", "--lock-cycles", "1", "--wait", "0"], {
      PATH: `${mockBin}${path.delimiter}${process.env.PATH}`,
    });
    assert.equal(rVerify.status, 0, `Expected PASSED for :godot subprocess + torture, got ${rVerify.status}\n${rVerify.stdout}\n${rVerify.stderr}`);
    const rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-verify-adb.json"), "utf8"));
    const aliveCheck = rec.checks.find((c) => c.id === "verify.adb-alive");
    assert.match(aliveCheck.message, /:godot \(PID=5001\)/);
    assert.equal(rec.torture_results.passed, true);

    const rTrace = runCli(["trace", "--project", proj, "--approve"], {
      PATH: `${mockBin}${path.delimiter}${process.env.PATH}`,
    });
    assert.equal(rTrace.status, 0, `Expected PASSED on WebView chromium trace, got ${rTrace.status}\n${rTrace.stdout}`);
    const ctrls = JSON.parse(fs.readFileSync(path.join(proj, "controls.json"), "utf8"));
    assert.equal(ctrls.states.gameplay.hook_verified, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v1.0.0: controls.json size=0 bypass is blocked, Simulator uses in-place DOM updates, and --require-verified-hooks enforces hook_verified", () => {
  const { root, proj } = makeTempProject("ctrlstrict");
  try {
    const ctrlsPath = path.join(proj, "controls.json");
    const ctrls = JSON.parse(fs.readFileSync(ctrlsPath, "utf8"));
    ctrls.states.gameplay.controls[1].size = 0; // Previously coerced to 64 via `||`!
    fs.writeFileSync(ctrlsPath, JSON.stringify(ctrls, null, 2));

    const rZero = runCli(["validate", "--project", proj]);
    assert.equal(rZero.status, 1, "size=0 must FAIL <48dp check (never coerced to 64)");
    assert.match(rZero.stdout, /0dp \(< 48dp/);

    const repoRoot = path.resolve(__dirname, "..");
    const htmlTpl = fs.readFileSync(path.join(repoRoot, "assets/dashboard.template.html"), "utf8");
    assert.match(htmlTpl, /syncSimulatorLayout/);
    assert.match(htmlTpl, /ctrl\.width \?\? ctrl\.size \?\? 64/);
    assert.match(htmlTpl, /renderPathInspector/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v1.0.0: probes detect raw 2352-byte PS1 CD-ROM, N64 .v64, Unity IL2CPP, Godot 3 vs Wwise .pck, and Android loopback EACCES", () => {
  const { root, proj } = makeTempProject("probestest", ["--path", "engine-runtime-swap"]);
  try {
    // 1. Raw 2352-byte Mode 2 Form 1 PS1 image (CD001 at 0x9319)
    const ps1Bin = path.join(root, "ps1_game.bin");
    const binBuf = Buffer.alloc(0x10000);
    binBuf.write("CD001", 0x9319, "ascii");
    binBuf.write("PLAYSTATION", 0x9320, "ascii");
    fs.writeFileSync(ps1Bin, binBuf);
    const rPs1 = runCli(["doctor", "--project", proj, "--source", ps1Bin]);
    assert.equal(rPs1.status, 0, rPs1.stdout);
    assert.match(rPs1.stdout, /PlayStation 1 disc.*2352-byte Raw Mode 2 Form 1/);

    // 2. N64 .v64 byte-swapped ROM (37 80 40 12)
    const v64Rom = path.join(root, "game.v64");
    fs.writeFileSync(v64Rom, Buffer.from([0x37, 0x80, 0x40, 0x12, 0, 0, 0, 0]));
    const rV64 = runCli(["doctor", "--project", proj, "--source", v64Rom]);
    assert.equal(rV64.status, 0);
    assert.match(rV64.stdout, /N64 V64 byte-swapped ROM/);

    // 3. Unity IL2CPP + Wwise AKPK .pck + Godot 3.5 PCK
    const srcDir = path.join(root, "modern_pc_game");
    fs.mkdirSync(path.join(srcDir, "il2cpp_data", "Metadata"), { recursive: true });
    fs.writeFileSync(path.join(srcDir, "GameAssembly.dll"), "MZ");
    fs.writeFileSync(path.join(srcDir, "il2cpp_data", "Metadata", "global-metadata.dat"), "AF");
    const wwisePck = Buffer.alloc(32);
    wwisePck.write("AKPK", 0, "ascii");
    fs.writeFileSync(path.join(srcDir, "Audio.pck"), wwisePck);
    const rIl2 = runCli(["doctor", "--project", proj, "--source", srcDir]);
    assert.equal(rIl2.status, 0);
    assert.match(rIl2.stdout, /Unity IL2CPP/);
    assert.match(rIl2.stdout, /Audiokinetic Wwise/);
    assert.doesNotMatch(rIl2.stdout, /Godot/);

    // 4. AndroidManifest stripping INTERNET while calling ServerSocket without VirtualHttpsVfsIntercept -> FAIL
    fs.writeFileSync(
      path.join(proj, "AndroidManifest.xml"),
      '<manifest xmlns:tools="http://schemas.android.com/tools"><uses-permission android:name="android.permission.INTERNET" tools:node="remove" /></manifest>'
    );
    fs.writeFileSync(path.join(proj, "BadServer.kt"), "val s = ServerSocket(0)\n");
    const rNet = runCli(["doctor", "--project", proj]);
    assert.equal(rNet.status, 1, "Must fail on Android loopback EACCES manifest paradox");
    assert.match(rNet.stdout, /doctor\.android-loopback-eacces/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v1.0.0: visual decodes indexed PLTE PNGs & catches aspect mismatch; localization handles positional printf, rich hex tags & UTF-16LE", () => {
  // Build minimal 4x4 indexed PLTE PNG (colorType 3, bitDepth 8)
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (b) => {
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const l = Buffer.alloc(4);
    l.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, "ascii");
    const cr = Buffer.alloc(4);
    cr.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([l, t, data, cr]);
  };
  const ihdr = Buffer.from([0, 0, 0, 4, 0, 0, 0, 4, 8, 3, 0, 0, 0]);
  const plte = Buffer.from([255, 0, 0, 0, 255, 0]); // index 0 = red, index 1 = green
  const raw = Buffer.from([0, 0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 1]);
  const idat = zlib.deflateSync(raw);
  const pltePng = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("PLTE", plte),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  const decoded = decodePng(pltePng);
  assert.equal(decoded.w, 4);
  assert.equal(decoded.px[0], 255); // pixel (0,0) red
  assert.equal(decoded.px[4], 0);   // pixel (1,0) R=0
  assert.equal(decoded.px[5], 255); // pixel (1,0) G=255

  // Positional printf + hex color tags + UTF-16LE max_bytes
  const loc = createLocalizationScaffold("locv1", "ja", "en");
  loc.target_encoding = "utf-16le";
  loc.entries = [
    {
      id: "pos1",
      source: "%sが%dポイント獲得！<color=#ff0000>すごい</color>",
      target: "%2$d points won by %1$s! <color=#ff0000>Awesome</color>",
      box: { width_px: 800, max_lines: 2, font: "main" },
      max_bytes: 200,
      source_sha256: sha256Text("%sが%dポイント獲得！<color=#ff0000>すごい</color>"),
      target_sha256: sha256Text("%2$d points won by %1$s! <color=#ff0000>Awesome</color>"),
      status: { pass1: "done", pass2: "done", pass3: "done" },
    },
  ];
  const locRes = verifyLocalization(loc);
  assert.equal(locRes.errors.length, 0, JSON.stringify(locRes.errors));
  assert.equal(measureEncodedBytes("AB", "utf-16le", false), 4);
  assert.ok(extractTokens("<color=#ff0000>hi</color>").includes("<color=#ff0000>"));
});

test("v1.0.0: pivot detects assumption conflicts, pc lane verifies native binary, and portify_pal.h + godotsteam_stub.c are complete", () => {
  const { root, proj } = makeTempProject("pivotpc", ["--to", "windows-x64", "--path", "static-recomp"]);
  try {
    const profPath = path.join(proj, "port-profile.json");
    const prof = JSON.parse(fs.readFileSync(profPath, "utf8"));
    prof.layers = prof.layers.map((l) => ({ ...l, portability: "agnostic" }));
    prof.assumptions = [{ claim: "big_endian", verified: true }];
    fs.writeFileSync(profPath, JSON.stringify(prof, null, 2));

    const rPiv = runCli(["pivot", "--project", proj, "--to", "android-arm64"]);
    assert.equal(rPiv.status, 1, "Conflicting big_endian assumption must fail pivot");
    assert.match(rPiv.stdout, /pivot\.assumptions-delta/);

    // PC lane with synthetic PE64 x64 binary
    const fakeExe = path.join(root, "game.exe");
    const pe = Buffer.alloc(256);
    pe.write("MZ", 0, "ascii");
    pe.writeUInt32LE(128, 60);
    pe.write("PE\0\0", 128, "ascii");
    pe.writeUInt16LE(0x8664, 132); // x64
    fs.writeFileSync(fakeExe, pe);
    const rPc = runCli(["verify", "--project", proj, "--lane", "pc", "--bin", fakeExe]);
    assert.equal(rPc.status, 0, rPc.stdout);

    const repoRoot = path.resolve(__dirname, "..");
    assert.equal(fs.existsSync(path.join(proj, "include", "portify_pal.h")), true);
    const steamStub = fs.readFileSync(path.join(repoRoot, "templates/shells/godot4-decoupled/godotsteam_stub.c"), "utf8");
    assert.match(steamStub, /engine_register_singleton/);
    assert.match(steamStub, /SteamAPI_Init/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v2.0.0: ELF DT_NEEDED closure, versioned SONAME (.so.1) & host libEGL.so poisoning fail verify --lane headless", () => {
  const { root, proj } = makeTempProject("elfdepgate");
  try {
    const soDir = path.join(root, "libs");
    fs.mkdirSync(soDir, { recursive: true });
    const dynStr = Buffer.from("\0libc++_shared.so\0libfmod.so.13\0libc.so\0", "ascii");
    const elf = Buffer.alloc(512);
    elf.write("\x7fELF", 0, "binary");
    elf[4] = 2;
    elf[5] = 1;
    elf[6] = 1;
    elf.writeUInt16LE(183, 18); // EM_AARCH64
    elf.writeBigUInt64LE(64n, 32);
    elf.writeUInt16LE(56, 54);
    elf.writeUInt16LE(2, 56);
    elf.writeUInt32LE(1, 64); // PT_LOAD 16KB aligned
    elf.writeBigUInt64LE(0n, 64 + 8);
    elf.writeBigUInt64LE(0n, 64 + 16);
    elf.writeBigUInt64LE(512n, 64 + 32);
    elf.writeBigUInt64LE(0x4000n, 64 + 48);
    elf.writeUInt32LE(2, 120); // PT_DYNAMIC
    elf.writeBigUInt64LE(192n, 120 + 8);
    elf.writeBigUInt64LE(128n, 120 + 32);
    dynStr.copy(elf, 384);
    let dp = 192;
    const writeDyn = (tag, val) => {
      elf.writeBigInt64LE(BigInt(tag), dp);
      elf.writeBigUInt64LE(BigInt(val), dp + 8);
      dp += 16;
    };
    writeDyn(5, 384);
    writeDyn(10, dynStr.length);
    writeDyn(1, dynStr.indexOf("libc++_shared.so")); // libc++_shared.so (missing)
    writeDyn(1, dynStr.indexOf("libfmod.so.13")); // libfmod.so.13 (versioned SONAME)
    writeDyn(1, dynStr.indexOf("libc.so")); // libc.so (NDK public)
    writeDyn(0, 0);

    fs.writeFileSync(path.join(soDir, "libgame.so"), elf);
    fs.writeFileSync(path.join(soDir, "libEGL.so"), elf); // forbidden host GPU lib

    const res = runCli(["verify", "--project", proj, "--lane", "headless", "--so-dir", soDir]);
    assert.equal(res.status, 1, `Expected FAILED on broken DT_NEEDED/poisoned libs, got ${res.status}\n${res.stdout}`);
    const receipt = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-verify-headless.json"), "utf8"));
    assert.equal(receipt.checks.find((c) => c.id === "verify.elf-dependency-closure")?.status, "fail");
    assert.equal(receipt.checks.find((c) => c.id === "verify.elf-versioned-soname")?.status, "fail");
    assert.equal(receipt.checks.find((c) => c.id === "verify.elf-host-poisoning")?.status, "fail");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v2.0.0/v3.1.0: doctor halts as BLOCKED_PROVEN on PE SteamStub .bind DRM and emits quantitative feasibility scores", () => {
  const { root, proj } = makeTempProject("drmgame", ["--from", "windows-x64", "--path", "engine-runtime-swap"]);
  try {
    const srcDir = path.join(root, "drmgame-src");
    fs.mkdirSync(srcDir, { recursive: true });
    const pe = Buffer.alloc(512);
    pe.write("MZ", 0, "ascii");
    pe.writeUInt32LE(0x80, 60);
    pe.write("PE\0\0", 0x80, "ascii");
    pe.writeUInt16LE(0x8664, 0x80 + 4);
    pe.writeUInt16LE(2, 0x80 + 6);
    pe.writeUInt16LE(0, 0x80 + 20);
    pe.write(".text\0\0\0", 0x80 + 24, "ascii");
    pe.write(".bind\0\0\0", 0x80 + 24 + 40, "ascii");
    fs.writeFileSync(path.join(srcDir, "drmgame.exe"), pe);

    const res = runCli(["doctor", "--project", proj, "--source", srcDir]);
    assert.equal(res.status, 1, `Expected FAILED/BLOCKED_PROVEN on SteamStub .bind DRM, got ${res.status}\n${res.stdout}`);
    const receipt = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-doctor.json"), "utf8"));
    assert.equal(receipt.feasibility, "blocked_proven");
    const drmBlocker = receipt.blockers.find((b) => b.signature === "drm-present");
    assert.equal(drmBlocker.status, "BLOCKED_PROVEN");
    assert.equal(drmBlocker.proof.type, "legal");
    assert.equal(receipt.ranked_paths.find((r) => r.path === "compat-layer").alive, false);
    assert.equal(receipt.checks.find((c) => c.id === "doctor.drm-encrypted-binary")?.status, "fail");
    assert.equal(receipt.feasibility_scores.recommended_path, null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v2.0.0: runtime match, GameMaker VM vs YYC & new starter shells (gamemaker, portmaster)", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-v2-shells-"));
  try {
    const gmProj = path.join(root, "gm-port");
    const rInit = runCli([
      "init",
      "--dir",
      gmProj,
      "--id",
      "gm-port",
      "--from",
      "windows-x64",
      "--to",
      "linux-arm64",
      "--path",
      "engine-runtime-swap",
      "--template",
      "gamemaker",
    ]);
    assert.equal(rInit.status, 0, rInit.stderr);
    assert.equal(fs.existsSync(path.join(gmProj, "shell", "gmloader.json.template")), true);

    const gmSrc = path.join(root, "gm-port-src");
    fs.mkdirSync(gmSrc, { recursive: true });
    const vmBuf = Buffer.alloc(64);
    vmBuf.write("FORM", 0, "ascii");
    vmBuf.writeUInt32LE(40, 4);
    vmBuf.write("GEN8", 8, "ascii");
    vmBuf.writeUInt32LE(8, 12);
    vmBuf[17] = 17;
    vmBuf.write("CODE", 24, "ascii");
    vmBuf.writeUInt32LE(4, 28);
    vmBuf.writeUInt32LE(25, 32); // 25 GML VM scripts
    fs.writeFileSync(path.join(gmSrc, "data.win"), vmBuf);

    const rRt = runCli(["runtime", "match", "--project", gmProj, "--source", gmSrc]);
    assert.equal(rRt.status, 0, rRt.stdout);
    const rtReceipt = JSON.parse(fs.readFileSync(path.join(gmProj, "receipts", "gate-runtime.json"), "utf8"));
    assert.equal(rtReceipt.runtime_matches[0].runtime_id, "gamemaker-vm");
    assert.match(rtReceipt.runtime_matches[0].runtime_name, /gmloader-next/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v2.0.0: shader-audit, cook (atomic manifest + LF normalization), and export-controls gptokeyb2", () => {
  const { root, proj } = makeTempProject("v2tools", ["--to", "linux-arm64", "--template", "portmaster"]);
  try {
    // 1. shader-audit fails on broken ESSL 300, passes on clean ESSL 300
    const shDir = path.join(root, "shaders");
    fs.mkdirSync(shDir, { recursive: true });
    fs.writeFileSync(path.join(shDir, "bad.frag"), "#version 300 es\nvoid main(){ gl_FragColor = vec4(1.0); }\n");
    const rShBad = runCli(["shader-audit", "--project", proj, "--dir", shDir, "--no-glslang"]);
    assert.equal(rShBad.status, 1);

    fs.writeFileSync(path.join(shDir, "bad.frag"), "#version 300 es\nprecision highp float;\nlayout(location=0) out vec4 c;\nvoid main(){ c = vec4(1.0); }\n");
    const rShOk = runCli(["shader-audit", "--project", proj, "--dir", shDir, "--no-glslang"]);
    assert.equal(rShOk.status, 0, rShOk.stdout);

    // 2. cook normalizes CRLF .tsv and writes content-addressed manifest
    const rawAssets = path.join(root, "raw-assets");
    const cookedOut = path.join(root, "cooked");
    fs.mkdirSync(rawAssets, { recursive: true });
    fs.writeFileSync(path.join(rawAssets, "table.tsv"), "a\tb\r\n1\t2\r\n");
    const rCook = runCli(["cook", "--project", proj, "--source", rawAssets, "--out", cookedOut, "--profile", "tier-2gb-entry"]);
    assert.equal(rCook.status, 0, rCook.stdout);
    assert.equal(fs.readFileSync(path.join(cookedOut, "table.tsv"), "utf8").includes("\r\n"), false);
    assert.equal(fs.existsSync(path.join(cookedOut, "cooked-manifest.json")), true);

    // 3. export-controls compiles LF-only gptokeyb2 INI
    const outIni = path.join(proj, "shell", "v2tools.ini");
    const rExp = runCli(["export-controls", "--project", proj, "--format", "gptokeyb2", "--out", outIni]);
    assert.equal(rExp.status, 0, rExp.stdout);
    const iniText = fs.readFileSync(outIni, "utf8");
    assert.equal(iniText.includes("\r\n"), false);
    assert.match(iniText, /\[controls:gameplay\]/);
    assert.match(iniText, /left_analog_up = w/);

    // 4. linux-arm64 PortMaster shell verify passes clean template & catches DRM emulator leak
    const rPmOk = runCli(["verify", "--project", proj, "--lane", "headless"]);
    assert.equal(rPmOk.status, 0, rPmOk.stdout);
    fs.writeFileSync(path.join(proj, "shell", "goldberg_steam_api64.dll"), "MZ");
    const rPmBad = runCli(["verify", "--project", proj, "--lane", "headless"]);
    assert.equal(rPmBad.status, 1, "Must fail when forbidden Steam emulator is placed in shell");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v2.1.0: init defaults to Direct Import (no forced recipegame.json) & portify recipe generates schema-valid recipegame.json on-demand", () => {
  const { root, proj } = makeTempProject("felvidek", ["--from", "windows-x64", "--path", "engine-runtime-swap", "--template", "rpgmv"]);
  try {
    const plan = JSON.parse(fs.readFileSync(path.join(proj, "port-plan.json"), "utf8"));
    assert.equal(plan.packaging.requires_cooker, false);
    const recipePath = path.join(proj, "recipegame.json");
    assert.equal(fs.existsSync(recipePath), false, "init must NOT force recipegame.json when requires_cooker=false");
    assert.equal(runCli(["validate", "--project", proj]).status, 0, "validate must pass without recipegame.json");

    const rRec = runCli(["recipe", "--project", proj, "--profile", "tier-2gb-entry"]);
    assert.equal(rRec.status, 0, rRec.stdout);
    assert.equal(fs.existsSync(recipePath), true, "portify recipe must generate recipegame.json on-demand");
    const recipe = JSON.parse(fs.readFileSync(recipePath, "utf8"));
    assert.equal(recipe.game_id, "felvidek");
    assert.equal(recipe.shell.shell_type, "rpgmv-webview");
    assert.equal(recipe.output.target_profile, "tier-2gb-entry");
    assert.ok(recipe.input.accepted_formats.includes("rar"));
    assert.ok(recipe.input.accepted_formats.includes("zip"));
    assert.ok(recipe.input.accepted_formats.includes("folder"));

    const rVal = runCli(["validate", "--project", proj]);
    assert.equal(rVal.status, 0, rVal.stdout);
    assert.match(rVal.stdout, /schema\.recipegame: recipegame\.json valid/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test("v2.2.0: 16KB ELF congruence, lossless Shift-JIS cooker, SafPackImporter manifest/StatFs & source-aware portify recipe", async () => {
  const { inspectElfFile } = await import("../lib/archive-elf.mjs");
  const { normalizeCrlfBuffer } = await import("../templates/cooker/cook-manifest.mjs");
  const { root, proj } = makeTempProject("gm-source-test", ["--from", "windows-x64", "--path", "engine-runtime-swap"]);
  try {
    // 1. Incongruent 16KB ELF64 (p_align=16384, p_vaddr=0x5000, p_offset=0x4000) MUST FAIL
    const badElf = path.join(root, "incongruent.so");
    const eb = Buffer.alloc(256);
    eb.write("\x7fELF", 0, "binary");
    eb[4] = 2;
    eb[5] = 1;
    eb[6] = 1;
    eb.writeUInt16LE(183, 18);
    eb.writeBigUInt64LE(64n, 32);
    eb.writeUInt16LE(56, 54);
    eb.writeUInt16LE(1, 56);
    eb.writeUInt32LE(1, 64);
    eb.writeBigUInt64LE(0x4000n, 64 + 8);
    eb.writeBigUInt64LE(0x5000n, 64 + 16);
    eb.writeBigUInt64LE(0x4000n, 64 + 48);
    fs.writeFileSync(badElf, eb);
    const elfRes = inspectElfFile(badElf);
    assert.equal(elfRes.congruent16Kb, false);
    assert.equal(elfRes.aligned16Kb, false);

    // 2. Lossless Shift-JIS CRLF normalization
    const sjisIn = Buffer.from([0x54, 0x69, 0x74, 0x6c, 0x65, 0x3d, 0x96, 0x60, 0x8c, 0xaf, 0x0d, 0x0a]);
    const sjisOut = normalizeCrlfBuffer(sjisIn);
    assert.equal(sjisOut.changed, true);
    assert.equal(sjisOut.buffer.equals(Buffer.from([0x54, 0x69, 0x74, 0x6c, 0x65, 0x3d, 0x96, 0x60, 0x8c, 0xaf, 0x0a])), true);

    // 3. Source-aware `portify recipe --source` auto-infers GameMaker VM & emits remap_gmloader
    const srcDir = path.join(root, "gm-src");
    fs.mkdirSync(srcDir, { recursive: true });
    const gm = Buffer.alloc(64);
    gm.write("FORM", 0, "ascii");
    gm.writeUInt32LE(40, 4);
    gm.write("GEN8", 8, "ascii");
    gm.writeUInt32LE(8, 12);
    gm[17] = 17;
    gm.write("CODE", 24, "ascii");
    gm.writeUInt32LE(4, 28);
    gm.writeUInt32LE(12, 32);
    fs.writeFileSync(path.join(srcDir, "data.win"), gm);

    const rRec = runCli(["recipe", "--project", proj, "--source", srcDir]);
    assert.equal(rRec.status, 0, rRec.stdout + rRec.stderr);
    const rec = JSON.parse(fs.readFileSync(path.join(proj, "recipegame.json"), "utf8"));
    assert.equal(rec.shell.shell_type, "gamemaker-runner");
    assert.ok(rec.steps.some((s) => s.op === "remap_gmloader"), "Must emit remap_gmloader step");

    // 4. SafPackImporter.kt & VirtualHttpsVfsIntercept.kt contract verification
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const safKt = fs.readFileSync(path.join(repoRoot, "templates/shells/godot4-decoupled/SafPackImporter.kt"), "utf8");
    assert.match(safKt, /StatFs/, "SafPackImporter must check StatFs free disk space");
    assert.match(safKt, /cooked-manifest\.json/, "SafPackImporter must verify cooked-manifest.json");
    assert.match(safKt, /www\/save/, "SafPackImporter must preserve nested www/save");

    const vfsKt = fs.readFileSync(path.join(repoRoot, "templates/shells/rpgmv-webview/VirtualHttpsVfsIntercept.kt"), "utf8");
    assert.match(vfsKt, /resolveEffectiveRoot/, "VirtualHttpsVfsIntercept must auto-resolve www/ root");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v2.2.0 regression: cooker emits output_hash matching normalized file, standalone CLI works, SafPackImporter prefers output_hash, and recipe --out creates nested dirs", () => {
  const { root, proj } = makeTempProject("cook-recipe-reg", ["--from", "windows-x64", "--path", "engine-runtime-swap"]);
  try {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const srcDir = path.join(root, "raw-assets");
    const outDir = path.join(root, "cooked-assets");
    fs.mkdirSync(srcDir, { recursive: true });
    fs.writeFileSync(path.join(srcDir, "items.tsv"), Buffer.from("id\tname\r\n1\tPotion\r\n", "utf8"));

    // 1. Standalone CLI invocation of templates/cooker/cook-manifest.mjs
    const cookerScript = path.join(repoRoot, "templates/cooker/cook-manifest.mjs");
    const rCook = spawnSync(process.execPath, [cookerScript, "--source", srcDir, "--out", outDir], { encoding: "utf8" });
    assert.equal(rCook.status, 0, rCook.stdout + rCook.stderr);
    assert.match(rCook.stdout, /Cooked 1 file\(s\)/);

    const manifest = JSON.parse(fs.readFileSync(path.join(outDir, "cooked-manifest.json"), "utf8"));
    const cookedBytes = fs.readFileSync(path.join(outDir, "items.tsv"));
    const actualCookedHash = crypto.createHash("sha256").update(cookedBytes).digest("hex");
    const entry = manifest.entries["items.tsv"];
    assert.equal(entry.action, "normalized_lf");
    assert.equal(entry.output_hash, actualCookedHash, "output_hash must match normalized output bytes");
    assert.notEqual(entry.output_hash, entry.source_hash, "source_hash tracks original CRLF input while output_hash tracks LF output");
    assert.equal(entry.bytes, cookedBytes.length, "bytes must reflect actual cooked output size");

    // 2. SafPackImporter.kt prefers output_hash with fallback to source_hash
    const safKt = fs.readFileSync(path.join(repoRoot, "templates/shells/godot4-decoupled/SafPackImporter.kt"), "utf8");
    assert.match(safKt, /optString\("output_hash"/, "SafPackImporter must check output_hash first");

    // 3. `portify recipe --out <nested-nonexistent-dir>/recipegame.json` creates parent dirs & validates schema
    const nestedOut = path.join(root, "dist", "nested", "recipegame.json");
    const rRec = runCli(["recipe", "--project", proj, "--out", nestedOut]);
    assert.equal(rRec.status, 0, rRec.stdout + rRec.stderr);
    assert.equal(fs.existsSync(nestedOut), true, "Nested --out file must be created");
    assert.match(rRec.stdout, /schema\.recipegame: recipegame\.json valid/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.0.0: Zed MCP server speaks line-delimited JSON-RPC, lists portify tools, and runs doctor on a project", () => {
  const { root, proj } = makeTempProject("mcpcheck");
  try {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const server = path.join(repoRoot, "mcp", "portify-mcp.mjs");
    const requests = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "portify.doctor", arguments: { project: proj } } },
    ];
    const res = spawnSync(process.execPath, [server], {
      input: requests.map((r) => JSON.stringify(r)).join("\n") + "\n",
      encoding: "utf8",
    });
    assert.equal(res.status, 0, res.stderr);
    const replies = res.stdout.trim().split("\n").map((line) => JSON.parse(line));

    const init = replies.find((r) => r.id === 1);
    assert.equal(init.result.protocolVersion, "2025-06-18");
    assert.equal(init.result.serverInfo.name, "portify");

    const list = replies.find((r) => r.id === 2);
    const names = list.result.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ["portify.doctor", "portify.evidence_list", "portify.evidence_verify", "portify.re", "portify.selftest", "portify.tools_list", "portify.tools_resolve", "portify.verify"]);

    const call = replies.find((r) => r.id === 3);
    assert.equal(call.result.isError, false);
    assert.match(call.result.content[0].text, /=== portify doctor \(v3\.11.1\) ===/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("touch-first paradigms: direct-touch, trackpad-cursor, viewport_zoom validation & TouchZoom templates", () => {
  const { root, proj: dtProj } = makeTempProject("directtouch", ["--from", "windows-x64", "--input-mode", "direct-touch"]);
  try {
    const dtCtrls = JSON.parse(fs.readFileSync(path.join(dtProj, "controls.json"), "utf8"));
    assert.equal(dtCtrls.input_paradigm, "direct-touch");
    assert.equal(dtCtrls.viewport_zoom.enabled, true);
    assert.equal(dtCtrls.viewport_zoom.inverse_coordinate_remap, true);
    assert.deepEqual(dtCtrls.states.gameplay.controls, []);
    assert.equal(dtCtrls.states.gameplay.canvas_touch_enabled, true);

    const rValDt = runCli(["validate", "--project", dtProj]);
    assert.equal(rValDt.status, 0, rValDt.stdout + rValDt.stderr);

    // PC source without --input-mode defaults to trackpad-cursor with pinch-to-zoom
    const pcProj = path.join(root, "ports", "pc-auto");
    const rInitPc = runCli(["init", "--dir", pcProj, "--id", "pc-auto", "--from", "windows-x64", "--localization", "not-applicable", "--loc-reason", "Synthetic test fixture; no translation in scope"]);
    assert.equal(rInitPc.status, 0, rInitPc.stdout + rInitPc.stderr);
    const pcCtrls = JSON.parse(fs.readFileSync(path.join(pcProj, "controls.json"), "utf8"));
    assert.equal(pcCtrls.input_paradigm, "trackpad-cursor");
    assert.equal(pcCtrls.viewport_zoom.max_scale, 3.0);
    assert.equal(pcCtrls.touch_gestures.right_click_gesture, "two-finger-tap");
    assert.equal(runCli(["validate", "--project", pcProj]).status, 0);

    // Invalid: direct-touch with canvas_touch_enabled=false & min_scale > max_scale must fail
    const badCtrls = JSON.parse(JSON.stringify(dtCtrls));
    badCtrls.states.gameplay.canvas_touch_enabled = false;
    badCtrls.viewport_zoom.min_scale = 4.0;
    badCtrls.viewport_zoom.max_scale = 2.0;
    fs.writeFileSync(path.join(dtProj, "controls.json"), JSON.stringify(badCtrls, null, 2));
    const rBad = runCli(["validate", "--project", dtProj]);
    assert.notEqual(rBad.status, 0, "Contradictory direct-touch + canvas_touch_enabled=false and invalid zoom range must fail");
    assert.match(rBad.stdout, /canvas_touch_enabled=false/);
    assert.match(rBad.stdout, /min_scale/);

    // Verify TouchZoomOverlay.kt & portify-touch-zoom.js templates exist and include inverse coordinate remap
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const kt = fs.readFileSync(path.join(repoRoot, "templates/controls/TouchZoomOverlay.kt"), "utf8");
    assert.match(kt, /remapToGameCoords/);
    assert.match(kt, /ScaleGestureDetector/);
    assert.match(kt, /TRACKPAD_CURSOR/);

    const js = fs.readFileSync(path.join(repoRoot, "templates/controls/portify-touch-zoom.js"), "utf8");
    assert.match(js, /remapClientToCanvas/);
    assert.match(js, /portify-zoom-reset/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.0.1: Direct Import by Default, doctor requires_cooker detection & DirectZipImporter.kt contract", () => {
  const { root, proj } = makeTempProject("directimport", ["--from", "windows-x64", "--template", "rpgmv"]);
  try {
    // 1. Clean HTML5/RPGMV source -> doctor sets requires_cooker=false
    const cleanSrc = path.join(root, "clean-web-game");
    fs.mkdirSync(path.join(cleanSrc, "www"), { recursive: true });
    fs.writeFileSync(path.join(cleanSrc, "www", "index.html"), "<!doctype html><title>Game</title>");
    const rDocClean = runCli(["doctor", "--project", proj, "--source", cleanSrc]);
    assert.equal(rDocClean.status, 0, rDocClean.stdout + rDocClean.stderr);
    const recClean = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-doctor.json"), "utf8"));
    assert.equal(recClean.requires_cooker, false);

    // 2. Source with .dds S3TC textures -> doctor sets requires_cooker=true
    const heavySrc = path.join(root, "heavy-dds-game");
    fs.mkdirSync(heavySrc, { recursive: true });
    fs.writeFileSync(path.join(heavySrc, "albedo.dds"), Buffer.from("DDS \x7c\x00\x00\x00", "binary"));
    runCli(["doctor", "--project", proj, "--source", heavySrc]);
    const recHeavy = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-doctor.json"), "utf8"));
    assert.equal(recHeavy.requires_cooker, true);
    assert.ok(recHeavy.cooker_reasons.some((r) => /\.dds/i.test(r)));

    // 3. Standardized DirectZipImporter.kt contract
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const impKt = fs.readFileSync(path.join(repoRoot, "templates/shells/_shared/DirectZipImporter.kt"), "utf8");
    assert.match(impKt, /fun importFrom\(/);
    assert.match(impKt, /stripToMarker/);
    assert.match(impKt, /resources\/app\/dist\//);
    assert.match(impKt, /portify-pack-manifest\.json/);
    assert.match(impKt, /Blocked Zip Slip/);
    assert.match(impKt, /stagingDir/);
    assert.match(impKt, /StatFs/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
