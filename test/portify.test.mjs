import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { overall } from "../bin/portify.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLI = path.resolve(__dirname, "..", "bin", "portify.mjs");

function runCli(args, envExtra = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...envExtra },
  });
}

function makeTempProject(id = "testgame", extraInitArgs = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-test-"));
  const proj = path.join(root, "ports", id);
  const res = runCli(["init", "--dir", proj, "--id", id, "--from", "psp", "--to", "android-arm64", "--path", "static-recomp", "--mode", "decoupled-shell", ...extraInitArgs]);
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

    const res = runCli(["verify", "--project", proj, "--lane", "adb", "--wait", "0"], {
      PATH: `${mockBin}:${process.env.PATH}`,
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
