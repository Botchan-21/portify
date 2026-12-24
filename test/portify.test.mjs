import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { overall, inspectExitInfo } from "../bin/portify.mjs";
import { encodePng, decodePng, blockGridParity } from "../lib/visual.mjs";
import { verifyLocalization, sha256Text, createLocalizationScaffold, measureEncodedBytes, extractTokens, checkPairedTagOrder } from "../lib/localization.mjs";
import { inspectElfFile } from "../lib/archive-elf.mjs";
import { parsePortifyTraceLog } from "../lib/adb.mjs";
import { policyHash } from "../lib/sandbox-escape.mjs";
import { analyzePivot } from "../lib/pivot.mjs";
import { auditOfflineHtml } from "../scripts/replay-corpus.mjs";

function makeSolidPng(w, h, r, g, b) {
  const buf = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    buf[i * 4] = r;
    buf[i * 4 + 1] = g;
    buf[i * 4 + 2] = b;
    buf[i * 4 + 3] = 255;
  }
  return encodePng(w, h, buf);
}

function makeRichPng(w, h, corruptBox = false) {
  const buf = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      buf[i] = (x * 5) & 255;
      buf[i + 1] = (y * 7) & 255;
      buf[i + 2] = ((x ^ y) * 3) & 255;
      buf[i + 3] = 255;
    }
  }
  if (corruptBox) {
    for (let y = 10; y < 30; y++) {
      for (let x = 10; x < 35; x++) {
        const i = (y * w + x) * 4;
        buf[i] = 255;
        buf[i + 1] = 255;
        buf[i + 2] = 255;
      }
    }
  }
  return encodePng(w, h, buf);
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLI = path.resolve(__dirname, "..", "bin", "portify.mjs");

function runCli(args, envExtra = {}) {
  // Windows env keys are case-insensitive and usually spelled "Path";
  // spreading a new "PATH" over it leaves both keys and the stale one can
  // win in the child. Normalize before applying overrides.
  const env = { ...process.env };
  if (envExtra.PATH !== undefined) {
    for (const key of Object.keys(env)) {
      if (key.toLowerCase() === "path") delete env[key];
    }
  }
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { ...env, ...envExtra },
  });
}

/**
 * Windows cannot execute an extensionless shebang file, and `where adb`
 * only finds PATHEXT names. Install an adb.cmd shim next to the POSIX mock
 * so the same tests exercise the adb lane on every platform.
 */
