/** field-enforcement: v3.10.0 field enforcement: localization gate, NW.js/storage bridge, joystick, adb guard, publish-check.
 * Split verbatim from test/portify.test.mjs in v3.11.1 Phase C. */
import test from "node:test";
import { assert, fs, path, os, verifyLocalization, sha256Text, createLocalizationScaffold, extractTokens, checkPairedTagOrder, __dirname, runCli, installMockAdbShim, makeTempProject, makeSyntheticTtf } from "./helpers.mjs";
import { resolveLocalizationDeclaration } from "../commands/init.mjs";

test("init asks for optional localization only in interactive mode and records explicit decisions", async () => {
  const answers = ["maybe", "yes", "ja", "id"];
  const prompts = [];
  const translated = await resolveLocalizationDeclaration({}, {
    interactive: true,
    ask: async (prompt) => {
      prompts.push(prompt);
      return answers.shift();
    },
  });
  assert.deepEqual(translated, { mode: "translated", source_language: "ja", target_language: "id" });
  assert.equal(prompts.length, 4, "invalid answers must be re-prompted rather than silently defaulted");

  const noAnswers = ["no", "Source game has no text to translate"];
  const notApplicable = await resolveLocalizationDeclaration({}, {
    interactive: true,
    ask: async () => noAnswers.shift(),
  });
  assert.deepEqual(notApplicable, { mode: "not_applicable", reason: "Source game has no text to translate" });

  const deferred = await resolveLocalizationDeclaration({ localization: "later" });
  assert.deepEqual(deferred, { mode: "deferred" }, "later records an explicit deferred declaration (v3.12.0), distinct from undeclared");
  const deferredPrompt = await resolveLocalizationDeclaration({}, { interactive: true, ask: async () => "later" });
  assert.deepEqual(deferredPrompt, { mode: "deferred" }, "interactive later also records deferred");

  let asked = false;
  const nonInteractive = await resolveLocalizationDeclaration({}, {
    interactive: false,
    ask: async () => { asked = true; return "no"; },
  });
  assert.equal(nonInteractive, undefined);
  assert.equal(asked, false, "automation must never block on a prompt");
});

test("v3.12.0: --localization later records deferred explicitly and validate stays INCOMPLETE", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-test-"));
  const proj = path.join(root, "ports", "latergame");
  try {
    const rInit = runCli(["init", "--dir", proj, "--id", "latergame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-runtime-swap", "--mode", "decoupled-shell", "--localization", "later"]);
    assert.equal(rInit.status, 0, rInit.stderr);
    const plan = JSON.parse(fs.readFileSync(path.join(proj, "port-plan.json"), "utf8"));
    assert.deepEqual(plan.localization, { mode: "deferred" },
      "later must be recorded in the plan, not silently undeclared");
    const rVal = runCli(["validate", "--project", proj]);
    assert.equal(rVal.status, 3, `deferred localization must be INCOMPLETE (exit 3), got ${rVal.status}\n${rVal.stdout}`);
    const rec = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-validate.json"), "utf8"));
    assert.equal(rec.result, "INCOMPLETE");
    const decl = rec.checks.find((c) => c.id === "loc.declaration");
    assert.equal(decl.status, "warn");
    assert.match(decl.message, /explicitly deferred/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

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
    assert.match(r.stdout, /portify validate \(v3\.12.1\)/);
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
    assert.match(drift.message, /v3\.9\.0.*v3\.12.1/);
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
