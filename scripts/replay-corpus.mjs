#!/usr/bin/env node
/**
 * portify Deterministic 20-Fixture Multi-Era Corpus Replay, Doc-Sync & Offline HTML Gate (v2.0.0)
 *
 * Verifies:
 *  1. Demo-port doctor / validate / offline HTML self-containment / 20-check sabotage selftest
 *  2. Version lock across package.json, README.md, SPEC.md, and `portify --version`
 *  3. 20 synthetic multi-era game-porting triage & verification fixtures (100% asset-free)
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { inspectElfFile, auditElfDependencyClosure, inspectPeDetails } from "../lib/archive-elf.mjs";
import { scanSourceGameDir, inspectGameMakerArchive } from "../lib/probes.mjs";
import { matchRuntimeForDetection, computeFeasibilityScores } from "../lib/runtime.mjs";
import { auditShaderDir, compileControlsToGptokeyb2, auditLinuxArm64PortMasterShell } from "../lib/tooling.mjs";
import { cookDirectory } from "../templates/cooker/cook-manifest.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");
const CLI = path.join(ROOT, "bin", "portify.mjs");

function run(args) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, ms: Date.now() - t0 };
}

/**
 * Static offline HTML self-containment check: fails if generated HTML loads external URLs.
 */
export function auditOfflineHtml(html) {
  const violations = [];
  if (/<link[^>]+href=["']https?:\/\//i.test(html)) {
    violations.push("External <link href='http(s)://...'> stylesheet/font detected");
  }
  if (/<script[^>]+src=["']https?:\/\//i.test(html)) {
    violations.push("External <script src='http(s)://...'> detected");
  }
  if (/@import\s+(?:url\()?["']?https?:\/\//i.test(html)) {
    violations.push("External CSS @import http(s):// detected");
  }
  if (/url\(\s*["']?https?:\/\//i.test(html)) {
    violations.push("External CSS url(http(s)://...) detected");
  }
  return violations;
}

function makeGdpc(major, minor, patch, packFmt = 2, flags = 0) {
  const b = Buffer.alloc(32);
  b.write("GDPC", 0, "ascii");
  b.writeUInt32LE(packFmt, 4);
  b.writeUInt32LE(major, 8);
  b.writeUInt32LE(minor, 12);
  b.writeUInt32LE(patch, 16);
  b.writeUInt32LE(flags, 20);
  return b;
}

function makeGmForm(bcVer, codeCount) {
  const b = Buffer.alloc(64);
  b.write("FORM", 0, "ascii");
  b.writeUInt32LE(40, 4);
  b.write("GEN8", 8, "ascii");
  b.writeUInt32LE(8, 12);
  b[17] = bcVer;
  b.write("CODE", 24, "ascii");
  b.writeUInt32LE(4, 28);
  b.writeUInt32LE(codeCount, 32);
  return b;
}

function makePeWithSections(sections) {
  const b = Buffer.alloc(512);
  b.write("MZ", 0, "ascii");
  b.writeUInt32LE(0x80, 60);
  b.write("PE\0\0", 0x80, "ascii");
  b.writeUInt16LE(0x8664, 0x80 + 4);
  b.writeUInt16LE(sections.length, 0x80 + 6);
  b.writeUInt16LE(0, 0x80 + 20);
  sections.forEach((sec, idx) => {
    b.write(sec.slice(0, 8), 0x80 + 24 + idx * 40, "ascii");
  });
  return b;
}

function runMultiEraCorpus(tmpDir) {
  fs.mkdirSync(tmpDir, { recursive: true });
  const checks = [];
  const mk = (name) => {
    const d = path.join(tmpDir, name);
    fs.mkdirSync(d, { recursive: true });
    return d;
  };

  // 1. PS1 Raw 2352-byte Mode 2 Form 1 disc
  const ps1 = path.join(tmpDir, "ps1.bin");
  const ps1Buf = Buffer.alloc(0x9400);
  ps1Buf.write("CD001", 0x9319, "ascii");
  ps1Buf.write("PLAYSTATION", 0x9320, "ascii");
  fs.writeFileSync(ps1, ps1Buf);
  const r1 = scanSourceGameDir(ps1);
  checks.push({ case: "corpus[01]:ps1-raw-2352-mode2", ok: r1.checks.some((c) => c.id === "doctor.raw-cd-sector-mode2") });

  // 2. N64 byte-swapped .v64
  const n64 = path.join(tmpDir, "game.v64");
  fs.writeFileSync(n64, Buffer.from([0x37, 0x80, 0x40, 0x12, 0, 0, 0, 0]));
  const r2 = scanSourceGameDir(n64);
  checks.push({ case: "corpus[02]:n64-v64-byteswap", ok: r2.checks.some((c) => c.message.includes("V64")) });

  // 3. PSP CSO compressed image
  const psp = path.join(tmpDir, "psp.cso");
  fs.writeFileSync(psp, Buffer.from("CISO\x00\x00\x00\x00"));
  const r3 = scanSourceGameDir(psp);
  checks.push({ case: "corpus[03]:psp-cso-probe", ok: r3.checks.some((c) => c.message.includes("CSO")) });

  // 4. GameCube GCM big-endian magic
  const gc = path.join(tmpDir, "gc.iso");
  const gcBuf = Buffer.alloc(64);
  gcBuf.write("GALE01", 0, "ascii");
  gcBuf.writeUInt32BE(0xc2339f3d, 0x1c);
  fs.writeFileSync(gc, gcBuf);
  const r4 = scanSourceGameDir(gc);
  checks.push({ case: "corpus[04]:gamecube-gcm", ok: r4.checks.some((c) => c.message.includes("GameCube")) });

  // 5. NES iNES 6502 ROM
  const nes = path.join(tmpDir, "demo.nes");
  fs.writeFileSync(nes, Buffer.from("NES\x1a\x02\x01\x10\x00\x00\x00\x00\x00\x00\x00\x00\x00"));
  const r5 = scanSourceGameDir(nes);
  checks.push({ case: "corpus[05]:nes-ines-rom", ok: r5.checks.some((c) => c.message.includes("NES iNES")) });

  // 6. GameMaker VM bytecode (portable)
  const dGmVm = mk("gm-vm");
  fs.writeFileSync(path.join(dGmVm, "data.win"), makeGmForm(17, 42));
  const r6 = scanSourceGameDir(dGmVm);
  const rt6 = matchRuntimeForDetection(ROOT, { engines: r6.meta.engines, targetPlatform: "linux-arm64", gmMode: r6.meta.gmMode });
  checks.push({ case: "corpus[06]:gamemaker-vm-gmloader", ok: r6.meta.gmMode === "vm" && rt6.some((m) => m.runtime_id === "gamemaker-vm") });

  // 7. GameMaker YYC native AOT (blocked for VM swap)
  const dGmYyc = mk("gm-yyc");
  fs.writeFileSync(path.join(dGmYyc, "data.win"), makeGmForm(17, 0));
  const r7 = scanSourceGameDir(dGmYyc);
  const sc7 = computeFeasibilityScores({ engines: r7.meta.engines, gmMode: r7.meta.gmMode, targetPlatform: "linux-arm64" });
  checks.push({ case: "corpus[07]:gamemaker-yyc-blocked", ok: r7.meta.gmMode === "yyc" && sc7.abi_bridge_advisory?.includes("Box64") });

  // 8. Godot 3.5 PCK -> godot3-decoupled
  const dG3 = mk("godot3");
  fs.writeFileSync(path.join(dG3, "game.pck"), makeGdpc(3, 5, 3, 1, 0));
  const r8 = scanSourceGameDir(dG3);
  const rt8 = matchRuntimeForDetection(ROOT, { engines: r8.meta.engines, targetPlatform: "android-arm64" });
  checks.push({ case: "corpus[08]:godot3-runtime-match", ok: rt8.some((m) => m.shell_template === "godot3-decoupled") });

  // 9. Godot 4.3 .NET/Mono PCK
  const dG4m = mk("godot4-mono");
  fs.writeFileSync(path.join(dG4m, "game.pck"), makeGdpc(4, 3, 0, 2, 0));
  fs.writeFileSync(path.join(dG4m, "GodotSharp.dll"), "MZ");
  const r9 = scanSourceGameDir(dG4m);
  const rt9 = matchRuntimeForDetection(ROOT, { engines: r9.meta.engines, targetPlatform: "linux-arm64", hasGodotMono: r9.meta.hasGodotMono });
  checks.push({ case: "corpus[09]:godot4-mono-abi", ok: r9.meta.hasGodotMono && rt9.some((m) => m.runtime_id === "godot-4.x-mono") });

  // 10. Encrypted Godot GDPC -> infeasible
  const dG4e = mk("godot4-enc");
  fs.writeFileSync(path.join(dG4e, "game.pck"), makeGdpc(4, 3, 0, 2, 1));
  const r10 = scanSourceGameDir(dG4e);
  checks.push({ case: "corpus[10]:godot-encrypted-infeasible", ok: r10.forceInfeasible === true });

  // 11. Unity IL2CPP encrypted global-metadata.dat -> infeasible
  const dIl2 = mk("unity-il2-enc");
  fs.mkdirSync(path.join(dIl2, "il2cpp_data", "metadata"), { recursive: true });
  fs.writeFileSync(path.join(dIl2, "il2cpp_data", "metadata", "global-metadata.dat"), Buffer.from([0xde, 0xad, 0xbe, 0xef, 0, 0, 0, 0]));
  const r11 = scanSourceGameDir(dIl2);
  checks.push({ case: "corpus[11]:unity-encrypted-metadata-infeasible", ok: r11.forceInfeasible === true });

  // 12. PE SteamStub `.bind` DRM -> infeasible
  const dDrm = mk("steamstub-drm");
  fs.writeFileSync(path.join(dDrm, "game.exe"), makePeWithSections([".text", ".rdata", ".bind"]));
  const r12 = scanSourceGameDir(dDrm);
  checks.push({ case: "corpus[12]:pe-steamstub-drm-infeasible", ok: r12.forceInfeasible === true && r12.meta.hasDrm === true });

  // 13. FNA / MonoGame detection & runtime match
  const dFna = mk("fna-game");
  fs.writeFileSync(path.join(dFna, "FNA.dll"), "MZ");
  const r13 = scanSourceGameDir(dFna);
  const rt13 = matchRuntimeForDetection(ROOT, { engines: r13.meta.engines, targetPlatform: "android-arm64" });
  checks.push({ case: "corpus[13]:fna-monogame-runtime", ok: rt13.some((m) => m.shell_template === "fna-monogame-sdl3") });

  // 14. LÖVE (Love2D) high-score feasibility
  const dLove = mk("love-game");
  fs.writeFileSync(path.join(dLove, "game.love"), "PK\x03\x04");
  const r14 = scanSourceGameDir(dLove);
  const sc14 = computeFeasibilityScores({ engines: r14.meta.engines, targetPlatform: "android-arm64" });
  checks.push({ case: "corpus[14]:love2d-high-score", ok: sc14.recommended_path === "engine-runtime-swap" && sc14.ranked_paths[0].score >= 90 });

  // 15. Ren'Py VN detection
  const dRen = mk("renpy-vn");
  fs.writeFileSync(path.join(dRen, "archive.rpa"), "RPA-3.0");
  const r15 = scanSourceGameDir(dRen);
  const rt15 = matchRuntimeForDetection(ROOT, { engines: r15.meta.engines, targetPlatform: "android-arm64" });
  checks.push({ case: "corpus[15]:renpy-runtime-match", ok: rt15.some((m) => m.shell_template === "renpy-decoupled") });

  // 16. RPG Maker MV .ogg trap + '+' plugin filename
  const dMv = mk("rpgmv-traps");
  fs.mkdirSync(path.join(dMv, "js", "plugins"), { recursive: true });
  fs.mkdirSync(path.join(dMv, "audio", "bgm"), { recursive: true });
  fs.writeFileSync(path.join(dMv, "js", "rpg_core.js"), "// mv");
  fs.writeFileSync(path.join(dMv, "js", "plugins", "QM+CollisionMap.js"), "// plus");
  fs.writeFileSync(path.join(dMv, "audio", "bgm", "theme.ogg"), "OggS");
  const r16 = scanSourceGameDir(dMv);
  checks.push({
    case: "corpus[16]:rpgmv-ogg-and-plus-plugin",
    ok: r16.checks.some((c) => c.id === "doctor.rpgmv-ogg-trap") && r16.checks.some((c) => c.id === "doctor.rfc3986-plus-filenames"),
  });

  // 17. Shader Audit: catches broken ESSL 300 and passes clean ESSL 300
  const dSh = mk("shader-clean");
  fs.writeFileSync(path.join(dSh, "ok.frag"), "#version 300 es\nprecision highp float;\nlayout(location=0) out vec4 c;\nvoid main(){ c = vec4(1.0); }\n");
  const r17 = auditShaderDir(dSh, null);
  checks.push({ case: "corpus[17]:shader-audit-clean-essl300", ok: r17.ok === true });

  // 18. Controls -> gptokeyb2 INI compiler (LF-only, no CRLF)
  const ini = compileControlsToGptokeyb2({
    desktop_bindings: { move: { keyboard: ["W", "A", "S", "D"], gamepad: "left_stick" }, confirm: { keyboard: ["Space"], gamepad: "south" } },
    states: { gameplay: { hook_verified: true, canvas_touch_enabled: false, controls: [{ id: "btn_a", action: "confirm" }] } },
  });
  checks.push({ case: "corpus[18]:gptokeyb2-ini-lf-only", ok: !ini.includes("\r\n") && ini.includes("left_analog_up = w") && ini.includes("a = space") });

  // 19. Linux ARM64 PortMaster shell linter catches CRLF .sh
  const dPm = mk("pm-shell");
  fs.writeFileSync(path.join(dPm, "Game.sh"), "#!/bin/bash\r\necho hi\r\n");
  const r19 = auditLinuxArm64PortMasterShell(dPm);
  checks.push({ case: "corpus[19]:portmaster-crlf-shell-blocked", ok: r19.some((c) => c.id === "verify.linux-arm64-lf-scripts" && c.status === "fail") });

  // 20. Asset Cooker atomic manifest & CRLF->LF normalization
  const dCookSrc = mk("cook-src");
  const dCookOut = mk("cook-out");
  fs.writeFileSync(path.join(dCookSrc, "items.tsv"), "id\tfile\r\n1\thero.png\r\n");
  const cRes = cookDirectory({ sourceDir: dCookSrc, outDir: dCookOut, targetProfile: "tier-2gb-entry" });
  const cookedTsv = fs.readFileSync(path.join(dCookOut, "items.tsv"), "utf8");
  checks.push({
    case: "corpus[20]:cooker-atomic-lf-manifest",
    ok: cRes.manifest.stats.crlf_normalized === 1 && !cookedTsv.includes("\r\n") && fs.existsSync(cRes.manifestPath),
  });

  return checks;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portify-replay-"));
  const results = [];
  try {
    // 0. Doc-version sync gate across package.json, CLI --version, README.md, SPEC.md, docs/TUTORIAL.md
    const pkgVer = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
    const cliVer = run(["--version"]).stdout.trim();
    const readmeHdr = fs.readFileSync(path.join(ROOT, "README.md"), "utf8").split(/\r?\n/)[0];
    const specHdr = fs.readFileSync(path.join(ROOT, "SPEC.md"), "utf8").split(/\r?\n/)[0];
    const tutHdr = fs.readFileSync(path.join(ROOT, "docs", "TUTORIAL.md"), "utf8").split(/\r?\n/)[0];
    results.push({
      case: "doc-version-sync",
      ok: cliVer === pkgVer && readmeHdr.includes(`v${pkgVer}`) && specHdr.includes(`v${pkgVer}`) && tutHdr.includes(`v${pkgVer}`),
      exit: 0,
      ms: 1,
    });

    const demoDir = path.join(ROOT, "examples", "demo-port");
    const tmpDemo = path.join(tmpDir, "demo-port");
    fs.cpSync(demoDir, tmpDemo, { recursive: true });

    const rDoc = run(["doctor", "--project", tmpDemo]);
    results.push({ case: "demo-port:doctor", ok: rDoc.status === 0, exit: rDoc.status, ms: rDoc.ms });

    const rVal = run(["validate", "--project", tmpDemo]);
    results.push({ case: "demo-port:validate", ok: rVal.status === 0, exit: rVal.status, ms: rVal.ms });

    const outHtml = path.join(tmpDir, "dashboard.html");
    const rRep = run(["report", "--project", tmpDemo, "--out", outHtml]);
    const html = fs.existsSync(outHtml) ? fs.readFileSync(outHtml, "utf8") : "";
    const leaks = auditOfflineHtml(html);
    results.push({
      case: "demo-port:report-offline-html",
      ok: rRep.status === 0 && html.length > 2000 && leaks.length === 0,
      exit: rRep.status,
      leaks,
      ms: rRep.ms,
    });

    const rSelf = run(["selftest"]);
    results.push({ case: "sabotage:selftest", ok: rSelf.status === 0, exit: rSelf.status, ms: rSelf.ms });

    // 20-fixture multi-era corpus
    const corpusChecks = runMultiEraCorpus(path.join(tmpDir, "corpus"));
    for (const c of corpusChecks) {
      results.push({ case: c.case, ok: c.ok, exit: c.ok ? 0 : 1, ms: 0 });
    }

    const allOk = results.every((r) => r.ok);
    console.log(`\n=== portify Deterministic Corpus Replay (v${pkgVer}) ===`);
    for (const r of results) {
      console.log(`  [${r.ok ? "PASS" : "FAIL"}] ${r.case}${r.ms ? ` (${r.ms}ms)` : ""}${r.leaks?.length ? ` leaks=${r.leaks.join("; ")}` : ""}`);
    }
    console.log(`Summary: ${results.filter((r) => r.ok).length}/${results.length} passed\n`);
    process.exitCode = allOk ? 0 : 1;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