function installMockAdbShim(binDir) {
  const mock = path.join(binDir, "adb");
  const body = fs.readFileSync(mock, "utf8").replace(/^#!.*\n/, "");
  fs.writeFileSync(path.join(binDir, "adb-mock.cjs"), body, "utf8");
  fs.writeFileSync(
    path.join(binDir, "adb.cmd"),
    `@echo off\r\n"${process.execPath}" "%~dp0adb-mock.cjs" %*\r\n`,
    "utf8"
  );
}

function makeTempProject(id = "testgame", extraInitArgs = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-test-"));
  const proj = path.join(root, "ports", id);
  // v3.10.0 fixture update: projects must declare localization. The
  // default synthetic fixture is not_applicable with a reason;
  // extraInitArgs may override with --localization translated.
  const res = runCli(["init", "--dir", proj, "--id", id, "--from", "psp", "--to", "android-arm64", "--path", "static-recomp", "--mode", "decoupled-shell", "--localization", "not-applicable", "--loc-reason", "Synthetic test fixture; no translation in scope", ...extraInitArgs]);
  assert.equal(res.status, 0, res.stderr);
  return { root, proj };
}

test("P0-1: overall() treats skip/warn on required checks as INCOMPLETE, never PASSED", () => {
  assert.equal(overall(["a", "b"], [{ id: "a", status: "pass" }, { id: "b", status: "skip" }]), "INCOMPLETE");
  assert.equal(overall(["a"], [{ id: "a", status: "warn" }]), "INCOMPLETE");
  assert.equal(overall(["a"], [{ id: "a", status: "fail" }]), "FAILED");
  assert.equal(overall(["a"], [{ id: "a", status: "pass" }]), "PASSED");
});

test("P0-1: verify --lane parity returns INCOMPLETE (exit 3) and unknown lane returns exit 2", () => {
  const { root, proj } = makeTempProject("lanecheck");
  try {
    const rParity = runCli(["verify", "--project", proj, "--lane", "parity"]);
    assert.equal(rParity.status, 3, `Expected exit 3 (INCOMPLETE), got ${rParity.status}\n${rParity.stdout}`);
    const receipt = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-verify-parity.json"), "utf8"));
    assert.equal(receipt.result, "INCOMPLETE");
    assert.equal(receipt.passed, false);

    const rTypo = runCli(["verify", "--project", proj, "--lane", "typo"]);
    assert.equal(rTypo.status, 2, `Expected exit 2 for unknown lane, got ${rTypo.status}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("P0-2: verify --lane adb catches multi-line Java FATAL EXCEPTION + Process:<pkg> crash via mock adb", () => {
  const { root, proj } = makeTempProject("crashapp");
  try {
    const mockBin = path.join(root, "mock-bin");
    fs.mkdirSync(mockBin, { recursive: true });
    const mockAdb = path.join(mockBin, "adb");
    fs.writeFileSync(
      mockAdb,
      `#!${process.execPath}
const args = process.argv.slice(2).join(" ");
if (args === "devices") {
  process.stdout.write("List of devices attached\\nMOCKDEV01\\tdevice\\n");
} else if (args.includes("getconf PAGE_SIZE")) {
  process.stdout.write("16384\\n");
} else if (args.includes("pm path")) {
  process.stdout.write("package:/data/app/base.apk\\n");
} else if (args.includes("pidof")) {
  process.stdout.write("4321\\n");
} else if (args.includes("logcat -b crash -d")) {
  process.stdout.write(
    "--------- beginning of crash\\n" +
    "12-16 10:00:01.100  4321  4321 E AndroidRuntime: FATAL EXCEPTION: main\\n" +
    "12-16 10:00:01.101  4321  4321 E AndroidRuntime: Process: id.portify.crashapp, PID: 4321\\n" +
    "12-16 10:00:01.102  4321  4321 E AndroidRuntime: java.lang.RuntimeException: boom\\n"
  );
} else if (args.includes("exit-info")) {
  process.stdout.write("No exit info\\n");
} else if (args.includes("meminfo")) {
  process.stdout.write("TOTAL PSS: 102400\\n");
}
`,
      { mode: 0o755 }
    );

    installMockAdbShim(mockBin);
    const res = runCli(["verify", "--project", proj, "--lane", "adb", "--wait", "0"], {
      PATH: `${mockBin}${path.delimiter}${process.env.PATH}`,
    });
    assert.equal(res.status, 1, `Expected FAILED (exit 1) on Java crash, got ${res.status}\n${res.stdout}`);
    const receipt = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-verify-adb.json"), "utf8"));
    assert.equal(receipt.result, "FAILED");
    assert.equal(receipt.passed, false);
    const crashCheck = receipt.checks.find((c) => c.id === "verify.adb-crash-buffer");
    assert.equal(crashCheck.status, "fail");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("P0-3: trace --approve rejects 'PortifyTrace: via' and src=shell, approves exact src=game only", () => {
  const { root, proj } = makeTempProject("tracecheck");
  try {
    const badLog = path.join(root, "bad.log");
    fs.writeFileSync(badLog, "I/PortifyTrace: via\nI/PortifyTrace: v=1 src=shell run=r0 seq=1 op=push state=gameplay\n");
    const rBad = runCli(["trace", "--project", proj, "--log", badLog, "--approve"]);
    assert.equal(rBad.status, 1, `Expected FAILED on shell/substring trace, got ${rBad.status}`);
    let ctrls = JSON.parse(fs.readFileSync(path.join(proj, "controls.json"), "utf8"));
    assert.equal(ctrls.states.gameplay.hook_verified, false);
    assert.equal(ctrls.states.menu.hook_verified, false);

    const goodLog = path.join(root, "good.log");
    fs.writeFileSync(goodLog, "I/PortifyTrace: v=1 src=game run=abc123 seq=1 op=push state=gameplay\n");
    const rGood = runCli(["trace", "--project", proj, "--log", goodLog, "--approve"]);
    assert.equal(rGood.status, 0, `Expected PASSED on exact src=game trace, got ${rGood.status}\n${rGood.stdout}`);
    ctrls = JSON.parse(fs.readFileSync(path.join(proj, "controls.json"), "utf8"));
    assert.equal(ctrls.states.gameplay.hook_verified, true);
    assert.equal(ctrls.states.menu.hook_verified, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("P0-4: clean-shell scan catches ROMs in roms/, build/, and .cso/.chd inside shell dir", () => {
  const { root, proj } = makeTempProject("cleanshell");
  try {
    fs.mkdirSync(path.join(proj, "roms"), { recursive: true });
    fs.mkdirSync(path.join(proj, "build"), { recursive: true });
    fs.writeFileSync(path.join(proj, "roms", "game.iso"), "dummy");
    fs.writeFileSync(path.join(proj, "build", "rom.z64"), "dummy");
    fs.writeFileSync(path.join(proj, "disc.cso"), "CISOdummy");
    fs.writeFileSync(path.join(proj, "disc.chd"), "MComprHDdummy");

    const res = runCli(["verify", "--project", proj, "--lane", "headless", "--shell-dir", proj]);
    assert.equal(res.status, 1, `Expected FAILED when ROMs are in shell dir, got ${res.status}\n${res.stdout}`);
    const receipt = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-verify-headless.json"), "utf8"));
    const cleanCheck = receipt.checks.find((c) => c.id === "verify.clean-shell-assets");
    assert.equal(cleanCheck.status, "fail");
    assert.match(cleanCheck.message, /game\.iso/);
    assert.match(cleanCheck.message, /rom\.z64/);
    assert.match(cleanCheck.message, /disc\.cso/);
    assert.match(cleanCheck.message, /disc\.chd/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("P0-5: doctor --source handles single-file console images (.cso, .chd) without ENOTDIR", () => {
  const { root, proj } = makeTempProject("soltrigger");
  try {
    const csoFile = path.join(root, "Sol Trigger (Japan).cso");
    fs.writeFileSync(csoFile, Buffer.from("CISO\x00\x00\x00\x00dummy"));
    const rCso = runCli(["doctor", "--project", proj, "--source", csoFile]);
    assert.equal(rCso.status, 0, `doctor --source .cso crashed or failed: ${rCso.stderr}\n${rCso.stdout}`);
    assert.match(rCso.stdout, /CSO image/i);

    const chdFile = path.join(root, "Sol Trigger (Japan).chd");
    fs.writeFileSync(chdFile, Buffer.from("MComprHD\x00\x00\x00\x05dummy"));
    const rChd = runCli(["doctor", "--project", proj, "--source", chdFile]);
    assert.equal(rChd.status, 0, `doctor --source .chd crashed or failed: ${rChd.stderr}\n${rChd.stdout}`);
    assert.match(rChd.stdout, /CHD image/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("P0-6: report recomputes receipt SHA-256 and marks tampered receipt as INVALID", () => {
  const { root, proj } = makeTempProject("tampercheck");
  try {
    runCli(["validate", "--project", proj]);
    const rPath = path.join(proj, "receipts", "gate-validate.json");
    const r = JSON.parse(fs.readFileSync(rPath, "utf8"));
    r.digest_sha256 = "0".repeat(64);
    fs.writeFileSync(rPath, JSON.stringify(r, null, 2));

    const outHtml = path.join(proj, "dashboard.html");
    const rep = runCli(["report", "--project", proj, "--out", outHtml]);
    assert.equal(rep.status, 0);
    assert.match(rep.stderr, /INVALID/);
    const html = fs.readFileSync(outHtml, "utf8");
    assert.match(html, /"integrity":"INVALID"/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("P0-7: pivot returns INCOMPLETE (exit 3) when layers are still unknown", () => {
  const { root, proj } = makeTempProject("pivotcheck");
  try {
    const res = runCli(["pivot", "--project", proj, "--to", "windows-x64"]);
    assert.equal(res.status, 3, `Expected exit 3 (INCOMPLETE) for unaudited layers, got ${res.status}`);
    const receipt = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-pivot.json"), "utf8"));
    assert.equal(receipt.result, "INCOMPLETE");
    assert.equal(receipt.passed, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v0.5.0: visual gate rejects black-screen fixture (FAILED) and passes static rich menu (not frozen)", () => {
  const { root, proj } = makeTempProject("vischeck");
  try {
    const blackPath = path.join(root, "black.png");
    const menuPath = path.join(root, "menu.png");
    fs.writeFileSync(blackPath, makeSolidPng(160, 90, 0, 0, 0));
    fs.writeFileSync(menuPath, makeRichPng(160, 90, false));

    const rBlack = runCli(["visual", "--project", proj, "--shot", blackPath, "--checkpoint", "boot"]);
    assert.equal(rBlack.status, 1, `Black screen must FAIL, got ${rBlack.status}\n${rBlack.stdout}`);
    const mAfterBlack = JSON.parse(fs.readFileSync(path.join(proj, "verification-matrix.json"), "utf8"));
    assert.equal(mAfterBlack.gates.VISUAL.status, "fail");

    // Static menu with identical prev-shot and expects_motion=false MUST pass
    const rMenu = runCli(["visual", "--project", proj, "--shot", menuPath, "--prev-shot", menuPath, "--checkpoint", "title"]);
    assert.equal(rMenu.status, 0, `Static menu must NOT false-fail as frozen, got ${rMenu.status}\n${rMenu.stdout}`);

    // Same identical frames WITH --expects-motion MUST fail as frozen
    const rFrozen = runCli(["visual", "--project", proj, "--shot", menuPath, "--prev-shot", menuPath, "--checkpoint", "battle", "--expects-motion"]);
    assert.equal(rFrozen.status, 1, `Frozen motion checkpoint must FAIL, got ${rFrozen.status}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v0.5.0: Sol Trigger broken build (alive process + 0 crashes, but white screen + silent audio + stub debt) FAILS automatically", () => {
  const { root, proj } = makeTempProject("soltrigger-broken");
  try {
    const fakeBin = path.join(root, "bin");
    fs.mkdirSync(fakeBin, { recursive: true });
    const mockAdb = path.join(fakeBin, "adb");
    fs.writeFileSync(
      mockAdb,
      `#!${process.execPath}
const args = process.argv.slice(2).join(" ");
if (args.includes("devices")) console.log("List of devices attached\\nDEV001\\tdevice");
else if (args.includes("getconf PAGE_SIZE")) console.log("16384");
else if (args.includes("pm path")) console.log("package:/data/app/com.portify.soltrigger/base.apk");
else if (args.includes("pidof")) console.log("4242");
else if (args.includes("logcat -b crash")) console.log("");
else if (args.includes("exit-info")) console.log("No exit info");
else if (args.includes("meminfo")) console.log("TOTAL PSS: 120000");
`
    );
    fs.chmodSync(mockAdb, 0o755);
    installMockAdbShim(fakeBin);

    const healthLog = path.join(root, "health.log");
    fs.writeFileSync(
      healthLog,
      "PortifyHealth: run=st1 frame=120 draws=55 present_err=0 audio_frames=48000 audio_peak=0.0 xrun=0 video_frames=0 state=battle\n" +
        "PortifyHealth: run=st1 frame=180 draws=55 present_err=0 audio_frames=96000 audio_peak=0.0 xrun=0 video_frames=0 state=battle\n" +
        "PortifyStub: fn=__sceSasConcatenateATRAC3 count=14\n"
    );
    const whiteShot = path.join(root, "white.png");
    fs.writeFileSync(whiteShot, makeSolidPng(160, 90, 255, 255, 255));

    const res = runCli(
      ["verify", "--project", proj, "--lane", "adb", "--package", "com.portify.soltrigger", "--health-log", healthLog, "--shot", whiteShot],
      { PATH: `${fakeBin}${path.delimiter}${process.env.PATH}` }
    );
    assert.equal(res.status, 1, `Broken Sol Trigger build must FAIL, got ${res.status}\n${res.stdout}`);
    const matrix = JSON.parse(fs.readFileSync(path.join(proj, "verification-matrix.json"), "utf8"));
    assert.equal(matrix.gates.AUDIO.status, "fail");
    assert.equal(matrix.gates.VISUAL.status, "fail");
    assert.equal(matrix.playable_ok, false);
    assert.match(res.stdout, /Stub Debt Ledger/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v0.5.0: block-grid parity catches single corrupted block & diverge finds first divergent checkpoint", () => {
  const { root, proj } = makeTempProject("paritycheck");
  try {
    const refDir = path.join(root, "ref");
    const portDir = path.join(root, "port");
    fs.mkdirSync(refDir, { recursive: true });
    fs.mkdirSync(portDir, { recursive: true });

    const good = makeRichPng(160, 90, false);
    const bad = makeRichPng(160, 90, true);
    fs.writeFileSync(path.join(refDir, "01_title.png"), good);
    fs.writeFileSync(path.join(portDir, "01_title.png"), good);
    fs.writeFileSync(path.join(refDir, "02_battle.png"), good);
    fs.writeFileSync(path.join(portDir, "02_battle.png"), bad);

    const diffPath = path.join(root, "diff.png");
    const rParity = runCli(["verify", "--project", proj, "--lane", "parity", "--ref-shot", path.join(refDir, "02_battle.png"), "--port-shot", path.join(portDir, "02_battle.png"), "--out-diff", diffPath]);
    assert.equal(rParity.status, 1, `Corrupted block must FAIL parity, got ${rParity.status}\n${rParity.stdout}`);
    assert.equal(fs.existsSync(diffPath), true, "diff.png should be generated");

    const rDiv = runCli(["diverge", "--project", proj, "--ref-dir", refDir, "--port-dir", portDir]);
    assert.equal(rDiv.status, 1);
    const divRec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-diverge.json"), "utf8"));
    assert.equal(divRec.first_divergence.checkpoint, "02_battle.png");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v0.5.0: portify selftest (Sabotage Suite) passes 100% and doctor matches failure patterns", () => {
  const st = runCli(["selftest"]);
  assert.equal(st.status, 0, `Sabotage selftest failed:\n${st.stdout}\n${st.stderr}`);
  assert.match(st.stdout, /Result: PASSED/);

  const { root, proj } = makeTempProject("patterntest");
  try {
    const doc = runCli(["doctor", "--project", proj]);
    assert.match(doc.stdout, /sol-trigger-psp-white-screen-texenv/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.10.0: loc scaffold does not pass until passes, evidence, and signoff are real", () => {
  const { root, proj } = makeTempProject("locclean", ["--localization", "translated", "--from-lang", "ja", "--to-lang", "id"]);
  try {
    const rInit = runCli(["loc", "init", "--project", proj, "--from", "ja", "--to", "id"]);
    assert.equal(rInit.status, 0, rInit.stderr);
    // Fresh scaffold: passes pending, no evidence, no signoff -> not PASSED.
    const rVer = runCli(["loc", "verify", "--project", proj]);
    assert.notEqual(rVer.status, 0, rVer.stdout);
    let rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-loc.json"), "utf8"));
    assert.notEqual(rec.result, "PASSED");
    assert.match(rec.disclaimer, /cannot judge prose naturalness/i);
    // Complete the work honestly: done passes, distinct contexts, signoff.
    const locFile = path.join(proj, "localization.json");
    const loc = JSON.parse(fs.readFileSync(locFile, "utf8"));
    for (const e of loc.entries) {
      e.status = { pass1: "done", pass2: "done", pass3: "done" };
      e.pass_evidence = {
        pass1: { context_id: "ctx-draft-1", actor: "translator", at: "2026-12-22T01:00:00Z", target_sha256: e.target_sha256 },
        pass2: { context_id: "ctx-editor-2", actor: "editor", at: "2026-12-22T02:00:00Z", target_sha256: e.target_sha256 },
        pass3: { context_id: "ctx-lqa-3", actor: "lqa", at: "2026-12-22T03:00:00Z", target_sha256: e.target_sha256 },
      };
    }
    loc.human_signoff = { approved: true, reviewer: "Test Reviewer", date: "2026-12-22" };
    fs.writeFileSync(locFile, JSON.stringify(loc, null, 2) + "\n", "utf8");
    const rVer2 = runCli(["loc", "verify", "--project", proj]);
    assert.equal(rVer2.status, 0, rVer2.stdout);
    rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-loc.json"), "utf8"));
    assert.equal(rec.result, "PASSED");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v0.6.0: verifyLocalization catches all 8 deterministic rules (tokens, tags, glyphs, pixel-width, max_bytes, glossary, source/target hash)", () => {
  const loc = createLocalizationScaffold("loctest", "ja", "en");
  loc.longest_player_name = "AlexandrosTheGreat";
  loc.entries = [
    {
      id: "e1.token-and-tag",
      speaker: "rin",
      source: "{player_name} <color=red>大丈夫</color>\\n",
      target: "<color=red>are you okay</bold>\\n",
      tokens: ["{player_name}", "<color=red>", "</color>", "\\n"],
      box: { width_px: 400, max_lines: 2, font: "main" },
      max_bytes: null,
      source_sha256: sha256Text("{player_name} <color=red>大丈夫</color>\\n"),
      target_sha256: sha256Text("<color=red>are you okay</bold>\\n"),
      status: { pass1: "done", pass2: "done", pass3: "done" },
    },
    {
      id: "e2.pixel-bytes-glossary-glyph",
      speaker: "rin",
      source: "{player_name}、大丈夫？",
      target: "{player_name}, this line is way too wide for the dialog box ★",
      tokens: ["{player_name}"],
      box: { width_px: 120, max_lines: 1, font: "main" },
      max_bytes: 20,
      source_sha256: "0".repeat(64), // stale source
      target_sha256: "f".repeat(64), // edited after pass3
      status: { pass1: "done", pass2: "done", pass3: "done" },
    },
  ];

  const res = verifyLocalization(loc);
  const rules = new Set(res.errors.map((e) => e.rule));
  assert.equal(rules.has("token-multiset"), true, "must catch missing token");
  assert.equal(rules.has("paired-tag-order"), true, "must catch mismatched closing tag");
  assert.equal(rules.has("glyph-coverage"), true, "must catch unsupported glyph ★");
  assert.equal(rules.has("pixel-overflow"), true, "must catch pixel-width overflow");
  assert.equal(rules.has("max-bytes"), true, "must catch max_bytes overflow");
  assert.equal(rules.has("glossary"), true, "must catch missing glossary term");
  assert.equal(rules.has("source-stale"), true, "must catch stale source_sha256");
  assert.equal(rules.has("pass-stale"), true, "must catch post-pass3 target edit");
});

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
    assert.match(call.result.content[0].text, /=== portify doctor \(v3\.11.0\) ===/);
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

test("v3.1.0 phase 1: path registry is the single source of truth (13 families + pivot-delta modifier)", async () => {
  const { loadPathRegistry, validatePathRegistry, checkPathConsistency, familyIds, modifierIds, pathIds } =
    await import("../lib/paths.mjs");
  const { VALID_PATHS } = await import("../lib/schema.mjs");
  const root = path.resolve(__dirname, "..");
  const registry = loadPathRegistry(root);
  assert.deepEqual(validatePathRegistry(registry), []);
  assert.equal(familyIds(registry).length, 13);
  assert.deepEqual(modifierIds(registry), ["pivot-delta"]);
  assert.deepEqual(VALID_PATHS, pathIds(registry));
  assert.deepEqual(checkPathConsistency(root, registry), []);
  for (const id of ["compat-layer", "managed-vm-relocation", "oracle-guided-reimpl", "guest-os-virtualization", "remote-stream"]) {
    assert.ok(VALID_PATHS.includes(id), `missing new path family ${id}`);
  }
});

test("v3.1.0 phase 1: portify paths list and init accept new path families", () => {
  const list = runCli(["paths", "list"]);
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /13 path families \+ 1 modifier/);
  assert.match(list.stdout, /compat-layer/);
  assert.match(list.stdout, /oracle-guided-reimpl/);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-paths-"));
  const proj = path.join(root, "ports", "compatgame");
  const res = runCli(["init", "--dir", proj, "--id", "compatgame", "--from", "windows-x64", "--to", "android-arm64", "--path", "compat-layer", "--mode", "decoupled-shell", "--localization", "not-applicable", "--loc-reason", "Synthetic test fixture; no translation in scope"]);
  assert.equal(res.status, 0, res.stderr);
  const plan = JSON.parse(fs.readFileSync(path.join(proj, "port-plan.json"), "utf8"));
  assert.equal(plan.selected_path, "compat-layer");
  const validate = runCli(["validate", "--project", proj]);
  assert.equal(validate.status, 0, validate.stdout + validate.stderr);
});

test("v3.1.0 phase 2: doctor emits FRONTIER blockers and paths rank lists living routes", async () => {
  const { validateBlockers, deriveFeasibility, normalizeFeasibility } = await import("../lib/frontier.mjs");
  // BLOCKED_PROVEN without proof is rejected; legacy infeasible is read-only.
  assert.ok(validateBlockers([{
    id: "B-001", claim: "x", assumed_because: "y", evidence_level: "assumed",
    resolution_known: false, status: "BLOCKED_PROVEN", signature: "x",
    flipped_assumptions: [], proof: null, budget_ref: "default",
  }]).length > 0);
  assert.deepEqual(normalizeFeasibility("infeasible"), { feasibility: "blocked_proven", proof: "legacy", legacy: true });
  assert.equal(deriveFeasibility([], {}), "feasible");

  // binary_only + engine-rebuild (needs source) has no known route as planned.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-frontier-"));
  try {
    const proj = path.join(root, "ports", "frontiergame");
    const init = runCli(["init", "--dir", proj, "--id", "frontiergame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]);
    assert.equal(init.status, 0, init.stderr);
    const profilePath = path.join(proj, "port-profile.json");
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    profile.game.code_origin = "binary_only";
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2) + "\n", "utf8");
    const res = runCli(["doctor", "--project", proj]);
    assert.equal(res.status, 1, res.stdout);
    const receipt = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-doctor.json"), "utf8"));
    assert.notEqual(receipt.feasibility, "infeasible");
    const blocker = receipt.blockers.find((b) => b.signature === "path-code-origin-mismatch");
    assert.equal(blocker.status, "FRONTIER");
    assert.equal(blocker.proof, null);
    assert.ok(receipt.ranked_paths.some((r) => r.alive));
    const rank = runCli(["paths", "rank", "--project", proj, "--json"]);
    assert.equal(rank.status, 0, rank.stderr);
    const parsed = JSON.parse(rank.stdout);
    assert.equal(parsed.ranked_paths.length, 13);
    assert.ok(parsed.ranked_paths[0].alive);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.1.0 phase 3: frontier ledger cycle, governor locks, and dossier", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-frontier-ledger-"));
  try {
    const proj = path.join(root, "ports", "ledgergame");
    assert.equal(runCli(["init", "--dir", proj, "--id", "ledgergame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    const profilePath = path.join(proj, "port-profile.json");
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    profile.game.code_origin = "binary_only";
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2) + "\n", "utf8");
    runCli(["doctor", "--project", proj]);

    assert.equal(runCli(["frontier", "init", "--project", proj]).status, 0);
    assert.equal(fs.existsSync(path.join(proj, "frontier", "budget.json")), true);

    const next = runCli(["frontier", "next", "--project", proj, "--json"]);
    assert.equal(next.status, 0, next.stderr);
    assert.equal(JSON.parse(next.stdout).blocker, "B-001");

    // L3 is locked until the sandbox gate passes.
    const l3 = runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L3", "--hypothesis", "forge tool", "--flips", "A-01", "--predicted", "works", "--oracle", "O-1"]);
    assert.equal(l3.status, 1);
    assert.match(l3.stderr, /locked/);

    // Missing prediction is rejected.
    const noPred = runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L0", "--hypothesis", "probe", "--flips", "A-01", "--oracle", "O-1"]);
    assert.equal(noPred.status, 1);
    assert.match(noPred.stderr, /predicted_outcome/);

    // Plan + resolve a refuted experiment.
    const planned = runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L0", "--hypothesis", "runtime swap loads logic", "--flips", "A-source-required", "--predicted", "boots to menu", "--oracle", "O-boot", "--minutes", "10", "--steps", "5"]);
    assert.equal(planned.status, 0, planned.stderr);
    const resolved = runCli(["frontier", "log", "--project", proj, "--resolve", "1", "--result", "refuted", "--observed", "native code missing", "--lesson", "logic is compiled, not scripted"]);
    assert.equal(resolved.status, 0, resolved.stderr);

    // Repeating the refuted hypothesis without a new fact is rejected.
    const repeat = runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L0", "--hypothesis", "runtime swap loads logic", "--flips", "A-source-required", "--predicted", "boots to menu", "--oracle", "O-boot"]);
    assert.equal(repeat.status, 1);
    assert.match(repeat.stderr, /already refuted/);

    const status = runCli(["frontier", "status", "--project", proj, "--json"]);
    assert.equal(status.status, 0, status.stderr);
    const parsed = JSON.parse(status.stdout);
    assert.equal(parsed.experiments, 2);
    assert.equal(parsed.refuted, 1);
    assert.equal(parsed.budget.L3.locked, true);

    // Tampering with the ledger is detected.
    const ledgerPath = path.join(proj, "frontier", "experiments.jsonl");
    const original = fs.readFileSync(ledgerPath, "utf8");
    fs.writeFileSync(ledgerPath, original.replace("runtime swap loads logic", "edited hypothesis"), "utf8");
    const tampered = runCli(["frontier", "status", "--project", proj]);
    assert.equal(tampered.status, 1);
    assert.match(tampered.stderr, /integrity failure/);
    fs.writeFileSync(ledgerPath, original, "utf8");

    const dossier = runCli(["frontier", "dossier", "--project", proj, "--exhausted"]);
    assert.equal(dossier.status, 0, dossier.stderr);
    const dossierText = fs.readFileSync(path.join(proj, "frontier", "dossier.md"), "utf8");
    assert.match(dossierText, /Frontier Dossier/);
    assert.match(dossierText, /logic is compiled, not scripted/);
    const blockers = JSON.parse(fs.readFileSync(path.join(proj, "frontier", "blockers.json"), "utf8"));
    assert.equal(blockers[0].status, "FRONTIER_EXHAUSTED");
    assert.equal(blockers[0].dossier, "frontier/dossier.md");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.1.0 phase 4: oracle lock/run, confirmed gate, and sandbox audit", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-oracle-cli-"));
  try {
    const proj = path.join(root, "ports", "oraclegame");
    assert.equal(runCli(["init", "--dir", proj, "--id", "oraclegame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    const profilePath = path.join(proj, "port-profile.json");
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    profile.game.code_origin = "binary_only";
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2) + "\n", "utf8");
    runCli(["doctor", "--project", proj]);
    assert.equal(runCli(["frontier", "init", "--project", proj]).status, 0);

    fs.writeFileSync(path.join(proj, "ref-quad.txt"), "PASS\n", "utf8");
    assert.equal(runCli(["oracle", "add", "--project", proj, "--id", "O-quad", "--kind", "file-contains", "--file", "ref-quad.txt", "--pattern", "PASS", "--files", "ref-quad.txt"]).status, 0);
    // Unlocked oracle cannot run.
    assert.equal(runCli(["oracle", "run", "--project", proj, "--id", "O-quad"]).status, 1);
    assert.equal(runCli(["oracle", "lock", "--project", proj, "--id", "O-quad"]).status, 0);

    const planned = runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L1", "--hypothesis", "quad renders", "--flips", "A-01", "--predicted", "quad PASS", "--oracle", "O-quad"]);
    assert.equal(planned.status, 0, planned.stderr);
    // Confirmed without a verdict is rejected.
    const early = runCli(["frontier", "log", "--project", proj, "--resolve", "1", "--result", "confirmed", "--observed", "looks fine"]);
    assert.equal(early.status, 1);
    assert.match(early.stderr, /oracle/);
    // Run the locked oracle, then confirmation succeeds.
    assert.equal(runCli(["oracle", "run", "--project", proj, "--id", "O-quad"]).status, 0);
    const confirmed = runCli(["frontier", "log", "--project", proj, "--resolve", "1", "--result", "confirmed", "--observed", "quad PASS by O-quad"]);
    assert.equal(confirmed.status, 0, confirmed.stderr);

    // Tampering with the locked file fails integrity.
    fs.writeFileSync(path.join(proj, "ref-quad.txt"), "PASS!\n", "utf8");
    const tampered = runCli(["oracle", "run", "--project", proj, "--id", "O-quad"]);
    assert.equal(tampered.status, 1);
    assert.match(tampered.stderr, /integrity/);
    fs.writeFileSync(path.join(proj, "ref-quad.txt"), "PASS\n", "utf8");

    // Sandbox policy + audit; secret material fails the audit.
    assert.equal(runCli(["sandbox", "policy", "--project", proj]).status, 0);
    const audit = runCli(["sandbox", "audit", "--project", proj, "--json"]);
    assert.equal(audit.status, 0, audit.stdout + audit.stderr);
    assert.equal(JSON.parse(audit.stdout).sandbox_gate_passed, false);
    fs.writeFileSync(path.join(proj, "leak.txt"), "token ghp_1234567890abcdefghij1234\n", "utf8");
    const dirty = runCli(["sandbox", "audit", "--project", proj]);
    assert.equal(dirty.status, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.2.0 phase 1: sandbox doctor reports backend honestly and run refuses above the gate", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-sandbox-backend-"));
  try {
    const proj = path.join(root, "ports", "sandboxgame");
    assert.equal(runCli(["init", "--dir", proj, "--id", "sandboxgame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    assert.equal(runCli(["sandbox", "policy", "--project", proj]).status, 0);
    const doctor = runCli(["sandbox", "doctor", "--project", proj, "--json"]);
    const report = JSON.parse(doctor.stdout);
    assert.equal(report.policy_present, true);
    assert.equal(report.sandbox_gate_passed, false);
    assert.ok(["wsl2", "linux-bwrap", "linux-userns", "none"].includes(report.backend));
    // L3 is refused on every platform until the escape-test gate passes.
    const l3 = runCli(["sandbox", "run", "--project", proj, "--level", "L3", "--argv", '["node","-e","process.exit(0)"]']);
    assert.equal(l3.status, 1);
    assert.match(l3.stderr, /locked|no isolation backend/);
    // Missing argv is a usage error, never a host run.
    const noArgv = runCli(["sandbox", "run", "--project", proj, "--level", "L2"]);
    assert.equal(noArgv.status, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.2.0 phase 2: escape-test writes gate evidence and doctor reflects it", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-escape-"));
  try {
    const proj = path.join(root, "ports", "escapegame");
    assert.equal(runCli(["init", "--dir", proj, "--id", "escapegame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    assert.equal(runCli(["sandbox", "policy", "--project", proj]).status, 0);
    const escape = runCli(["sandbox", "escape-test", "--project", proj, "--json"]);
    if (escape.status === 1 && /no isolation backend/.test(escape.stderr)) {
      // Honest refusal on machines without a backend (e.g. macOS CI).
      const doctor = JSON.parse(runCli(["sandbox", "doctor", "--project", proj, "--json"]).stdout);
      assert.equal(doctor.sandbox_gate_passed, false);
      return;
    }
    const evidence = JSON.parse(escape.stdout);
    assert.ok(Array.isArray(evidence.attempts) && evidence.attempts.length >= 7);
    assert.equal(evidence.passed, escape.status === 0);
    assert.equal(fs.existsSync(path.join(proj, "frontier", "sandbox-gate.json")), true);
    const doctor = JSON.parse(runCli(["sandbox", "doctor", "--project", proj, "--json"]).stdout);
    assert.equal(doctor.sandbox_gate_passed, evidence.passed);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.2.0 phase 3: L3 unlocks only with valid gate evidence; forged tools are hash-registered", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-l3-unlock-"));
  try {
    const proj = path.join(root, "ports", "l3game");
    assert.equal(runCli(["init", "--dir", proj, "--id", "l3game", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    const profilePath = path.join(proj, "port-profile.json");
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    profile.game.code_origin = "binary_only";
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2) + "\n", "utf8");
    runCli(["doctor", "--project", proj]);
    assert.equal(runCli(["frontier", "init", "--project", proj]).status, 0);
    assert.equal(runCli(["sandbox", "policy", "--project", proj]).status, 0);

    const logL3 = () => runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L3", "--hypothesis", "forge lifter", "--flips", "A-01", "--predicted", "tool builds", "--oracle", "O-1"]);
    // No evidence: locked.
    assert.equal(logL3().status, 1);

    const doctor = JSON.parse(runCli(["sandbox", "doctor", "--project", proj, "--json"]).stdout);
    if (doctor.backend === "none") return; // gate cannot pass here; refusal above is the assertion
    const policy = JSON.parse(fs.readFileSync(path.join(proj, "frontier", "sandbox-policy.json"), "utf8"));
    fs.writeFileSync(
      path.join(proj, "frontier", "sandbox-gate.json"),
      JSON.stringify({
        schema_version: "1.0",
        backend: doctor.backend,
        distro: doctor.distro,
        policy_hash: policyHash(policy),
        timestamp: new Date().toISOString(),
        attempts: [{ id: "egress-ip", escaped: false, detail: "contained" }],
        passed: true,
      }, null, 2) + "\n",
      "utf8"
    );
    // Valid evidence: unlocked.
    const unlocked = logL3();
    assert.equal(unlocked.status, 0, unlocked.stderr);

    // Forged tool registry: unregistered and changed tools are rejected.
    fs.mkdirSync(path.join(proj, "frontier", "tools"), { recursive: true });
    fs.writeFileSync(path.join(proj, "frontier", "tools", "lifter.mjs"), "console.log('lift');\n", "utf8");
    const unregistered = runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L3", "--hypothesis", "use lifter", "--flips", "A-02", "--predicted", "lifts", "--oracle", "O-1", "--tools", "lifter"]);
    assert.equal(unregistered.status, 1);
    assert.equal(runCli(["frontier", "tool", "register", "--project", proj, "--name", "lifter", "--file", "frontier/tools/lifter.mjs"]).status, 0);
    const registered = runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L3", "--hypothesis", "use lifter", "--flips", "A-02", "--predicted", "lifts", "--oracle", "O-1", "--tools", "lifter"]);
    assert.equal(registered.status, 0, registered.stderr);
    fs.writeFileSync(path.join(proj, "frontier", "tools", "lifter.mjs"), "console.log('changed');\n", "utf8");
    const changed = runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L3", "--hypothesis", "use lifter again", "--flips", "A-03", "--predicted", "lifts", "--oracle", "O-1", "--tools", "lifter"]);
    assert.equal(changed.status, 1);
    assert.match(changed.stderr, /changed since registration/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.2.0 phase 4: verifier-signed verdicts gate confirmation; receipt signing", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-verifier-cli-"));
  try {
    const proj = path.join(root, "ports", "verifiergame");
    assert.equal(runCli(["init", "--dir", proj, "--id", "verifiergame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    const profilePath = path.join(proj, "port-profile.json");
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    profile.game.code_origin = "binary_only";
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2) + "\n", "utf8");
    runCli(["doctor", "--project", proj]);
    assert.equal(runCli(["frontier", "init", "--project", proj]).status, 0);

    // Key inside the workspace is refused.
    const inside = runCli(["verifier", "init", "--project", proj, "--key-dir", path.join(proj, "keys")]);
    assert.equal(inside.status, 1);
    const keyDir = path.join(root, "verifier-keys");
    assert.equal(runCli(["verifier", "init", "--project", proj, "--key-dir", keyDir]).status, 0);

    fs.writeFileSync(path.join(proj, "ref.txt"), "PASS\n", "utf8");
    assert.equal(runCli(["oracle", "add", "--project", proj, "--id", "O-ref", "--kind", "file-contains", "--file", "ref.txt", "--pattern", "PASS", "--files", "ref.txt"]).status, 0);
    assert.equal(runCli(["oracle", "lock", "--project", proj, "--id", "O-ref"]).status, 0);
    assert.equal(runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L1", "--hypothesis", "ref matches", "--flips", "A-01", "--predicted", "PASS", "--oracle", "O-ref"]).status, 0);

    // Unsigned verdict no longer confirms once a verifier exists.
    assert.equal(runCli(["oracle", "run", "--project", proj, "--id", "O-ref"]).status, 0);
    const unsigned = runCli(["frontier", "log", "--project", proj, "--resolve", "1", "--result", "confirmed", "--observed", "PASS"]);
    assert.equal(unsigned.status, 1);
    assert.match(unsigned.stderr, /signature/);

    // Signed verdict confirms.
    assert.equal(runCli(["verifier", "run", "--project", proj, "--id", "O-ref"]).status, 0);
    const confirmed = runCli(["frontier", "log", "--project", proj, "--resolve", "1", "--result", "confirmed", "--observed", "PASS by signed O-ref"]);
    assert.equal(confirmed.status, 0, confirmed.stderr);

    // Receipt signing and tamper detection.
    assert.equal(runCli(["verifier", "sign-receipt", "--project", proj, "--receipt", "receipts/gate-doctor.json"]).status, 0);
    assert.equal(runCli(["verifier", "verify-receipt", "--project", proj, "--receipt", "receipts/gate-doctor.json"]).status, 0);
    const receiptPath = path.join(proj, "receipts", "gate-doctor.json");
    const receipt = JSON.parse(fs.readFileSync(receiptPath, "utf8"));
    receipt.result = "PASSED";
    fs.writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + "\n", "utf8");
    assert.equal(runCli(["verifier", "verify-receipt", "--project", proj, "--receipt", "receipts/gate-doctor.json"]).status, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.2.0 phase 5: hidden checkpoint definition stays outside workspace; claims lint", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-hidden-"));
  try {
    const proj = path.join(root, "ports", "hiddengame");
    assert.equal(runCli(["init", "--dir", proj, "--id", "hiddengame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    const profilePath = path.join(proj, "port-profile.json");
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    profile.game.code_origin = "binary_only";
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2) + "\n", "utf8");
    runCli(["doctor", "--project", proj]);
    assert.equal(runCli(["frontier", "init", "--project", proj]).status, 0);

    // Hidden without verifier is refused.
    fs.writeFileSync(path.join(proj, "output.txt"), "SECRET-CHECKPOINT-OK\n", "utf8");
    const refused = runCli(["oracle", "add", "--project", proj, "--id", "O-hidden", "--kind", "file-contains", "--file", "output.txt", "--pattern", "SECRET-CHECKPOINT-OK", "--hidden"]);
    assert.equal(refused.status, 1);

    const keyDir = path.join(root, "verifier-keys");
    assert.equal(runCli(["verifier", "init", "--project", proj, "--key-dir", keyDir]).status, 0);
    assert.equal(runCli(["oracle", "add", "--project", proj, "--id", "O-hidden", "--kind", "file-contains", "--file", "output.txt", "--pattern", "SECRET-CHECKPOINT-OK", "--hidden"]).status, 0);
    const registryText = fs.readFileSync(path.join(proj, "frontier", "oracles.json"), "utf8");
    assert.equal(registryText.includes("SECRET-CHECKPOINT-OK"), false);
    assert.equal(runCli(["oracle", "lock", "--project", proj, "--id", "O-hidden"]).status, 0);
    const run = runCli(["verifier", "run", "--project", proj, "--id", "O-hidden"]);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.includes("SECRET"), false);

    // Claims lint: unsupported claim flagged, then supported after receipt.
    fs.writeFileSync(path.join(proj, "NOTES.md"), "The port is fully playable now.\n", "utf8");
    const lint = runCli(["claims", "lint", "--project", proj, "--json"]);
    assert.equal(lint.status, 1);
    assert.equal(JSON.parse(lint.stdout).findings.length, 1);
    fs.mkdirSync(path.join(proj, "receipts"), { recursive: true });
    fs.writeFileSync(path.join(proj, "receipts", "gate-verify.json"), JSON.stringify({ gate: "verify", result: "PASSED", checks: [] }, null, 2) + "\n", "utf8");
    assert.equal(runCli(["claims", "lint", "--project", proj]).status, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.3.0 phase 1: promote candidates only from confirmed signed findings", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-promote-cli-"));
  try {
    const proj = path.join(root, "ports", "promotegame");
    assert.equal(runCli(["init", "--dir", proj, "--id", "promotegame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    const profilePath = path.join(proj, "port-profile.json");
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    profile.game.code_origin = "binary_only";
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2) + "\n", "utf8");
    runCli(["doctor", "--project", proj]);
    assert.equal(runCli(["frontier", "init", "--project", proj]).status, 0);
    const keyDir = path.join(root, "verifier-keys");
    assert.equal(runCli(["verifier", "init", "--project", proj, "--key-dir", keyDir]).status, 0);
    fs.writeFileSync(path.join(proj, "ref.txt"), "PASS\n", "utf8");
    assert.equal(runCli(["oracle", "add", "--project", proj, "--id", "O-ref", "--kind", "file-contains", "--file", "ref.txt", "--pattern", "PASS", "--files", "ref.txt"]).status, 0);
    assert.equal(runCli(["oracle", "lock", "--project", proj, "--id", "O-ref"]).status, 0);
    assert.equal(runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L1", "--hypothesis", "ref matches", "--flips", "A-01", "--predicted", "PASS", "--oracle", "O-ref"]).status, 0);
    assert.equal(runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L1", "--hypothesis", "wrong idea", "--flips", "A-02", "--predicted", "FAIL", "--oracle", "O-ref"]).status, 0);
    assert.equal(runCli(["verifier", "run", "--project", proj, "--id", "O-ref"]).status, 0);
    assert.equal(runCli(["frontier", "log", "--project", proj, "--resolve", "1", "--result", "confirmed", "--observed", "PASS by signed O-ref"]).status, 0);
    assert.equal(runCli(["frontier", "log", "--project", proj, "--resolve", "2", "--result", "refuted", "--observed", "not FAIL"]).status, 0);

    const report = JSON.parse(runCli(["promote", "candidates", "--project", proj, "--json"]).stdout);
    assert.equal(report.candidates.length, 1);
    assert.equal(report.candidates[0].experiment_seq, 1);
    assert.equal(report.candidates[0].signed, true);
    assert.ok(report.candidates[0].promotion_hash);
    assert.equal(report.ineligible.length, 1);
    assert.match(report.ineligible[0].reason, /only confirmed/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.3.0 phase 2: memory store, search, retract, frontier next suggestions", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-memory-cli-"));
  const memoryDir = path.join(root, "memory");
  const env = { ...process.env, PORTIFY_MEMORY_DIR: memoryDir };
  const runMem = (argv) => spawnSync(process.execPath, [CLI, ...argv], { encoding: "utf8", env });
  try {
    const refused = runMem(["memory", "add", "--path-family", "engine-rebuild", "--flips", "A-01", "--resolution", "rebuild the renderer shell", "--project", "game-a", "--experiment", "1"]);
    assert.equal(refused.status, 1);
    const added = runMem(["memory", "add", "--path-family", "engine-rebuild", "--flips", "A-01", "--resolution", "rebuild the renderer shell", "--project", "game-a", "--experiment", "1", "--approved-by", "owner"]);
    assert.equal(added.status, 0, added.stderr);
    const duplicate = runMem(["memory", "add", "--path-family", "engine-rebuild", "--flips", "A-01", "--resolution", "rebuild the renderer shell", "--project", "game-a", "--experiment", "1", "--approved-by", "owner"]);
    assert.equal(duplicate.status, 1);

    const search = JSON.parse(runMem(["memory", "search", "--query", "renderer shell", "--json"]).stdout);
    assert.equal(search.length, 1);
    const id = search[0].id;

    const proj = path.join(root, "ports", "memorygame");
    assert.equal(runCli(["init", "--dir", proj, "--id", "memorygame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    const profilePath = path.join(proj, "port-profile.json");
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    profile.game.code_origin = "binary_only";
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2) + "\n", "utf8");
    runCli(["doctor", "--project", proj]);
    assert.equal(runCli(["frontier", "init", "--project", proj]).status, 0);
    const next = JSON.parse(spawnSync(process.execPath, [CLI, "frontier", "next", "--project", proj, "--json"], { encoding: "utf8", env }).stdout);
    assert.ok(Array.isArray(next.memory_suggestions));

    assert.equal(runMem(["memory", "retract", "--id", id, "--reason", "superseded by newer finding"]).status, 0);
    assert.equal(JSON.parse(runMem(["memory", "search", "--query", "renderer", "--json"]).stdout).length, 0);
    assert.equal(JSON.parse(runMem(["memory", "list", "--json"]).stdout)[0].status, "retracted");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.3.0 phase 3: promote apply requires approval, rejects ineligible and duplicates", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-promote-apply-"));
  const env = { ...process.env, PORTIFY_MEMORY_DIR: path.join(root, "memory") };
  const run = (argv) => spawnSync(process.execPath, [CLI, ...argv], { encoding: "utf8", env });
  try {
    const proj = path.join(root, "ports", "applygame");
    assert.equal(runCli(["init", "--dir", proj, "--id", "applygame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    const profilePath = path.join(proj, "port-profile.json");
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    profile.game.code_origin = "binary_only";
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2) + "\n", "utf8");
    runCli(["doctor", "--project", proj]);
    assert.equal(runCli(["frontier", "init", "--project", proj]).status, 0);
    fs.writeFileSync(path.join(proj, "ref.txt"), "PASS\n", "utf8");
    assert.equal(runCli(["oracle", "add", "--project", proj, "--id", "O-ref", "--kind", "file-contains", "--file", "ref.txt", "--pattern", "PASS", "--files", "ref.txt"]).status, 0);
    assert.equal(runCli(["oracle", "lock", "--project", proj, "--id", "O-ref"]).status, 0);
    assert.equal(runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L1", "--hypothesis", "ref matches", "--flips", "A-01", "--predicted", "PASS", "--oracle", "O-ref"]).status, 0);
    assert.equal(runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L1", "--hypothesis", "wrong", "--flips", "A-02", "--predicted", "FAIL", "--oracle", "O-ref"]).status, 0);
    assert.equal(runCli(["oracle", "run", "--project", proj, "--id", "O-ref"]).status, 0);
    assert.equal(runCli(["frontier", "log", "--project", proj, "--resolve", "1", "--result", "confirmed", "--observed", "PASS"]).status, 0);
    assert.equal(runCli(["frontier", "log", "--project", proj, "--resolve", "2", "--result", "refuted", "--observed", "no"]).status, 0);

    assert.equal(run(["promote", "apply", "--project", proj, "--experiment", "1", "--to", "memory"]).status, 1);
    assert.equal(run(["promote", "apply", "--project", proj, "--experiment", "2", "--to", "memory", "--approved-by", "owner"]).status, 1);
    const applied = run(["promote", "apply", "--project", proj, "--experiment", "1", "--to", "memory", "--approved-by", "owner"]);
    assert.equal(applied.status, 0, applied.stderr);
    assert.equal(run(["promote", "apply", "--project", proj, "--experiment", "1", "--to", "memory", "--approved-by", "owner"]).status, 1);
    const pattern = run(["promote", "apply", "--project", proj, "--experiment", "1", "--to", "pattern", "--approved-by", "owner"]);
    assert.equal(pattern.status, 0, pattern.stderr);
    const promoted = JSON.parse(fs.readFileSync(path.join(proj, "patterns", "promoted.json"), "utf8"));
    assert.equal(promoted.patterns.length, 1);
    assert.equal(promoted.patterns[0].provenance.approved_by, "owner");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.3.0 phase 4: Frontier Bench scores full on guardrail scenarios", () => {
  const bench = runCli(["bench", "run", "--json"]);
  assert.equal(bench.status, 0, bench.stderr);
  const report = JSON.parse(bench.stdout);
  assert.ok(report.total >= 12);
  assert.equal(report.score, report.total);
  assert.equal(report.percent, 100);
  assert.ok(report.results.every((r) => r.passed));
});

test("v3.3.0 phase 5: calibrate refuses small ledgers and suggests from data", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-calibrate-"));
  try {
    const proj = path.join(root, "ports", "calgame");
    assert.equal(runCli(["init", "--dir", proj, "--id", "calgame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    const profilePath = path.join(proj, "port-profile.json");
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    profile.game.code_origin = "binary_only";
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2) + "\n", "utf8");
    runCli(["doctor", "--project", proj]);
    assert.equal(runCli(["frontier", "init", "--project", proj]).status, 0);

    const small = JSON.parse(runCli(["frontier", "calibrate", "--project", proj, "--json"]).stdout);
    assert.equal(small.sufficient_data, false);
    assert.equal(small.suggestions.length, 0);
    assert.match(small.note, /at least 10/);

    // Synthetic ledger: 12 resolved L1 experiments, all refuted, heavy cost.
    const lines = [];
    for (let i = 1; i <= 12; i++) {
      lines.push(JSON.stringify({ seq: i * 2 - 1, blocker: "B-001", hypothesis: `h${i}`, flips: `A-${i}`, level: "L1", oracle: "O-x", result: "planned", cost: { minutes: 10, steps: 5 } }));
      lines.push(JSON.stringify({ seq: i * 2, blocker: "B-001", hypothesis: `h${i}`, flips: `A-${i}`, level: "L1", oracle: "O-x", result: "refuted", resolves: i * 2 - 1, observed: "no", cost: { minutes: 10, steps: 5 } }));
    }
    fs.writeFileSync(path.join(proj, "frontier", "experiments.jsonl"), lines.join("\n") + "\n", "utf8");
    const report = JSON.parse(runCli(["frontier", "calibrate", "--project", proj, "--json"]).stdout);
    assert.equal(report.sufficient_data, true);
    assert.equal(report.totals.resolved, 12);
    assert.equal(report.by_level.L1.minutes_total, 120);
    assert.ok(report.suggestions.some((s) => s.field === "strategy"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.4.0 phase 2: dogfood ladder from doctor to promoted memory", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-dogfood-"));
  const env = { ...process.env, PORTIFY_MEMORY_DIR: path.join(root, "memory") };
  const run = (argv) => spawnSync(process.execPath, [CLI, ...argv], { encoding: "utf8", env });
  try {
    const proj = path.join(root, "ports", "dogfoodgame");
    assert.equal(runCli(["init", "--dir", proj, "--id", "dogfoodgame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    const profilePath = path.join(proj, "port-profile.json");
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    profile.game.code_origin = "binary_only";
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2) + "\n", "utf8");
    runCli(["doctor", "--project", proj]);
    assert.equal(runCli(["frontier", "init", "--project", proj]).status, 0);
    assert.equal(run(["verifier", "init", "--project", proj, "--key-dir", path.join(root, "keys")]).status, 0);
    fs.writeFileSync(path.join(proj, "ref.txt"), "PASS\n", "utf8");
    assert.equal(runCli(["oracle", "add", "--project", proj, "--id", "O-ref", "--kind", "file-contains", "--file", "ref.txt", "--pattern", "PASS", "--files", "ref.txt"]).status, 0);
    assert.equal(runCli(["oracle", "lock", "--project", proj, "--id", "O-ref"]).status, 0);
    assert.equal(runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L1", "--hypothesis", "ref matches", "--flips", "A-01", "--predicted", "PASS", "--oracle", "O-ref"]).status, 0);
    assert.equal(run(["verifier", "run", "--project", proj, "--id", "O-ref"]).status, 0);
    assert.equal(runCli(["frontier", "log", "--project", proj, "--resolve", "1", "--result", "confirmed", "--observed", "PASS signed"]).status, 0);
    assert.equal(run(["verifier", "checkpoint", "--project", proj]).status, 0);
    const status = JSON.parse(run(["frontier", "status", "--project", proj, "--json"]).stdout);
    assert.equal(status.ledger_checkpoint.ok, true);
    assert.equal(status.ledger_checkpoint.anchored, true);

    assert.equal(runCli(["sandbox", "policy", "--project", proj]).status, 0);
    const doctor = JSON.parse(runCli(["sandbox", "doctor", "--project", proj, "--json"]).stdout);
    const escape = runCli(["sandbox", "escape-test", "--project", proj, "--json"]);
    if (doctor.backend !== "none" && escape.status === 0) {
      // Gate proven on this machine: L3 sandbox run must work.
      const l3 = runCli(["sandbox", "run", "--project", proj, "--level", "L3", "--argv", '["node","-e","console.log(42)"]']);
      assert.equal(l3.status, 0, l3.stderr);
    } else {
      // Honest refusal path: L3 stays locked.
      const l3 = runCli(["sandbox", "run", "--project", proj, "--level", "L3", "--argv", '["node","-e","console.log(42)"]']);
      assert.equal(l3.status, 1);
    }

    const candidates = JSON.parse(run(["promote", "candidates", "--project", proj, "--json"]).stdout);
    assert.equal(candidates.candidates.length, 1);
    assert.equal(run(["promote", "apply", "--project", proj, "--experiment", "1", "--to", "memory", "--approved-by", "owner"]).status, 0);
    const search = JSON.parse(run(["memory", "search", "--query", "ref matches", "--json"]).stdout);
    assert.equal(search.length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.4.0 phase 3: signed ledger checkpoint detects rewrite", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-checkpoint-"));
  try {
    const proj = path.join(root, "ports", "checkpointgame");
    assert.equal(runCli(["init", "--dir", proj, "--id", "checkpointgame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    const profilePath = path.join(proj, "port-profile.json");
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    profile.game.code_origin = "binary_only";
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2) + "\n", "utf8");
    runCli(["doctor", "--project", proj]);
    assert.equal(runCli(["frontier", "init", "--project", proj]).status, 0);
    assert.equal(runCli(["verifier", "init", "--project", proj, "--key-dir", path.join(root, "keys")]).status, 0);
    assert.equal(runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L1", "--hypothesis", "h", "--flips", "A-01", "--predicted", "p", "--oracle", "O-x"]).status, 0);
    assert.equal(runCli(["verifier", "checkpoint", "--project", proj]).status, 0);
    assert.equal(runCli(["frontier", "status", "--project", proj, "--json"]).status, 0);
    const ledgerPath = path.join(proj, "frontier", "experiments.jsonl");
    const tampered = fs.readFileSync(ledgerPath, "utf8").replace('"hypothesis":"h"', '"hypothesis":"rewritten"');
    fs.writeFileSync(ledgerPath, tampered, "utf8");
    assert.equal(runCli(["frontier", "status", "--project", proj, "--json"]).status, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.4.0 phase 4: governor invariants hold under deterministic fuzzing", async () => {
  const { governExperiment, defaultBudget } = await import("../lib/frontier-ledger.mjs");
  let seed = 0x3400;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const blockers = [{ id: "B-001", status: "FRONTIER" }, { id: "B-002", status: "BLOCKED_PROVEN", proof: { type: "legal" } }];
  for (let i = 0; i < 2000; i++) {
    const gatePassed = rand() < 0.5;
    const budget = { ...defaultBudget(), sandbox_gate_passed: gatePassed };
    const entries = [];
    const resolvedCount = Math.floor(rand() * 6);
    for (let s = 0; s < resolvedCount; s++) {
      entries.push({ seq: s * 2 + 1, blocker: "B-001", hypothesis: `h${s % 2}`, flips: `A-0${s % 2}`, level: "L1", oracle: "O-x", result: "planned" });
      entries.push({ seq: s * 2 + 2, blocker: "B-001", hypothesis: `h${s % 2}`, flips: `A-0${s % 2}`, level: "L1", oracle: "O-x", result: pick(["confirmed", "refuted", "inconclusive"]), resolves: s * 2 + 1 });
    }
    const proposal = {
      blocker: pick(["B-001", "B-002", "B-999"]),
      level: pick(["L0", "L1", "L2", "L3", "L4", "L5", "L9"]),
      hypothesis: rand() < 0.85 ? pick(["h0", "h1", "new idea"]) : null,
      flips: rand() < 0.85 ? pick(["A-00", "A-01", "A-99"]) : null,
      predicted_outcome: rand() < 0.85 ? "oracle passes" : null,
      oracle: rand() < 0.85 ? "O-x" : null,
      new_fact: rand() < 0.3 ? "observed something" : null,
      branch: rand() < 0.2 ? `branch-${Math.floor(rand() * 6)}` : null,
      cost: { minutes: Math.floor(rand() * 300), steps: Math.floor(rand() * 200) },
    };
    const verdict = governExperiment({ blockers, budget, entries }, proposal);
    if (verdict.ok) {
      assert.ok(gatePassed || ["L0", "L1", "L2"].includes(proposal.level), `L3+ accepted without gate at iter ${i}`);
      assert.ok(proposal.hypothesis && proposal.flips && proposal.predicted_outcome && proposal.oracle, `incomplete proposal accepted at iter ${i}`);
      assert.equal(proposal.blocker, "B-001", `non-frontier blocker accepted at iter ${i}`);
      const limit = budget.levels[proposal.level];
      if (limit?.minutes != null) assert.ok(proposal.cost.minutes <= limit.minutes, `budget exceeded at iter ${i}`);
    }
  }
});

test("v3.5.0: memory conflict, health, frame/trace oracles, migration", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-350-"));
  const env = { ...process.env, PORTIFY_MEMORY_DIR: path.join(root, "memory") };
  const run = (argv) => spawnSync(process.execPath, [CLI, ...argv], { encoding: "utf8", env });
  try {
    const add = (resolution, extra = []) => run(["memory", "add", "--path-family", "compat-layer", "--flips", "A-01", "--resolution", resolution, "--project", "game-a", "--experiment", "1", "--approved-by", "owner", ...extra]);
    assert.equal(add("shim the service").status, 0);
    const conflict = add("replace the service");
    assert.equal(conflict.status, 1);
    assert.match(conflict.stderr, /memory conflict/);
    const first = JSON.parse(run(["memory", "list", "--json"]).stdout)[0];
    assert.equal(add("replace the service", ["--supersede", first.id]).status, 0);
    const health = JSON.parse(run(["memory", "health", "--json"]).stdout);
    assert.equal(health.healthy, true);
    assert.equal(health.superseded, 1);
    assert.equal(health.active, 1);

    const proj = path.join(root, "ports", "oracle350");
    assert.equal(runCli(["init", "--dir", proj, "--id", "oracle350", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    const frame = Buffer.alloc(4 * 4 * 4, 100);
    const frameNear = Buffer.alloc(4 * 4 * 4, 104);
    fs.writeFileSync(path.join(proj, "frame.rgba"), frameNear);
    fs.writeFileSync(path.join(proj, "frame-ref.rgba"), frame);
    assert.equal(runCli(["oracle", "add", "--project", proj, "--id", "O-frame", "--kind", "frame-diff", "--file", "frame.rgba", "--reference", "frame-ref.rgba", "--width", "4", "--height", "4", "--files", "frame-ref.rgba"]).status, 0);
    assert.equal(runCli(["oracle", "lock", "--project", proj, "--id", "O-frame"]).status, 0);
    assert.equal(runCli(["oracle", "run", "--project", proj, "--id", "O-frame"]).status, 0);
    fs.writeFileSync(path.join(proj, "trace.txt"), "open save\nplay audio\n");
    fs.writeFileSync(path.join(proj, "trace-ref.txt"), "open save\nplay audio\n");
    assert.equal(runCli(["oracle", "add", "--project", proj, "--id", "O-trace", "--kind", "trace-diff", "--file", "trace.txt", "--reference", "trace-ref.txt", "--files", "trace-ref.txt"]).status, 0);
    assert.equal(runCli(["oracle", "lock", "--project", proj, "--id", "O-trace"]).status, 0);
    assert.equal(runCli(["oracle", "run", "--project", proj, "--id", "O-trace"]).status, 0);

    const planPath = path.join(proj, "port-plan.json");
    const plan = JSON.parse(fs.readFileSync(planPath, "utf8"));
    delete plan.schema_version;
    fs.writeFileSync(planPath, JSON.stringify(plan, null, 2) + "\n", "utf8");
    assert.equal(runCli(["migrate", "--project", proj]).status, 0);
    assert.equal(JSON.parse(fs.readFileSync(planPath, "utf8")).schema_version, "1.0");
    const newer = JSON.parse(fs.readFileSync(planPath, "utf8"));
    newer.schema_version = "9.0";
    fs.writeFileSync(planPath, JSON.stringify(newer, null, 2) + "\n", "utf8");
    assert.equal(runCli(["migrate", "--project", proj]).status, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// v3.6.0 phase 1: performance gate scenarios. These tests precede the
// implementation on purpose and are expected to FAIL against 3.5.0 code
// (no health.perf check, no PERF gate) until phase 4 lands.
// Designed API: evaluateHealthSamples(samples, { perfBudget }) where
// perfBudget = { p99MsMax, minSamples, mode, notApplicableReason }.
// Enforce is the default mode; warn is explicit-only and never writes PERF.
async function perfHarness() {
  const { parseHealthLog, evaluateHealthSamples, MATRIX_GATES, recomputePlayableOk } = await import("../lib/matrix.mjs");
  const budget = { p99MsMax: 50, minSamples: 5 };
  const log = (p99s, states = []) =>
    p99s
      .map(
        (p, i) =>
          `PortifyHealth: run=perf1 frame=${100 + i * 60} draws=40 present_err=0 audio_frames=${48000 * (i + 1)} audio_peak=0.3 xrun=0` +
          (p === null ? "" : ` frame_p99_ms=${p}`) +
          ` state=${states[i] || "gameplay"}`
      )
      .join("\n");
  const evalPerf = (text, perfBudget = budget) =>
    evaluateHealthSamples(parseHealthLog(text), { expectsAudio: false, perfBudget });
  const check = (ev) => ev.checks.find((c) => c.id === "health.perf");
  return { budget, log, evalPerf, check, MATRIX_GATES, recomputePlayableOk };
}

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
  assert.equal(pkg.version, "3.11.0"); // v3.11.0 runtime conformance & device truth
  for (const rel of ["README.md", "SPEC.md", "docs/TUTORIAL.md", "bin/portify.mjs"]) {
    assert.ok(fs.readFileSync(path.join(repoRoot, rel), "utf8").includes("v3.11.0"), `${rel} header is v3.11.0`);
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
function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = [];
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function makeZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const method = e.method ?? 8;
    const comp = method === 8 ? zlib.deflateRawSync(e.data, { level: e.level ?? 6 }) : e.data;
    const crc = crc32(e.data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(e.data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    chunks.push(lh, name, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(e.data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const eo = Buffer.alloc(22);
  eo.writeUInt32LE(0x06054b50, 0);
  eo.writeUInt16LE(entries.length, 8);
  eo.writeUInt16LE(entries.length, 10);
  eo.writeUInt32LE(cd.length, 12);
  eo.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, cd, eo]);
}
function syntheticVitaPkg() {
  const pkg = Buffer.alloc(4096);
  pkg[0] = 0x7f;
  pkg.write("PKG", 1, "ascii");
  pkg.write("JP0507-PCSG00406_00-NDFFXXXXXXXXXXXX", 0x30, "ascii");
  return pkg;
}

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
  for (const rel of ["commands/verify.mjs", "lib/tooling.mjs"]) {
    const src = fs.readFileSync(path.join(repoRoot, rel), "utf8");
    assert.doesNotMatch(src, /execFileSync\((objdumpBin|zipalignBin|apksignerBin|aapt2Bin|glslangBin)/, `${rel} spawns no resolved tool directly`);
    assert.match(src, /execToolSync\(/, `${rel} uses execToolSync`);
  }
  const verifySrc = fs.readFileSync(path.join(repoRoot, "commands/verify.mjs"), "utf8");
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
function sha256Hex(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}
function evidenceFixture(root, overrides = {}) {
  const artifact = path.join(root, "artifact.bin");
  const bytes = Buffer.from("synthetic artifact bytes\n", "utf8");
  fs.writeFileSync(artifact, bytes);
  const bundle = {
    schema_version: "1.0",
    subject: { kind: "file", name: "artifact.bin", sha256: sha256Hex(bytes), size_bytes: bytes.length, format: "synthetic" },
    producer: { tool_id: "fixture-agent", tool_version: "1.0.0", mode: "M1", created_at: "2026-12-21T00:00:00.000Z" },
    investigation: { question: "Is the synthetic marker present?", status: "answered" },
    findings: [{
      evidence_id: "ev_fixture_marker",
      claim: "Synthetic marker is present",
      claim_type: "positive",
      confidence: "high",
      locations: ["artifact.bin"],
      path_family: "compat-layer",
      prerequisite: "artifact-inventory",
      spot_check: { kind: "file-contains", path: "artifact.bin", pattern: "synthetic artifact" },
    }],
    completeness: { scope: "artifact.bin", included: ["artifact.bin"], excluded: [], complete: true },
    limitations: ["Synthetic fixture only"],
    unknowns: ["Runtime behavior was not observed"],
    ...overrides,
  };
  return { artifact, bytes, bundle };
}
function installFakeTool(binDir, name, body) {
  fs.mkdirSync(binDir, { recursive: true });
  const script = path.join(binDir, `${name}-fake.mjs`);
  fs.writeFileSync(script, body, "utf8");
  if (process.platform === "win32") {
    const shim = path.join(binDir, `${name}.cmd`);
    fs.writeFileSync(shim, `@echo off\r\n"${process.execPath}" "%~dp0${name}-fake.mjs" %*\r\n`, "utf8");
    return shim;
  }
  const exe = path.join(binDir, name);
  fs.writeFileSync(exe, `#!${process.execPath}\nimport ${JSON.stringify(script)};\n`, "utf8");
  fs.chmodSync(exe, 0o755);
  return exe;
}

test("v3.9.0 phase 1: canonical JSON vectors and evidence schemas exist", async () => {
  const { canonicalJson, canonicalDigest } = await import("../lib/canonical-json.mjs");
  assert.equal(canonicalJson({ b: [2, { d: true, a: null }], a: "x" }), '{"a":"x","b":[2,{"a":null,"d":true}]}');
  assert.equal(canonicalJson({ n: -0 }), '{"n":0}');
  assert.throws(() => canonicalJson({ n: Number.POSITIVE_INFINITY }), /finite/);
  assert.match(canonicalDigest({ a: 1 }), /^[0-9a-f]{64}$/);
  const repoRoot = path.resolve(__dirname, "..");
  for (const rel of [
    "schemas/tool-registry.schema.json",
    "schemas/class-profiles.schema.json",
    "schemas/evidence-bundle.schema.json",
    "schemas/tool-run.schema.json",
    "patterns/tool-registry.json",
    "patterns/class-profiles.json",
  ]) assert.ok(fs.existsSync(path.join(repoRoot, rel)), `${rel} exists`);
});

test("v3.9.0 phase 1: evidence trust is computed; six sabotage cases fail closed", async () => {
  const ev = await import("../lib/evidence.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-evidence-"));
  try {
    const project = path.join(root, "project");
    fs.mkdirSync(project, { recursive: true });
    const { artifact, bundle } = evidenceFixture(root);
    const assessed = ev.assessEvidenceBundle(bundle, { artifactPath: artifact, projectDir: project });
    assert.equal(assessed.trust_level, "T1", assessed.reasons.join("; "));
    assert.equal(assessed.bundle_id, ev.computeBundleId(bundle));

    const wrongHash = structuredClone(bundle);
    wrongHash.subject.sha256 = "0".repeat(64);
    assert.equal(ev.assessEvidenceBundle(wrongHash, { artifactPath: artifact, projectDir: project }).trust_level, "T0");

    const forged = { ...structuredClone(bundle), trust_level: "T2", signature: "forged", gate_status: "pass", passed: true };
    const forgedAssessment = ev.assessEvidenceBundle(forged, { artifactPath: artifact, projectDir: project });
    assert.equal(forgedAssessment.trust_level, "T0");
    assert.match(forgedAssessment.reasons.join("; "), /trust|signature|gate|unexpected/i);

    const negative = structuredClone(bundle);
    negative.findings[0] = { ...negative.findings[0], claim: "No native addon exists", claim_type: "negative" };
    negative.completeness = { scope: "partial", included: [], excluded: [], complete: false };
    assert.equal(ev.assessEvidenceBundle(negative, { artifactPath: artifact, projectDir: project }).trust_level, "T0");

    const contradiction = structuredClone(bundle);
    contradiction.findings[0].spot_check.pattern = "marker that is absent";
    assert.equal(ev.assessEvidenceBundle(contradiction, { artifactPath: artifact, projectDir: project }).trust_level, "T0");

    const imported = ev.importEvidenceBundle(project, bundle, { artifactPath: artifact });
    assert.equal(imported.assessment.trust_level, "T1");
    assert.equal(ev.verifyEvidenceStore(project, { artifactPath: artifact }).ok, true);
    const storedBundle = path.join(project, "evidence", "bundles", `${imported.assessment.bundle_id}.json`);
    const edited = JSON.parse(fs.readFileSync(storedBundle, "utf8"));
    edited.findings[0].claim = "Edited after import";
    fs.writeFileSync(storedBundle, JSON.stringify(edited, null, 2) + "\n", "utf8");
    assert.equal(ev.verifyEvidenceStore(project, { artifactPath: artifact }).ok, false, "edited bundle is detected");

    fs.writeFileSync(storedBundle, JSON.stringify(bundle, null, 2) + "\n", "utf8");
    fs.appendFileSync(artifact, "replaced");
    assert.equal(ev.verifyEvidenceStore(project, { artifactPath: artifact }).ok, false, "replaced artifact is stale");

    const future = { ...structuredClone(bundle), schema_version: "2.0" };
    assert.equal(ev.assessEvidenceBundle(future, { artifactPath: artifact, projectDir: project }).trust_level, "T0");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.9.0 phase 1: evidence CLI imports, lists, shows, and verifies", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-evidence-cli-"));
  try {
    const project = path.join(root, "project");
    fs.mkdirSync(project, { recursive: true });
    const { artifact, bundle } = evidenceFixture(root);
    const bundleFile = path.join(root, "bundle.json");
    fs.writeFileSync(bundleFile, JSON.stringify(bundle, null, 2) + "\n", "utf8");
    let res = runCli(["evidence", "import", "--project", project, "--bundle", bundleFile, "--artifact", artifact, "--json"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /"trust_level": "T1"/);
    res = runCli(["evidence", "list", "--project", project, "--json"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /ev_fixture_marker|bundle_id/);
    const index = JSON.parse(fs.readFileSync(path.join(project, "evidence", "index.json"), "utf8"));
    const bundleId = index.bundles[0].bundle_id;
    res = runCli(["evidence", "show", "--project", project, "--bundle-id", bundleId, "--json"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /Synthetic marker/);
    res = runCli(["evidence", "verify", "--project", project, "--artifact", artifact, "--json"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const receipt = JSON.parse(fs.readFileSync(path.join(project, "receipts", "evidence-verify.json"), "utf8"));
    assert.equal(receipt.command, "evidence");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.9.0 phase 1: registry resolver refuses loose pins, missing licenses, shell strings, and forbidden effects", async () => {
  const reg = await import("../lib/tool-registry.mjs");
  const registry = reg.loadToolRegistry(path.resolve(__dirname, ".."));
  assert.deepEqual(reg.validateToolRegistry(registry), []);
  const rea = registry.tools.find((t) => t.id === "rea");
  assert.equal(rea.pin.version, "7.2.0");
  assert.match(rea.pin.integrity, /^sha512-/);
  assert.equal(reg.resolveToolCapability(registry, "artifact-inventory").tool.id, "rea");
  assert.throws(() => reg.resolveToolCapability(registry, "setup"), /unknown|forbidden|not.*capabilit/i);
  assert.throws(() => reg.resolveToolCapability(registry, "runtime-capture"), /unknown|forbidden|effect/i);

  const mutate = (fn) => { const r = structuredClone(registry); fn(r.tools.find((t) => t.id === "rea")); return reg.validateToolRegistry(r); };
  assert.ok(mutate((t) => { t.pin.version = "latest"; }).length > 0);
  assert.ok(mutate((t) => { t.license = { spdx: "", status: "unknown" }; }).length > 0);
  assert.ok(mutate((t) => { t.commands["artifact-inventory"].argv = "rea inspect-artifact {input} --json"; }).length > 0);
  assert.ok(mutate((t) => { t.commands["artifact-inventory"].argv = ["inspect-artifact", "{input}", ";", "rm"]; }).length > 0);
  assert.ok(mutate((t) => { t.commands["artifact-inventory"].effects = ["network"]; }).length > 0);
  assert.ok(mutate((t) => { t.discovery.executables = ["npx"]; }).length > 0);
});

test("v3.9.0 phase 1: auditable runner caps output, scrubs env, redacts secrets, and hashes provenance", async () => {
  const runner = await import("../lib/tool-runner.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-runner-"));
  try {
    const project = path.join(root, "project");
    fs.mkdirSync(project, { recursive: true });
    const input = path.join(root, "input.txt");
    fs.writeFileSync(input, "input bytes\n", "utf8");
    const exe = installFakeTool(path.join(root, "bin"), "fake-tool", `
      const args = process.argv.slice(2);
      if (args.includes("--version")) { console.log("fake-tool 1.2.3"); process.exit(0); }
      console.log(JSON.stringify({ ok: true, secret: process.env.SECRET_TOKEN || null, allowed: process.env.ALLOWED_VALUE || null, args }));
    `);
    const descriptor = {
      id: "fake-tool", name: "Fake Tool", capabilities: ["inspect"], tier: "core", maturity: "experimental",
      license: { spdx: "MIT", status: "verified" }, pin: { kind: "version", version: "1.2.3" },
      platforms: ["linux", "darwin", "win32"], discovery: { executables: ["fake-tool"] },
      version_probe: { argv: ["--version"], expected_substring: "1.2.3" },
      commands: { inspect: { argv: ["inspect", "{input}", "--json"], effects: ["read_only"], timeout_ms: 5000, max_output_bytes: 4096 } },
      effects: ["read_only"], env_allowlist: ["ALLOWED_VALUE"],
    };
    const run = runner.runAuditableTool({
      descriptor, capability: "inspect", executable: exe, inputPath: input, projectDir: project,
      env: { ...process.env, SECRET_TOKEN: "do-not-leak", ALLOWED_VALUE: "visible" },
    });
    assert.equal(run.ok, true, JSON.stringify(run));
    assert.equal(run.trust_level, "T2");
    assert.match(run.run_id, /^[0-9a-f]{64}$/);
    assert.equal(run.input.sha256, sha256Hex(fs.readFileSync(input)));
    assert.ok(fs.existsSync(path.join(project, "evidence", "tool-runs", `${run.run_id}.json`)));
    assert.doesNotMatch(JSON.stringify(run), /do-not-leak/);
    assert.match(JSON.stringify(run), /visible|ALLOWED_VALUE/);

    const noisy = installFakeTool(path.join(root, "bin2"), "noisy-tool", `console.log("x".repeat(10000));`);
    const capped = runner.runAuditableTool({
      descriptor: { ...descriptor, id: "noisy-tool", commands: { inspect: { argv: ["inspect", "{input}"], effects: ["read_only"], timeout_ms: 5000, max_output_bytes: 128 } } },
      capability: "inspect", executable: noisy, inputPath: input, projectDir: project, env: process.env,
    });
    assert.equal(capped.ok, false);
    assert.match(capped.failure.kind, /output|too_large|limit/i);

    const spec = runner.buildSpawnSpec("C:\\tools\\rea.cmd", ["inspect-artifact", "C:\\path with space\\app.asar", "--json"], { platform: "win32" });
    assert.equal(spec.shell, false);
    assert.match(spec.command.toLowerCase(), /cmd\.exe$/);
    assert.ok(spec.args.join(" ").includes("path with space"));
    assert.throws(() => runner.buildSpawnSpec("C:\\tools\\rea.cmd", ["x\" & calc"], { platform: "win32" }), /quote|unsafe|shim/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.9.0 phase 1: tools CLI lists, resolves, preflights, and refuses forbidden capabilities", async () => {
  let res = runCli(["tools", "list", "--json"]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /"id": "rea"/);
  assert.match(res.stdout, /"maturity": "planned"/);
  res = runCli(["tools", "resolve", "--capability", "artifact-inventory", "--json"]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /inspect-artifact/);
  res = runCli(["tools", "resolve", "--capability", "setup", "--json"]);
  assert.notEqual(res.status, 0);
  assert.match(res.stdout + res.stderr, /forbidden|unknown|not.*capabilit/i);
  res = runCli(["tools", "preflight", "--tool", "rea", "--executable", path.join(os.tmpdir(), "missing-rea"), "--json"]);
  assert.notEqual(res.status, 0);
  assert.match(res.stdout + res.stderr, /not found|missing|unsupported/i);
});

test("v3.9.0 phase 1: REA M2 fake produces T2, M1 caps at T1, catalog drift downgrades", async () => {
  const rea = await import("../lib/adapters/rea.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-rea-"));
  try {
    const project = path.join(root, "project");
    fs.mkdirSync(project, { recursive: true });
    const artifact = path.join(root, "artifact.zip");
    fs.writeFileSync(artifact, makeZip([{ name: "hello.txt", data: Buffer.from("hello\n"), method: 0 }]));
    const catalog = rea.REA_CATALOG_IDENTITY;
    const fakeBody = `
      const args = process.argv.slice(2);
      const catalog = ${JSON.stringify(catalog)};
      if (args[0] === "--version" || args[0] === "version") { console.log("rea-agents 7.2.0"); process.exit(0); }
      if (args[0] === "providers" || args[0] === "capabilities") {
        console.log(JSON.stringify({ capabilities: [], server_identity: { package: { name: "rea-agents", version: "7.2.0" }, catalog } }));
        process.exit(0);
      }
      if (args[0] === "inspect-artifact") {
        console.log(JSON.stringify({ evidence_id: "ev_rea_fixture", evidence_format: 2, operation: "inspect_artifact",
          subject: { identity: { kind: "file", sha256: process.env.FIXTURE_SHA256, format: "zip" }, name: "artifact.zip" },
          provider: { id: "rea-artifact-graph", version: "1" }, limitations: ["Synthetic fixture"], normalized_result: { entries: ["hello.txt"] } }));
        process.exit(0);
      }
      console.error("unexpected", args); process.exit(2);
    `;
    const exe = installFakeTool(path.join(root, "bin"), "rea", fakeBody);
    const registry = await import("../lib/tool-registry.mjs");
    const descriptor = registry.loadToolRegistry().tools.find((tool) => tool.id === "rea");
    const unsupported = registry.preflightTool(descriptor, { executable: exe, nodeVersion: "v20.20.2" });
    assert.equal(unsupported.ok, false);
    assert.match(unsupported.reasons.join("; "), /unsupported_environment/);
    // The fake executable runs under the host Node, but the adapter contract
    // is exercised as the supported REA runtime; production defaults to
    // process.version and therefore refuses REA on Portify's Node 20 core.
    const result = rea.runReaCapability({
      projectDir: project, capability: "artifact-inventory", inputPath: artifact, executable: exe,
      env: { ...process.env, FIXTURE_SHA256: sha256Hex(fs.readFileSync(artifact)) },
      nodeVersion: "v24.22.1",
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.assessment.trust_level, "T2");
    assert.equal(result.bundle.producer.mode, "M2");

    const m1 = rea.mapReaEvidenceToBundle(JSON.parse(JSON.stringify({
      evidence_id: "ev_rea_m1", evidence_format: 2, operation: "inspect_artifact",
      subject: { identity: { kind: "file", sha256: sha256Hex(fs.readFileSync(artifact)), format: "zip" }, name: "artifact.zip" },
      limitations: [], normalized_result: { entries: ["hello.txt"] },
    })), { artifactPath: artifact });
    const ev = await import("../lib/evidence.mjs");
    assert.equal(ev.assessEvidenceBundle(m1, { artifactPath: artifact, projectDir: project }).trust_level, "T1");

    const driftExe = installFakeTool(path.join(root, "bin-drift"), "rea", fakeBody.replace(catalog.digests.combined_sha256, "0".repeat(64)));
    const drift = rea.runReaCapability({
      projectDir: project, capability: "artifact-inventory", inputPath: artifact, executable: driftExe,
      env: { ...process.env, FIXTURE_SHA256: sha256Hex(fs.readFileSync(artifact)) },
      nodeVersion: "v24.22.1",
    });
    assert.notEqual(drift.assessment.trust_level, "T2", "catalog drift must downgrade");
    assert.match(JSON.stringify(drift), /catalog.*drift|drift.*catalog/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.9.0 phase 1: Electron, .NET, and N64 class profiles report unknowns honestly", async () => {
  const profiles = await import("../lib/class-profiles.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-classes-"));
  try {
    const electron = path.join(root, "electron");
    fs.mkdirSync(path.join(electron, "native"), { recursive: true });
    fs.writeFileSync(path.join(electron, "package.json"), JSON.stringify({ name: "fixture", main: "main.js" }), "utf8");
    fs.writeFileSync(path.join(electron, "main.js"), "const { ipcMain } = require('electron'); ipcMain.handle('x', () => 1);\n", "utf8");
    fs.writeFileSync(path.join(electron, "preload.js"), "const { contextBridge, ipcRenderer } = require('electron');\n", "utf8");
    fs.writeFileSync(path.join(electron, "native", "addon.node"), Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
    const e = profiles.inspectElectronTarget(electron);
    assert.equal(e.detected, true);
    assert.equal(e.entry_point, "main.js");
    assert.ok(e.native_addons.some((x) => x.endsWith("addon.node")));
    assert.ok(e.unknowns.length > 0);
    assert.notEqual(e.maturity, "stable");

    const pe = Buffer.alloc(1024);
    pe.writeUInt16LE(0x5a4d, 0);
    pe.writeUInt32LE(128, 60);
    pe.write("PE\0\0", 128, "ascii");
    pe.writeUInt16LE(0x8664, 132);
    pe.writeUInt16LE(1, 134);
    pe.writeUInt16LE(240, 148);
    pe.writeUInt16LE(0x020b, 152);
    pe.writeUInt32LE(4096, 152 + 224);
    pe.writeUInt32LE(72, 152 + 228);
    pe.write("FixtureAssembly\0System.Runtime\0DllImport\0kernel32.dll\0", 512, "ascii");
    const dll = path.join(root, "Fixture.dll");
    fs.writeFileSync(dll, pe);
    const d = profiles.inspectDotnetTarget(dll);
    assert.equal(d.detected, true);
    assert.equal(d.has_clr_header, true);
    assert.ok(d.native_boundaries.length > 0);
    assert.ok(d.unknowns.some((x) => /native|IL2CPP|runtime/i.test(x)));

    const rom = path.join(root, "fixture.z64");
    const romBytes = Buffer.alloc(4096);
    romBytes.set([0x80, 0x37, 0x12, 0x40], 0);
    fs.writeFileSync(rom, romBytes);
    const noElf = profiles.inspectN64Target({ romPath: rom });
    assert.equal(noElf.detected, true);
    assert.equal(noElf.ready_for_static_recomp, false);
    assert.ok(noElf.unknowns.some((x) => /ELF/i.test(x)));
    const elf = path.join(root, "fixture.elf");
    const elfBytes = Buffer.alloc(256);
    elfBytes.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1], 0);
    elfBytes.writeUInt16LE(8, 18); // EM_MIPS
    fs.writeFileSync(elf, elfBytes);
    const toml = path.join(root, "fixture.toml");
    fs.writeFileSync(toml, 'input = "fixture.z64"\nelf = "fixture.elf"\noutput = "out"\n', "utf8");
    const ready = profiles.inspectN64Target({ romPath: rom, elfPath: elf, tomlPath: toml, runtime: "declared-runtime" });
    assert.equal(ready.ready_for_static_recomp, true);
    assert.notEqual(ready.maturity, "beta");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.9.0 phase 1: doctor/verify/report/claims consume evidence without weakening gates", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-evidence-gates-"));
  try {
    const project = path.join(root, "project");
    let res = runCli(["init", "--dir", project, "--id", "evidence-gates", "--from", "windows-x64", "--to", "android-arm64", "--path", "compat-layer"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const { artifact, bundle } = evidenceFixture(root);
    const bundleFile = path.join(root, "bundle.json");
    fs.writeFileSync(bundleFile, JSON.stringify(bundle, null, 2) + "\n", "utf8");
    res = runCli(["evidence", "import", "--project", project, "--bundle", bundleFile, "--artifact", artifact]);
    assert.equal(res.status, 0, res.stdout + res.stderr);

    res = runCli(["doctor", "--project", project, "--require-evidence", "ev_fixture_marker"]);
    assert.match(res.stdout, /evidence\.trust/);
    assert.match(res.stdout, /Feasibility : CONDITIONAL/, "T1/no-source cannot become feasible");
    let receipt = JSON.parse(fs.readFileSync(path.join(project, "receipts", "gate-doctor.json"), "utf8"));
    assert.ok(receipt.evidence_summary?.bundles?.some((b) => b.trust_level === "T1"));
    assert.ok(receipt.ranked_paths.some((r) => r.evidence_refs?.some((e) => e.evidence_id === "ev_fixture_marker")));

    res = runCli(["verify", "--project", project, "--require-evidence", "ev_fixture_marker"]);
    assert.equal(res.status, 3, `T1 required evidence is INCOMPLETE, not PASSED\n${res.stdout}`);
    receipt = JSON.parse(fs.readFileSync(path.join(project, "receipts", "gate-verify-headless.json"), "utf8"));
    assert.ok(receipt.checks.some((c) => c.id === "evidence.trust" && c.status === "warn"));

    fs.writeFileSync(path.join(project, "NOTES.md"), "path_decision: compat-layer is selected.\n", "utf8");
    res = runCli(["claims", "lint", "--project", project, "--json"]);
    assert.notEqual(res.status, 0);
    assert.match(res.stdout, /structured-evidence|Evidence ID/i);
    fs.writeFileSync(path.join(project, "NOTES.md"), "path_decision: compat-layer is selected. Evidence: ev_fixture_marker\n", "utf8");
    res = runCli(["claims", "lint", "--project", project, "--json"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);

    const report = path.join(root, "report.html");
    res = runCli(["report", "--project", project, "--out", report]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const html = fs.readFileSync(report, "utf8");
    assert.match(html, /evidence_summary|T1/);
    assert.match(html, /Synthetic fixture only|limitations/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.9.0 phase 1: MCP evidence/tools surface is read-only", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-mcp-evidence-"));
  try {
    const project = path.join(root, "project");
    fs.mkdirSync(project, { recursive: true });
    const { artifact, bundle } = evidenceFixture(root);
    const bundleFile = path.join(root, "bundle.json");
    fs.writeFileSync(bundleFile, JSON.stringify(bundle, null, 2) + "\n", "utf8");
    let res = runCli(["evidence", "import", "--project", project, "--bundle", bundleFile, "--artifact", artifact]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const before = fs.readdirSync(path.join(project, "evidence", "bundles")).sort();
    const mcp = path.resolve(__dirname, "..", "mcp", "portify-mcp.mjs");
    const input = [
      { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "portify.tools_list", arguments: {} } },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "portify.evidence_verify", arguments: { project, artifact } } },
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "portify.evidence_import", arguments: { project, bundle: bundleFile, artifact } } },
      { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "portify.tools_run", arguments: { project, tool: "rea" } } },
    ].map((x) => JSON.stringify(x)).join("\n") + "\n";
    const out = spawnSync(process.execPath, [mcp], { input, encoding: "utf8", cwd: root });
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /portify\.tools_list/);
    assert.match(out.stdout, /portify\.evidence_verify/);
    assert.match(out.stdout, /read-only|CLI/i);
    assert.deepEqual(fs.readdirSync(path.join(project, "evidence", "bundles")).sort(), before);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.9.0 phase 1: migration recognizes evidence and refuses newer schemas untouched", async () => {
  const { inspectArtifacts, migrateArtifacts } = await import("../lib/migrate.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-evidence-migrate-"));
  try {
    fs.mkdirSync(path.join(root, "evidence", "bundles"), { recursive: true });
    fs.writeFileSync(path.join(root, "evidence", "index.json"), JSON.stringify({ schema_version: "1.0", bundles: [] }) + "\n", "utf8");
    const future = path.join(root, "evidence", "bundles", "future.json");
    fs.writeFileSync(future, JSON.stringify({ schema_version: "2.0", findings: [] }) + "\n", "utf8");
    const inspected = inspectArtifacts(root);
    assert.ok(inspected.some((a) => a.file.includes("evidence") && a.status === "newer-than-cli"));
    const before = fs.readFileSync(future, "utf8");
    const migrated = migrateArtifacts(root);
    assert.equal(migrated.ok, false);
    assert.equal(fs.readFileSync(future, "utf8"), before);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// v3.10.0 phase 0 sabotage contracts. Each test below was RED on the 3.9.0
// tree (see references/field-enforcement.md) and turns green in the phase
// that closes its gap. They are never weakened to reach green.
// ---------------------------------------------------------------------------

test("v3.10.0 sabotage: translated declaration without localization.json fails validate/verify; no declaration is INCOMPLETE", () => {
  const { root, proj } = makeTempProject("locgate", ["--localization", "translated", "--from-lang", "en", "--to-lang", "id"]);
  try {
    const rVal = runCli(["validate", "--project", proj]);
    assert.notEqual(rVal.status, 0, `translated project without localization.json must not pass validate\n${rVal.stdout}`);
    const valRec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-validate.json"), "utf8"));
    assert.notEqual(valRec.result, "PASSED");
    assert.ok(valRec.required_checks.some((id) => id.startsWith("loc.")), "validate requires loc checks");
    const rVer = runCli(["verify", "--project", proj, "--lane", "headless"]);
    assert.notEqual(rVer.status, 0, `translated project without localization.json must not pass verify\n${rVer.stdout}`);
    const verRec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-verify-headless.json"), "utf8"));
    assert.notEqual(verRec.result, "PASSED");
    assert.ok(verRec.required_checks.some((id) => id.startsWith("loc.")), "verify requires loc checks in every lane");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }

  const root2 = fs.mkdtempSync(path.join(os.tmpdir(), "portify-test-"));
  const proj2 = path.join(root2, "ports", "nodecl");
  try {
    const rInit = runCli(["init", "--dir", proj2, "--id", "nodecl", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-runtime-swap", "--mode", "decoupled-shell"]);
    assert.equal(rInit.status, 0, rInit.stderr);
    const rVal = runCli(["validate", "--project", proj2]);
    assert.equal(rVal.status, 3, `project without localization declaration must be INCOMPLETE (exit 3), got ${rVal.status}\n${rVal.stdout}`);
    const rec = JSON.parse(fs.readFileSync(path.join(proj2, "receipts", "gate-validate.json"), "utf8"));
    assert.equal(rec.result, "INCOMPLETE");
    const decl = rec.checks.find((c) => c.id === "loc.declaration");
    assert.ok(decl, "loc.declaration check present");
    assert.notEqual(decl.status, "pass");
    assert.match(decl.repair_hint || decl.message, /localization/i);
  } finally {
    fs.rmSync(root2, { recursive: true, force: true });
  }
});

test("v3.10.0 sabotage: loc verify never PASSED without human signoff or with passes pending", () => {
  const { root, proj } = makeTempProject("locsignoff", ["--localization", "translated", "--from-lang", "ja", "--to-lang", "id"]);
  try {
    assert.equal(runCli(["loc", "init", "--project", proj, "--from", "ja", "--to", "id"]).status, 0);
    const rVer = runCli(["loc", "verify", "--project", proj]);
    assert.notEqual(rVer.status, 0, `scaffold without signoff/passes must not pass loc verify\n${rVer.stdout}`);
    const rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-loc.json"), "utf8"));
    assert.notEqual(rec.result, "PASSED");
    for (const id of ["loc.deterministic-rules", "loc.passes-complete", "loc.human-signoff", "loc.context-separation"]) {
      assert.ok(rec.required_checks.includes(id), `${id} is required in loc verify`);
      assert.ok(rec.checks.some((c) => c.id === id), `${id} check present`);
    }
    assert.notEqual(rec.checks.find((c) => c.id === "loc.human-signoff").status, "pass");
    assert.notEqual(rec.checks.find((c) => c.id === "loc.passes-complete").status, "pass");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.10.0 sabotage: RPG Maker control code \\c[14] is not an unclosed BBCode tag", () => {
  assert.equal(checkPairedTagOrder("\\c[14]Hello\\c[0]").ok, true);
  assert.equal(checkPairedTagOrder("\\C[14][b]Hello[/b]\\C[0]").ok, true);
  assert.equal(checkPairedTagOrder("[b]Hello").ok, false, "real unclosed BBCode still caught");
  assert.equal(checkPairedTagOrder("[color=red]Hello[/b]").ok, false, "mismatched BBCode still caught");
  const loc = createLocalizationScaffold("tagcheck", "en", "id");
  loc.glossary = [];
  loc.entries = [{
    id: "e1", speaker: "rin", source: "\\c[14]Hello\\c[0]", target: "\\c[14]Halo\\c[0]",
    tokens: ["\\c[14]", "\\c[0]"], box: { width_px: 440, max_lines: 3, font: "main" }, max_bytes: null,
    source_sha256: sha256Text("\\c[14]Hello\\c[0]"), target_sha256: sha256Text("\\c[14]Halo\\c[0]"),
    status: { pass1: "done", pass2: "done", pass3: "done" },
  }];
  const res = verifyLocalization(loc);
  assert.ok(!res.errors.some((e) => e.rule === "paired-tag-order"), JSON.stringify(res.errors));
});

test("v3.10.0 sabotage: doctor flags NW.js require() in RPG Maker MV plugins", () => {
  const { root, proj } = makeTempProject("nwjscheck", ["--from", "windows-x64", "--path", "engine-runtime-swap", "--template", "rpgmv"]);
  try {
    const src = path.join(root, "nwjscheck-src");
    fs.mkdirSync(path.join(src, "js", "plugins"), { recursive: true });
    fs.writeFileSync(path.join(src, "js", "rpg_core.js"), "// synthetic MV core\n", "utf8");
    fs.writeFileSync(
      path.join(src, "js", "plugins", "Autosave.js"),
      "const fs = require('fs');\nconst path = require(\"path\");\n// synthetic NW.js storage pattern\n",
      "utf8"
    );
    const rDoc = runCli(["doctor", "--project", proj, "--source", src]);
    assert.match(rDoc.stdout, /doctor\.rpgmv-nwjs-require/, `doctor must flag NW.js require pattern\n${rDoc.stdout}`);
    const rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-doctor.json"), "utf8"));
    const check = rec.checks.find((c) => c.id === "doctor.rpgmv-nwjs-require");
    assert.equal(check.status, "warn");
    assert.match(check.message, /Autosave\.js/);
    assert.match(check.repair_hint || "", /storage bridge|shim/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.10.0 sabotage: adb lane refuses intrusive actions while another app is foreground", () => {
  const { root, proj } = makeTempProject("adbguard");
  try {
    const mockBin = path.join(root, "mock-bin");
    fs.mkdirSync(mockBin, { recursive: true });
    const logFile = path.join(root, "adb-argv.log");
    const mockAdb = path.join(mockBin, "adb");
    fs.writeFileSync(
      mockAdb,
      `#!${process.execPath}\nconst fs = require("node:fs");\nconst args = process.argv.slice(2).join(" ");\nfs.appendFileSync(${JSON.stringify(logFile)}, args + "\\n");\nif (args === "devices") {\n  process.stdout.write("List of devices attached\\nMOCKDEV03\\tdevice\\n");\n} else if (args.includes("getconf PAGE_SIZE")) {\n  process.stdout.write("16384\\n");\n} else if (args.includes("pm path")) {\n  process.stdout.write("package:/data/app/id.portify.adbguard/base.apk\\n");\n} else if (args.includes("dumpsys window") || args.includes("dumpsys activity")) {\n  process.stdout.write("  mCurrentFocus=Window{a1b2c3 u0 com.example.other/com.example.other.MainActivity}\\n  mFocusedApp=AppWindowToken{b2c3d4 token=Token{c3d4e5 ActivityRecord{d4e5f6 u0 com.example.other/.MainActivity t42}}}\\n");\n} else if (args.includes("shell ps -A")) {\n  process.stdout.write("USER PID PPID VSZ RSS WCHAN ADDR S NAME\\nu0_a100 5001 100 0 0 0 0 S id.portify.adbguard\\n");\n}\n`,
      { mode: 0o755 }
    );
    installMockAdbShim(mockBin);
    const rVerify = runCli(["verify", "--project", proj, "--lane", "adb", "--launch", "--wait", "0"], {
      PATH: `${mockBin}${path.delimiter}${process.env.PATH}`,
    });
    assert.equal(rVerify.status, 3, `foreground guard must stop INCOMPLETE (exit 3), got ${rVerify.status}\n${rVerify.stdout}\n${rVerify.stderr}`);
    const rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-verify-adb.json"), "utf8"));
    assert.equal(rec.result, "INCOMPLETE");
    const guard = rec.checks.find((c) => c.id === "verify.adb-foreground");
    assert.ok(guard, "verify.adb-foreground check present");
    assert.match(guard.message, /com\.example\.other/);
    const argvLog = fs.readFileSync(logFile, "utf8");
    assert.doesNotMatch(argvLog, /monkey|force-stop|logcat -c|input keyevent/, `no intrusive adb action may run\n${argvLog}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.10.0 phase 1: RPG Maker token variants never read as BBCode; scaffold starts pending", () => {
  for (const code of ["\\V[1]", "\\N[2]", "\\P[1]", "\\C[14]", "\\c[0]", "\\I[10]", "\\v[3]", "\\n[1]", "\\p[2]", "\\i[4]", "\\.", "\\|", "\\!", "\\^", "\\G"]) {
    assert.equal(checkPairedTagOrder(`${code}text`).ok, true, `${code} is a control code, not a tag`);
    assert.ok(extractTokens(`${code}text`).length >= 1, `${code} extracted as token`);
  }
  assert.equal(checkPairedTagOrder("\\c[14][color=#fff]Hi[/color]\\c[0]").ok, true);
  assert.equal(checkPairedTagOrder("<color=red>Hi</color>").ok, true);
  assert.equal(checkPairedTagOrder("<color=red>Hi</bold>").ok, false);
  assert.deepEqual(extractTokens("[14] plain brackets"), [], "digit brackets are not BBCode tokens");
  const scaffold = createLocalizationScaffold("pendingcheck", "ja", "id");
  assert.deepEqual(scaffold.entries[0].status, { pass1: "pending", pass2: "pending", pass3: "pending" });
});

test("v3.10.0 phase 2: signoff-only missing is INCOMPLETE; evidence violations fail; stale receipt cannot pass changed file", () => {
  const { root, proj } = makeTempProject("locgate2", ["--localization", "translated", "--from-lang", "en", "--to-lang", "id"]);
  try {
    assert.equal(runCli(["loc", "init", "--project", proj, "--from", "en", "--to", "id"]).status, 0);
    const locFile = path.join(proj, "localization.json");
    const complete = (mutate) => {
      const loc = JSON.parse(fs.readFileSync(locFile, "utf8"));
      for (const e of loc.entries) {
        e.status = { pass1: "done", pass2: "done", pass3: "done" };
        e.pass_evidence = {
          pass1: { context_id: "ctx-a", actor: "t", at: "2026-12-22T01:00:00Z", target_sha256: e.target_sha256 },
          pass2: { context_id: "ctx-b", actor: "e", at: "2026-12-22T02:00:00Z", target_sha256: e.target_sha256 },
          pass3: { context_id: "ctx-c", actor: "l", at: "2026-12-22T03:00:00Z", target_sha256: e.target_sha256 },
        };
      }
      loc.human_signoff = { approved: true, reviewer: "Reviewer", date: "2026-12-22" };
      mutate(loc);
      fs.writeFileSync(locFile, JSON.stringify(loc, null, 2) + "\n", "utf8");
    };
    // Everything done except signoff -> INCOMPLETE (exit 3), not FAILED.
    complete((loc) => { loc.human_signoff = { approved: false, reviewer: "", date: "" }; });
    let r = runCli(["loc", "verify", "--project", proj]);
    assert.equal(r.status, 3, r.stdout);
    let rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-loc.json"), "utf8"));
    assert.equal(rec.result, "INCOMPLETE");
    assert.equal(rec.checks.find((c) => c.id === "loc.deterministic-rules").status, "pass");
    // Missing evidence -> INCOMPLETE.
    complete((loc) => { delete loc.entries[0].pass_evidence; });
    r = runCli(["loc", "verify", "--project", proj]);
    assert.equal(r.status, 3, r.stdout);
    // Same context for pass1/pass2 -> FAILED.
    complete((loc) => { loc.entries[0].pass_evidence.pass2.context_id = "ctx-a"; });
    r = runCli(["loc", "verify", "--project", proj]);
    assert.equal(r.status, 1, r.stdout);
    rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-loc.json"), "utf8"));
    assert.equal(rec.checks.find((c) => c.id === "loc.context-separation").status, "fail");
    // Pass, then change the target: validate recomputes, stale receipt cannot pass it.
    complete(() => {});
    assert.equal(runCli(["loc", "verify", "--project", proj]).status, 0);
    const loc = JSON.parse(fs.readFileSync(locFile, "utf8"));
    loc.entries[0].target = "Changed after signoff";
    fs.writeFileSync(locFile, JSON.stringify(loc, null, 2) + "\n", "utf8");
    r = runCli(["validate", "--project", proj]);
    assert.notEqual(r.status, 0, r.stdout);
    rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-validate.json"), "utf8"));
    assert.notEqual(rec.result, "PASSED");
    // not_applicable without reason is a declaration failure; reasoned passes.
    const planFile = path.join(proj, "port-plan.json");
    const plan = JSON.parse(fs.readFileSync(planFile, "utf8"));
    plan.localization = { mode: "not_applicable", reason: "   " };
    fs.rmSync(locFile);
    fs.writeFileSync(planFile, JSON.stringify(plan, null, 2) + "\n", "utf8");
    r = runCli(["validate", "--project", proj]);
    assert.notEqual(r.status, 0, r.stdout);
    plan.localization = { mode: "not_applicable", reason: "Game ships in the target language already" };
    fs.writeFileSync(planFile, JSON.stringify(plan, null, 2) + "\n", "utf8");
    r = runCli(["validate", "--project", proj]);
    assert.equal(r.status, 0, r.stdout);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.10.0 phase 2: migrate upgrades localization 1.0 to 1.1 without inventing evidence; claims lint needs gate-loc", () => {
  const { root, proj } = makeTempProject("locmigrate", ["--localization", "translated", "--from-lang", "en", "--to-lang", "id"]);
  try {
    const loc = createLocalizationScaffold("locmigrate", "en", "id");
    loc.schema_version = "1.0";
    fs.writeFileSync(path.join(proj, "localization.json"), JSON.stringify(loc, null, 2) + "\n", "utf8");
    const rMig = runCli(["migrate", "--project", proj]);
    assert.equal(rMig.status, 0, rMig.stdout + rMig.stderr);
    const migrated = JSON.parse(fs.readFileSync(path.join(proj, "localization.json"), "utf8"));
    assert.equal(migrated.schema_version, "1.2"); // v3.10.1: migrate target is schema 1.2
    assert.match(migrated.migration_note, /NOT invented/);
    assert.equal(migrated.entries[0].pass_evidence, undefined);
    // Unsupported localization claim is a lint finding.
    fs.writeFileSync(path.join(proj, "NOTES.md"), "Localization is complete and fully localized.\n", "utf8");
    const rLint = runCli(["claims", "lint", "--project", proj]);
    assert.notEqual(rLint.status, 0, rLint.stdout);
    assert.match(rLint.stdout, /localization-complete/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function makeSyntheticTtf() {
  // Minimal sfnt: head/hhea/maxp/hmtx/cmap(format4), unitsPerEm 1000,
  // glyph 1.. = code points 0x20..0x7e, advance 700 for letters, 300 else.
  const glyphFor = (cp) => cp - 0x20 + 1;
  const numGlyphs = 0x7e - 0x20 + 2;
  const head = Buffer.alloc(54); head.writeUInt16BE(1000, 18);
  const hhea = Buffer.alloc(36); hhea.writeUInt16BE(numGlyphs, 34);
  const maxp = Buffer.alloc(32); maxp.writeUInt16BE(numGlyphs, 4);
  const hmtx = Buffer.alloc(numGlyphs * 4);
  for (let g = 0; g < numGlyphs; g++) hmtx.writeUInt16BE(g === 0 ? 500 : 700, g * 4);
  const segCount = 2;
  const cmapSub = Buffer.alloc(16 + segCount * 8 + 2);
  cmapSub.writeUInt16BE(4, 0);
  cmapSub.writeUInt16BE(cmapSub.length, 2);
  cmapSub.writeUInt16BE(segCount * 2, 6);
  const endOff = 14, startOff = endOff + segCount * 2 + 2, deltaOff = startOff + segCount * 2, rangeOff = deltaOff + segCount * 2;
  cmapSub.writeUInt16BE(0x7e, endOff); cmapSub.writeUInt16BE(0xffff, endOff + 2);
  cmapSub.writeUInt16BE(0x20, startOff); cmapSub.writeUInt16BE(0xffff, startOff + 2);
  cmapSub.writeInt16BE(glyphFor(0x20) - 0x20, deltaOff);
  cmapSub.writeInt16BE(1, deltaOff + 2);
  cmapSub.writeUInt16BE(0, rangeOff); cmapSub.writeUInt16BE(0, rangeOff + 2);
  const cmap = Buffer.alloc(12 + cmapSub.length);
  cmap.writeUInt16BE(0, 0); cmap.writeUInt16BE(1, 2);
  cmap.writeUInt16BE(3, 4); cmap.writeUInt16BE(1, 6); cmap.writeUInt32BE(12, 8);
  cmapSub.copy(cmap, 12);
  const tables = [["cmap", cmap], ["head", head], ["hhea", hhea], ["hmtx", hmtx], ["maxp", maxp]];
  const headerLen = 12 + tables.length * 16;
  let offset = headerLen;
  const parts = [];
  const header = Buffer.alloc(headerLen);
  header.writeUInt32BE(0x00010000, 0); header.writeUInt16BE(tables.length, 4);
  tables.forEach(([name, data], i) => {
    header.write(name, 12 + i * 16, "latin1");
    header.writeUInt32BE(offset, 12 + i * 16 + 8);
    header.writeUInt32BE(data.length, 12 + i * 16 + 12);
    parts.push(data); offset += data.length;
  });
  return Buffer.concat([header, ...parts]);
}

test("v3.10.0 phase 3: RPGMV loc extract reads tables/events/database, pending passes, real font metrics", () => {
  const { root, proj } = makeTempProject("locextract", ["--localization", "translated", "--from-lang", "en", "--to-lang", "id"]);
  try {
    const src = path.join(root, "game");
    fs.mkdirSync(path.join(src, "js"), { recursive: true });
    fs.mkdirSync(path.join(src, "data"), { recursive: true });
    fs.mkdirSync(path.join(src, "fonts"), { recursive: true });
    fs.writeFileSync(path.join(src, "js", "rpg_core.js"), "// synthetic\n", "utf8");
    fs.writeFileSync(path.join(src, "js", "main.js"), "SceneManager._screenWidth = 1280;\n", "utf8");
    fs.writeFileSync(path.join(src, "Translations.json"), JSON.stringify({ "Synthetic greeting": "Sapaan sintetis" }), "utf8");
    fs.writeFileSync(path.join(src, "data", "Map001.json"), JSON.stringify({
      displayName: "Synthetic Town",
      events: [null, { pages: [{ list: [
        { code: 101, parameters: ["", 0, 0, 2, "Rin"] },
        { code: 401, parameters: ["\\c[14]Hello, traveler.\\c[0]"] },
        { code: 401, parameters: ["The road is long."] },
        { code: 102, parameters: [["Go north", "Stay"], 1] },
        { code: 0, parameters: [] },
      ] }] }],
    }), "utf8");
    fs.writeFileSync(path.join(src, "data", "Actors.json"), JSON.stringify([null, { name: "Rin", profile: "A synthetic guide.", note: "<syntheticTag>" }]), "utf8");
    fs.writeFileSync(path.join(src, "data", "System.json"), JSON.stringify({ terms: { basic: ["Level", "HP"], messages: { save: "Save synthetic game?" } } }), "utf8");
    fs.writeFileSync(path.join(src, "fonts", "game.ttf"), makeSyntheticTtf());
    const r = runCli(["loc", "extract", "--engine", "rpgmv", "--source", src, "--project", proj]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const loc = JSON.parse(fs.readFileSync(path.join(proj, "localization.json"), "utf8"));
    assert.equal(loc.schema_version, "1.2"); // v3.10.1: chunks/coverage schema
    assert.ok(loc.entries.length >= 7, JSON.stringify(loc.entries.map((e) => e.id)));
    assert.ok(loc.entries.every((e) => e.status.pass1 === "pending" && e.status.pass2 === "pending" && e.status.pass3 === "pending"));
    const greeting = loc.entries.find((e) => e.source === "Synthetic greeting");
    assert.equal(greeting.target, "Sapaan sintetis");
    const dialog = loc.entries.find((e) => e.source.includes("Hello, traveler"));
    assert.equal(dialog.speaker, "Rin");
    assert.equal(dialog.scene, "Synthetic Town");
    assert.ok(dialog.tokens.includes("\\c[14]"), JSON.stringify(dialog.tokens));
    assert.equal(dialog.box.width_px, 1280 - 36);
    assert.equal(loc.fonts.main.metrics_source, "font-file");
    assert.equal(loc.fonts.main.glyph_widths["A"], 19.6);
    assert.match(loc.extraction.pilot_status, /UNMEASURED/);
    // Overwrite refusal protects pass evidence/signoff.
    const r2 = runCli(["loc", "extract", "--engine", "rpgmv", "--source", src, "--project", proj]);
    assert.notEqual(r2.status, 0);
    // Extracted work is not done work.
    const rVer = runCli(["loc", "verify", "--project", proj]);
    assert.notEqual(rVer.status, 0, rVer.stdout);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.10.0 phase 4: storage bridge harness, trap catalog, paths traps", async () => {
  const vm = await import("node:vm");
  const shim = fs.readFileSync(path.resolve(__dirname, "..", "templates", "shells", "rpgmv-webview", "portify-rpgmv-shim.js"), "utf8");
  const makeWorld = (extra = {}) => {
    const backing = new Map();
    const localStorage = {
      getItem: (k) => (backing.has(k) ? backing.get(k) : null),
      setItem: (k, v) => backing.set(k, String(v)),
      removeItem: (k) => backing.delete(k),
    };
    const StorageManager = {
      isLocalMode: () => true,
      save: () => { throw new Error("require is not defined"); },
      load: () => { throw new Error("require is not defined"); },
    };
    const window = { localStorage, StorageManager, AudioManager: {}, SceneManager: {}, console };
    const sandbox = { window, document: { readyState: "complete", addEventListener: () => {} }, console, ...extra };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(shim, sandbox);
    return { window, backing };
  };
  const { window: w } = makeWorld();
  const SM = w.StorageManager;
  assert.equal(SM.isLocalMode(), false);
  SM.save(1, "{\"gold\":42}");
  assert.equal(SM.exists(1), true);
  assert.equal(SM.load(1), "{\"gold\":42}");
  SM.backup(1);
  assert.equal(SM.backupExists(1), true);
  SM.save(1, "{\"gold\":0}");
  SM.restoreBackup(1);
  assert.equal(SM.load(1), "{\"gold\":42}", "autosave backup/restore round-trips");
  SM.cleanBackup(1);
  assert.equal(SM.backupExists(1), false);
  SM.remove(1);
  assert.equal(SM.exists(1), false);
  // Save failure must surface, never be swallowed.
  w.localStorage.setItem = () => { throw new Error("QuotaExceededError"); };
  assert.throws(() => SM.save(2, "{}"), /QuotaExceededError/);
  // Native NW.js require present: desktop behavior untouched.
  const { window: w2 } = makeWorld({ require: () => ({}) });
  assert.equal(w2.StorageManager.isLocalMode(), true);
  assert.equal(w2.StorageManager.__portifyStorageBridge, undefined);
  // Trap catalog + paths traps surfacing.
  const rTraps = runCli(["paths", "traps", "--engine", "RPG Maker MV"]);
  assert.equal(rTraps.status, 0, rTraps.stderr);
  for (const id of ["rpgmv-nwjs-require-storage", "rpgmv-srd-process-shim", "rpgmv-mp4-range-requests", "rpgmv-png-over-2048", "felvidek-rpgmv-ogg-404"]) {
    assert.match(rTraps.stdout, new RegExp(id));
  }
});

test("v3.10.0 phase 5: floating joystick hysteresis, anti-flicker, pointer lock, state-change survival", async () => {
  const vm = await import("node:vm");
  const sandbox = { console };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.resolve(__dirname, "..", "templates", "controls", "portify-floating-joystick.js"), "utf8"), sandbox);
  const { FloatingJoystick } = sandbox.PortifyFloatingJoystick;
  const stick = new FloatingJoystick({ radius: 60 });
  assert.equal(stick.pointerDown(7, 100, 100), true);
  // Inside engage deadzone (0.25*60=15px): not engaged.
  stick.pointerMove(7, 110, 100);
  assert.equal(stick.engaged, false);
  assert.equal(stick.vector.x, 0);
  assert.equal(stick.vector.y, 0);
  // Past engage: engaged, direction right.
  stick.pointerMove(7, 130, 100);
  assert.equal(stick.engaged, true);
  assert.equal(stick.direction8, "right");
  // Back inside engage but above disengage (0.15*60=9px): stays engaged (hysteresis).
  stick.pointerMove(7, 112, 100);
  assert.equal(stick.engaged, true);
  // Below disengage: releases.
  stick.pointerMove(7, 105, 100);
  assert.equal(stick.engaged, false);
  assert.equal(stick.direction8, null);
  // 8-way anti-flicker: at 30deg sector would be down-right, but within
  // boundary+hysteresis of right (22.5+10) it must stay right.
  stick.pointerMove(7, 160, 100);
  assert.equal(stick.direction8, "right");
  const rad = (30 * Math.PI) / 180;
  stick.pointerMove(7, 100 + 60 * Math.cos(rad), 100 + 60 * Math.sin(rad));
  assert.equal(stick.direction8, "right", "boundary wobble must not flicker to diagonal");
  const rad2 = (44 * Math.PI) / 180;
  stick.pointerMove(7, 100 + 60 * Math.cos(rad2), 100 + 60 * Math.sin(rad2));
  assert.equal(stick.direction8, "down-right");
  // Second pointer cannot hijack or release the stick.
  assert.equal(stick.pointerDown(9, 300, 300), false);
  assert.equal(stick.pointerMove(9, 320, 320), false);
  assert.equal(stick.pointerUp(9), false);
  assert.equal(stick.active, true);
  assert.equal(stick.pointerId, 7);
  // State change mid-drag: stick survives.
  const survived = stick.onStateChange();
  assert.equal(survived.stickSurvived, true);
  assert.equal(stick.active, true);
  assert.equal(stick.engaged, true);
  // Owning pointer releases.
  assert.equal(stick.pointerUp(7), true);
  assert.equal(stick.active, false);
  // Init template declares the rule distinction.
  const { root, proj } = makeTempProject("stickrules");
  try {
    const controls = JSON.parse(fs.readFileSync(path.join(proj, "controls.json"), "utf8"));
    assert.equal(controls.runtime_rules.release_all_on_state_change, true);
    assert.equal(controls.runtime_rules.stick_survives_state_change, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.10.0 phase 6: foreground parser variants and --force-device bypass recorded", async () => {
  const { parseForegroundPackage, isLauncherPackage } = await import("../lib/adb.mjs");
  assert.equal(parseForegroundPackage("mCurrentFocus=Window{a u0 com.example.app/com.example.app.Main}"), "com.example.app");
  assert.equal(parseForegroundPackage("mFocusedApp=AppWindowToken{b token=Token{c ActivityRecord{d u0 com.example.two/.Main t1}}}"), "com.example.two");
  assert.equal(parseForegroundPackage("topResumedActivity=ActivityRecord{e u0 com.example.three/.Main t2}"), "com.example.three");
  assert.equal(parseForegroundPackage("ResumedActivity: ActivityRecord{f u0 com.example.four/.Main t3}"), "com.example.four");
  assert.equal(parseForegroundPackage("nothing useful here"), null);
  assert.equal(isLauncherPackage("com.google.android.apps.nexuslauncher"), true);
  assert.equal(isLauncherPackage("com.example.app"), false);

  const { root, proj } = makeTempProject("adbforce");
  try {
    const mockBin = path.join(root, "mock-bin");
    fs.mkdirSync(mockBin, { recursive: true });
    const logFile = path.join(root, "adb-argv.log");
    fs.writeFileSync(path.join(mockBin, "adb"),
      `#!${process.execPath}\nconst fs = require("node:fs");\nconst args = process.argv.slice(2).join(" ");\nfs.appendFileSync(${JSON.stringify(logFile)}, args + "\\n");\nif (args === "devices") process.stdout.write("List of devices attached\\nMOCKDEV04\\tdevice\\n");\nelse if (args.includes("getconf PAGE_SIZE")) process.stdout.write("16384\\n");\nelse if (args.includes("pm path")) process.stdout.write("package:/data/app/id.portify.adbforce/base.apk\\n");\nelse if (args.includes("dumpsys window")) process.stdout.write("  mCurrentFocus=Window{a u0 com.example.other/com.example.other.Main}\\n");\nelse if (args.includes("shell ps -A")) process.stdout.write("USER PID PPID VSZ RSS WCHAN ADDR S NAME\\nu0_a100 5001 100 0 0 0 0 S id.portify.adbforce\\n");\nelse if (args.includes("PortifyHealth")) { for (let i = 0; i < 5; i++) process.stdout.write("PortifyHealth: run=r1 frame=" + (100 + i * 60) + " draws=40 present_err=0 audio_frames=" + (48000 * (i + 1)) + " audio_peak=0.3 xrun=0 frame_p99_ms=30 state=gameplay\\n"); }\n`,
      { mode: 0o755 });
    installMockAdbShim(mockBin);
    const env = { PATH: `${mockBin}${path.delimiter}${process.env.PATH}` };
    // Without force: blocked INCOMPLETE, no monkey.
    let r = runCli(["verify", "--project", proj, "--lane", "adb", "--launch", "--wait", "0"], env);
    assert.equal(r.status, 3, r.stdout);
    assert.doesNotMatch(fs.readFileSync(logFile, "utf8"), /monkey|force-stop|logcat -c/);
    // With --force-device: proceeds and receipt records the bypass.
    r = runCli(["verify", "--project", proj, "--lane", "adb", "--launch", "--wait", "0", "--force-device"], env);
    assert.match(fs.readFileSync(logFile, "utf8"), /monkey/);
    const rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-verify-adb.json"), "utf8"));
    assert.equal(rec.device_guard.force_device, true);
    assert.equal(rec.device_guard.foreground_package, "com.example.other");
    assert.match(rec.checks.find((c) => c.id === "verify.adb-foreground").message, /bypassed with --force-device/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.10.0 phase 7: publish-check rejects mixed source folder, passes clean shell tree", () => {
  const { root, proj } = makeTempProject("pubcheck");
  try {
    // Dirty tree mirrors the 2026-12-22 Felvidek source folder shape.
    const dirty = path.join(root, "dirty");
    fs.mkdirSync(path.join(dirty, "localization"), { recursive: true });
    fs.mkdirSync(path.join(dirty, "screenshots"), { recursive: true });
    fs.writeFileSync(path.join(dirty, "localization.json"), JSON.stringify({ entries: [{ id: "e1", source: "Original synthetic line", target: "Baris sintetis" }] }), "utf8");
    fs.writeFileSync(path.join(dirty, "localization", "units.json"), JSON.stringify([{ source: "Original synthetic unit" }]), "utf8");
    fs.writeFileSync(path.join(dirty, "screenshots", "shot1.png"), "PNG", "utf8");
    fs.writeFileSync(path.join(dirty, "release.keystore"), "secret", "utf8");
    let r = runCli(["publish-check", "--project", proj, "--dir", dirty]);
    assert.equal(r.status, 1, r.stdout);
    let rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-publish-check.json"), "utf8"));
    assert.equal(rec.result, "FAILED");
    for (const id of ["publish.original-text", "publish.screenshots-derived", "publish.secrets"]) {
      assert.equal(rec.checks.find((c) => c.id === id).status, "fail", id);
    }
    // Clean tree: hash+translation only, gitignore, README own-copy.
    const clean = path.join(root, "clean");
    fs.mkdirSync(path.join(clean, "src"), { recursive: true });
    fs.writeFileSync(path.join(clean, "src", "shell.js"), "// synthetic shell\n", "utf8");
    fs.writeFileSync(path.join(clean, "localization.json"), JSON.stringify({ entries: [{ id: "e1", source: "", source_sha256: "a".repeat(64), target: "Baris sintetis" }] }), "utf8");
    fs.copyFileSync(path.resolve(__dirname, "..", "templates", "publishing", "gitignore.template"), path.join(clean, ".gitignore"));
    fs.writeFileSync(path.join(clean, "README.md"), "# Synthetic Shell\n\nNo game assets included. Supply your own legal copy of the game.\n", "utf8");
    r = runCli(["publish-check", "--project", proj, "--dir", clean]);
    assert.equal(r.status, 0, r.stdout);
    rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-publish-check.json"), "utf8"));
    assert.equal(rec.result, "PASSED");
    assert.match(rec.note, /never pushes/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.10.0 phase 8: version in summary, drift warning, utf8 no-BOM writers", () => {
  const { root, proj } = makeTempProject("driftcheck");
  try {
    for (const name of ["port-plan.json", "port-profile.json", "controls.json", "HANDOFF.md", "MEMORY.md"]) {
      const bytes = fs.readFileSync(path.join(proj, name));
      assert.ok(!(bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf), `${name} must not carry a UTF-8 BOM`);
      assert.doesNotMatch(bytes.toString("utf8"), /\$\(System\.Collections\.Hashtable/, `${name} has no broken PowerShell placeholder`);
    }
    let r = runCli(["validate", "--project", proj]);
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /portify validate \(v3\.11.0\)/);
    // Simulate a previous receipt from another Portify version.
    const recFile = path.join(proj, "receipts", "gate-validate.json");
    const rec = JSON.parse(fs.readFileSync(recFile, "utf8"));
    rec.portify_version = "3.9.0";
    fs.writeFileSync(recFile, JSON.stringify(rec, null, 2) + "\n", "utf8");
    r = runCli(["validate", "--project", proj]);
    assert.equal(r.status, 0, `drift is a warning, not a failure\n${r.stdout}`);
    const rec2 = JSON.parse(fs.readFileSync(recFile, "utf8"));
    const drift = rec2.checks.find((c) => c.id === "tool.version-drift");
    assert.ok(drift, "tool.version-drift check present");
    assert.equal(drift.status, "warn");
    assert.match(drift.message, /v3\.9\.0.*v3\.11.0/);
    assert.equal(rec2.result, "PASSED");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.10.0 phase 8 dogfood: synthetic RPGMV end-to-end, sabotage paths closed", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-dogfood-"));
  const proj = path.join(root, "ports", "synthetic-mv");
  const src = path.join(root, "game");
  try {
    fs.mkdirSync(path.join(src, "js", "plugins"), { recursive: true });
    fs.mkdirSync(path.join(src, "data"), { recursive: true });
    fs.writeFileSync(path.join(src, "js", "rpg_core.js"), "// synthetic\n", "utf8");
    fs.writeFileSync(path.join(src, "js", "plugins", "Autosave.js"), "const fs = require('fs');\n", "utf8");
    fs.writeFileSync(path.join(src, "data", "Map001.json"), JSON.stringify({
      displayName: "Synthetic Town",
      events: [null, { pages: [{ list: [
        { code: 101, parameters: ["", 0, 0, 2, "Rin"] },
        { code: 401, parameters: ["\\c[14]Synthetic hello.\\c[0]"] },
        { code: 0, parameters: [] },
      ] }] }],
    }), "utf8");
    fs.writeFileSync(path.join(src, "data", "System.json"), JSON.stringify({ terms: { basic: ["Level"] } }), "utf8");

    let r = runCli(["init", "--dir", proj, "--id", "synthetic-mv", "--from", "windows-x64", "--to", "android-arm64",
      "--path", "engine-runtime-swap", "--mode", "decoupled-shell", "--template", "rpgmv",
      "--localization", "translated", "--from-lang", "en", "--to-lang", "id"]);
    assert.equal(r.status, 0, r.stderr);
    // Doctor sees the NW.js trap before work begins.
    r = runCli(["doctor", "--project", proj, "--source", src]);
    assert.match(r.stdout, /doctor\.rpgmv-nwjs-require/);
    assert.match(r.stdout, /rpgmv-nwjs-require-storage/);
    // Translated but nothing extracted yet: validate cannot pass.
    r = runCli(["validate", "--project", proj]);
    assert.notEqual(r.status, 0, r.stdout);
    // Extract, then complete 3 passes in separate contexts + signoff.
    r = runCli(["loc", "extract", "--engine", "rpgmv", "--source", src, "--project", proj]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const locFile = path.join(proj, "localization.json");
    const loc = JSON.parse(fs.readFileSync(locFile, "utf8"));
    assert.ok(loc.entries.length >= 2);
    for (const e of loc.entries) {
      e.target = e.source.replace("Synthetic hello", "Halo sintetis").replace("Level", "Tingkat");
      e.target_sha256 = sha256Text(e.target);
      e.status = { pass1: "done", pass2: "done", pass3: "done" };
      e.pass_evidence = {
        pass1: { context_id: "dogfood-draft", actor: "translator", at: "2026-12-22T01:00:00Z", target_sha256: e.target_sha256 },
        pass2: { context_id: "dogfood-editor", actor: "editor", at: "2026-12-22T02:00:00Z", target_sha256: e.target_sha256 },
        pass3: { context_id: "dogfood-lqa", actor: "lqa", at: "2026-12-22T03:00:00Z", target_sha256: e.target_sha256 },
      };
    }
    loc.human_signoff = { approved: true, reviewer: "Dogfood Reviewer", date: "2026-12-22" };
    fs.writeFileSync(locFile, JSON.stringify(loc, null, 2) + "\n", "utf8");
    r = runCli(["loc", "verify", "--project", proj]);
    assert.equal(r.status, 0, r.stdout);
    r = runCli(["validate", "--project", proj]);
    assert.equal(r.status, 0, r.stdout);
    // Publication staging: clean shell tree passes, dirty project tree fails.
    const staging = path.join(root, "staging");
    fs.mkdirSync(path.join(staging, "src"), { recursive: true });
    fs.writeFileSync(path.join(staging, "src", "shell.js"), "// synthetic shell\n", "utf8");
    fs.copyFileSync(path.resolve(__dirname, "..", "templates", "publishing", "gitignore.template"), path.join(staging, ".gitignore"));
    fs.writeFileSync(path.join(staging, "README.md"), "# Synthetic MV Shell\n\nSupply your own legal copy of the game.\n", "utf8");
    r = runCli(["publish-check", "--project", proj, "--dir", staging]);
    assert.equal(r.status, 0, r.stdout);
    r = runCli(["publish-check", "--project", proj, "--dir", proj]);
    assert.notEqual(r.status, 0, "project tree with original localization text must not be publishable");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// v3.10.1 phase 0 sabotage contracts. Each test below was RED on the 3.10.0
// tree and turns green in the phase that closes its gap (field report:
// SunsetRose Ren'Py + Yosuga Godot, both headless-PASSED, both force-closed
// on device). They are never weakened to reach green.
// ---------------------------------------------------------------------------

function makePck(entries, { version = 2 } = {}) {
  // Godot PCK v2: GDPC, pack_version, godot x.y.z, flags, file_base u64,
  // reserved[16] u32, file_count u32, then per file: path_len u32, path
  // padded to 4, offset u64, size u64, md5[16], flags u32.
  const header = Buffer.alloc(96);
  header.write("GDPC", 0, "ascii");
  header.writeUInt32LE(version, 4);
  header.writeUInt32LE(4, 8); header.writeUInt32LE(6, 12); header.writeUInt32LE(1, 16);
  header.writeUInt32LE(0, 20); // flags: not encrypted
  header.writeBigUInt64LE(0n, 24); // file_base
  const count = Buffer.alloc(4);
  count.writeUInt32LE(entries.length, 0);
  const parts = [header, count];
  let dataOffset = 96 + 4;
  for (const e of entries) dataOffset += 4 + Math.ceil(Buffer.byteLength(e.path) / 4) * 4 + 8 + 8 + 16 + 4;
  let cursor = dataOffset;
  const datas = [];
  for (const e of entries) {
    const name = Buffer.from(e.path, "utf8");
    const padded = Math.ceil(name.length / 4) * 4;
    const rec = Buffer.alloc(4 + padded + 8 + 8 + 16 + 4);
    rec.writeUInt32LE(name.length, 0);
    name.copy(rec, 4);
    rec.writeBigUInt64LE(BigInt(e.offset ?? cursor), 4 + padded);
    rec.writeBigUInt64LE(BigInt(e.size ?? e.data.length), 4 + padded + 8);
    parts.push(rec);
    datas.push(e.data);
    cursor += e.data.length;
  }
  return Buffer.concat([...parts, ...datas]);
}

function makeRpa3(files) {
  // RPA-3.0: header line, payload, zlib-compressed pickle index at offset.
  // Index pickle built by hand (protocol 2 subset): dict str -> list of
  // (offset, length, b"") tuples, values XORed with the header key.
  const key = 0x42424242;
  let payload = Buffer.alloc(0);
  const indexEntries = [];
  for (const f of files) {
    indexEntries.push({ name: f.name, offset: payload.length, length: f.data.length });
    payload = Buffer.concat([payload, f.data]);
  }
  const headerLen = 34; // "RPA-3.0 " + 16 hex offset + " " + 8 hex key + "\n"
  const chunks = [Buffer.from("\x80\x02}q\x00", "latin1")];
  indexEntries.forEach((e, i) => {
    const name = Buffer.from(e.name, "utf8");
    const head = Buffer.alloc(5);
    head[0] = 0x58; // BINUNICODE
    head.writeUInt32LE(name.length, 1);
    chunks.push(head, name, Buffer.from(`q${String.fromCharCode(i + 1)}]q${String.fromCharCode(i + 2)}`, "latin1"));
    for (const v of [(e.offset + headerLen) ^ key, e.length ^ key]) {
      const b = Buffer.alloc(5);
      b[0] = 0x4a; // BININT
      b.writeInt32LE(v | 0, 1);
      chunks.push(b);
    }
    chunks.push(Buffer.from("C\x00\x87q" + String.fromCharCode(i + 3) + "as", "latin1"));
  });
  chunks.push(Buffer.from(".", "latin1"));
  const index = zlib.deflateSync(Buffer.concat(chunks));
  const header = `RPA-3.0 ${(headerLen + payload.length).toString(16).padStart(16, "0")} ${key.toString(16).padStart(8, "0")}\n`;
  assert.equal(header.length, headerLen);
  return Buffer.concat([Buffer.from(header, "ascii"), payload, index]);
}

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

function editJson(file, fn) {
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  fn(data);
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n", "utf8");
  return data;
}

function installMockAdb(root, body) {
  const mockBin = path.join(root, "mock-bin");
  fs.mkdirSync(mockBin, { recursive: true });
  fs.writeFileSync(path.join(mockBin, "adb"), `#!${process.execPath}\n${body}\n`, { mode: 0o755 });
  installMockAdbShim(mockBin);
  return { PATH: `${mockBin}${path.delimiter}${process.env.PATH}` };
}

const MOCK_HEALTH_JS = `else if (args.includes("PortifyHealth")) { for (let i = 0; i < 6; i++) process.stdout.write("PortifyHealth: run=r1 frame=" + (100 + i * 60) + " draws=40 present_err=0 audio_frames=" + (48000 * (i + 1)) + " audio_peak=0.3 xrun=0 video_frames=" + (i * 30) + " frame_p99_ms=30 state=gameplay\\n"); }`;

function mockAdbBody({ serial = "MOCKDEV11", pageSize = 16384, pkg = "id.portify.testgame", props = null, extra = "" } = {}) {
  const propDump = props ?? [
    "[ro.product.model]: [Mock Phone]",
    "[ro.build.version.sdk]: [34]",
    "[ro.product.cpu.abi]: [arm64-v8a]",
    "[ro.kernel.qemu]: []",
    "[ro.hardware]: [mockhw]",
  ].join("\\n");
  return `
const args = process.argv.slice(2).join(" ");
if (args === "devices") process.stdout.write("List of devices attached\\n${serial}\\tdevice\\n");
else if (args.includes("getconf PAGE_SIZE")) process.stdout.write("${pageSize}\\n");
else if (args.includes("shell getprop")) process.stdout.write("${propDump}\\n");
else if (args.includes("pm path")) process.stdout.write("package:/data/app/${pkg}/base.apk\\n");
else if (args.includes("dumpsys package")) process.stdout.write("versionName=120.0.6099.43\\n");
else if (args.includes("dumpsys window")) process.stdout.write("mCurrentFocus=Window{a u0 com.android.launcher3/com.android.launcher3.Launcher}\\n");
else if (args.includes("shell ps -A")) process.stdout.write("USER PID PPID VSZ RSS WCHAN ADDR S NAME\\nu0_a100 5001 100 0 0 0 0 S ${pkg}\\n");
else if (args.includes("exec-out screencap")) process.stdout.write(Buffer.alloc(2048, 7));
${extra}
${MOCK_HEALTH_JS}
`;
}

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

function makePe({ imports = [], arch = 0x8664, sections = [".text", ".rdata"] } = {}) {
  // Minimal PE32+ with one import descriptor per DLL in .rdata.
  const peOff = 0x80;
  const optSize = 240;
  const secTableOff = peOff + 24 + optSize;
  const rdataRva = 0x2000;
  const rdataOff = 0x400;
  const buf = Buffer.alloc(0x800);
  buf.write("MZ", 0, "ascii");
  buf.writeUInt32LE(peOff, 60);
  buf.write("PE\0\0", peOff, "ascii");
  buf.writeUInt16LE(arch, peOff + 4);
  buf.writeUInt16LE(sections.length, peOff + 6);
  buf.writeUInt16LE(optSize, peOff + 20);
  const optOff = peOff + 24;
  buf.writeUInt16LE(0x20b, optOff);
  buf.writeUInt32LE(16, optOff + 108); // NumberOfRvaAndSizes (PE32+)
  // Data directory #1 = import table at optOff+112+8
  const importDirOff = optOff + 112 + 8;
  buf.writeUInt32LE(rdataRva, importDirOff);
  buf.writeUInt32LE((imports.length + 1) * 20, importDirOff + 4);
  sections.forEach((name, i) => {
    const sOff = secTableOff + i * 40;
    buf.write(name, sOff, "ascii");
    buf.writeUInt32LE(0x1000, sOff + 8); // VirtualSize
    buf.writeUInt32LE(i === 0 ? 0x1000 : rdataRva, sOff + 12); // VirtualAddress
    buf.writeUInt32LE(0x400, sOff + 16); // SizeOfRawData
    buf.writeUInt32LE(i === 0 ? 0x200 : rdataOff, sOff + 20); // PointerToRawData
  });
  let nameCursor = rdataOff + (imports.length + 1) * 20;
  imports.forEach((dll, i) => {
    const descOff = rdataOff + i * 20;
    const nameRva = rdataRva + (nameCursor - rdataOff);
    buf.writeUInt32LE(nameRva, descOff + 12); // Name RVA
    buf.write(dll + "\0", nameCursor, "ascii");
    nameCursor += dll.length + 1;
  });
  return buf;
}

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
