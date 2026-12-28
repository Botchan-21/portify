/** core-gates: gate honesty, verify lanes, trace, visual, localization basics (P0-v0.6 era).
 * Split verbatim from test/portify.test.mjs in v3.11.1 Phase C. */
import test from "node:test";
import { assert, fs, path, overall, verifyLocalization, sha256Text, createLocalizationScaffold, makeSolidPng, makeRichPng, runCli, installMockAdbShim, makeTempProject } from "./helpers.mjs";

test("skill routing defines applicability and safe next actions", () => {
  const skill = fs.readFileSync(path.resolve("SKILL.md"), "utf8");
  const routing = skill.slice(skill.indexOf("## Applicability"), skill.indexOf("## Core Invariants"));
  assert.match(routing, /Use Portify for cross-platform game-port feasibility/);
  assert.match(routing, /ordinary game development that does not involve a port/);
  assert.match(routing, /Route the request before loading a playbook/);
  const scenarios = [
    ["new port", /^\| Start a new port or assess feasibility \|.*doctor.*typed planning/m],
    ["pivot", /^\| Pivot an existing port \|.*pivot.*feasibility.*contracts/m],
    ["path or blocker", /^\| Choose a path or resolve a blocker \|.*references\/paths\.md.*FRONTIER.*references\/frontier\.md/m],
    ["ongoing implementation", /^\| Continue a known implementation task \|.*plan and receipts.*one playbook/m],
    ["verification or publication", /^\| Verify behavior or prepare publication \|.*Stage 4.*playbook/m],
  ];
  for (const [scenario, route] of scenarios) assert.match(routing, route, `${scenario} route is explicit`);
  assert.match(skill, /references\/CONTEXT\.md/);
  assert.match(skill, /Do not treat `skip` or `INCOMPLETE` as `PASSED`/);
});

test("tutorial orders initialization, feasibility, contracts, and optional recipe generation", () => {
  const tutorial = fs.readFileSync(path.resolve("docs/TUTORIAL.md"), "utf8");
  const headings = [
    "### Step 1 — Initialize Your Port Workspace",
    "### Step 2 — Run Deterministic Feasibility Audit",
    "### Step 3 — Configure Original Branding & Validate",
    "### Optional — Generate `recipegame.json` for `portify-pack`",
  ];
  let previous = -1;
  for (const heading of headings) {
    const position = tutorial.indexOf(heading);
    assert.ok(position > previous, `tutorial should place "${heading}" after the prior step`);
    previous = position;
  }
});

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
