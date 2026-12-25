/** `portify selftest` */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { inspectElfFile, auditElfDependencyClosure, inspectPeDetails } from "../lib/archive-elf.mjs";
import { parsePortifyTraceLog, parseForegroundPackage } from "../lib/adb.mjs";
import { evaluatePublishStaging } from "../lib/publish-check.mjs";
import { decodePng, encodePng, frameStats, frameDiffRatio, classifyFrame, blockGridParity } from "../lib/visual.mjs";
import { MATRIX_GATES, createDefaultMatrix, recomputePlayableOk, annotateMatrixStaleness, parseHealthLog, evaluateHealthSamples, parseStubDebt } from "../lib/matrix.mjs";
import { measureEncodedBytes, checkPairedTagOrder } from "../lib/localization.mjs";
import { evaluateLocalizationGate } from "../lib/loc-gate.mjs";
import { inspectGameMakerArchive, detectPsPkg, isPsLicenseName } from "../lib/probes.mjs";
import { auditShaderDir } from "../lib/tooling.mjs";
import { normalizeCrlfBuffer } from "../templates/cooker/cook-manifest.mjs";
import { VERSION, PORTIFY_ROOT } from "./_shared.mjs";
import { loadPathRegistry, validatePathRegistry, validateMaturityClaims, checkPathConsistency, familyIds, modifierIds, codeOriginVerdict } from "../lib/paths.mjs";
import { blockersFromChecks, validateBlockers, deriveFeasibility, rankPaths, normalizeFeasibility } from "../lib/frontier.mjs";
import { defaultBudget, governExperiment, verifyLedger, entryHash } from "../lib/frontier-ledger.mjs";
import { addOracle, lockOracle, runOracle, verifyOracleIntegrity, loadOracles, getOracle, confirmationGate } from "../lib/oracle.mjs";
import { defaultSandboxPolicy, validateSandboxPolicy } from "../lib/sandbox.mjs";
import { detectBackend, buildSandboxCommand } from "../lib/sandbox-backend.mjs";
import { runEscapeTest, gateStatus, policyHash } from "../lib/sandbox-escape.mjs";
import { initVerifier, loadVerifier, signVerdict, verifyVerdictSignature } from "../lib/verifier.mjs";
import { lintClaims, lintTemplateClaims } from "../lib/claims.mjs";
import { detectGateBypass } from "../lib/behavior.mjs";
import { validateScenario } from "../lib/scenario.mjs";
import { validateCalibrationEntry, validateCalibrationEntries } from "../lib/soc-calibration.mjs";
import { inspectPeImports } from "../lib/pe-probe.mjs";
import { promotionCandidates, applyPromotion } from "../lib/promote.mjs";
import { addMemoryEntry, searchMemory, validateMemoryEntry } from "../lib/memory.mjs";
import { validateBifrostDeviceReport, summarizeBifrostReport } from "../lib/bifrost-report.mjs";
import { assessEvidenceBundle, hashArtifact } from "../lib/evidence.mjs";
import { loadToolRegistry, validateToolRegistry, resolveToolCapability } from "../lib/tool-registry.mjs";
import { validatePilotLedger, validateRegistryPilotEvidence } from "../lib/pilot-evidence.mjs";
import { loadClassProfiles, validateClassProfiles, inspectN64Target } from "../lib/class-profiles.mjs";
import { inspectZipIndex } from "../lib/container-index.mjs";
import { classifyCrashLog } from "../lib/crash-classify.mjs";

/**
 * Sabotage Selftest Suite (`portify selftest`, v1.0.0 — 16 deterministic sabotage gates):
 * Deliberately constructs broken builds, frames, ELF binaries, logs, and contracts and proves every gate catches them.
 */
export function cmdSelftest() {
  const results = [];
  const makeSolid = (w, h, r, g, b) => {
    const buf = Buffer.alloc(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      buf[i * 4] = r;
      buf[i * 4 + 1] = g;
      buf[i * 4 + 2] = b;
      buf[i * 4 + 3] = 255;
    }
    return decodePng(encodePng(w, h, buf));
  };
  const makeRichScene = (w, h, shift = 0) => {
    const buf = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        buf[i] = (x * 5 + shift) & 255;
        buf[i + 1] = (y * 7 + shift) & 255;
        buf[i + 2] = ((x ^ y) * 3) & 255;
        buf[i + 3] = 255;
      }
    }
    return decodePng(encodePng(w, h, buf));
  };

  // 1. Sabotage: solid black screen -> MUST FAIL
  const blackCls = classifyFrame(frameStats(makeSolid(160, 90, 0, 0, 0)), { id: "sabotage-black" });
  results.push({ id: "sabotage.black-screen", pass: blackCls.outcome === "fail", detail: blackCls.reason });

  // 2. Sabotage: solid white screen (Sol Trigger TEXENV) -> MUST FAIL
  const whiteCls = classifyFrame(frameStats(makeSolid(160, 90, 255, 255, 255)), { id: "sabotage-white" });
  results.push({ id: "sabotage.white-screen", pass: whiteCls.outcome === "fail", detail: whiteCls.reason });

  // 3. Control: static rich menu with identical prev frame & expects_motion=false -> MUST PASS
  const menuA = makeRichScene(160, 90, 0);
  const menuDiff = frameDiffRatio(menuA, menuA);
  const menuCls = classifyFrame(frameStats(menuA), { id: "static-menu", expects_motion: false }, menuDiff);
  results.push({ id: "control.static-menu-not-frozen", pass: menuCls.outcome === "pass", detail: menuCls.reason });

  // 4. Sabotage: frozen motion-expected frame -> MUST FAIL
  const frozenCls = classifyFrame(frameStats(menuA), { id: "battle-motion", expects_motion: true }, menuDiff);
  results.push({ id: "sabotage.frozen-motion", pass: frozenCls.outcome === "fail", detail: frozenCls.reason });

  // 5. Sabotage: silent audio heartbeat (0 XRuns, audio_peak=0) -> MUST FAIL AUDIO
  const silentSamples = parseHealthLog(
    "PortifyHealth: run=r1 frame=100 draws=40 present_err=0 audio_frames=48000 audio_peak=0.0 xrun=0\n" +
      "PortifyHealth: run=r1 frame=160 draws=42 present_err=0 audio_frames=96000 audio_peak=0.0 xrun=0\n"
  );
  const silentEval = evaluateHealthSamples(silentSamples, { expectsAudio: true });
  results.push({
    id: "sabotage.silent-audio",
    pass: silentEval.gateUpdates.AUDIO?.status === "fail",
    detail: silentEval.gateUpdates.AUDIO?.reason || "missed silent audio",
  });

  // 6. Sabotage: multi-run logcat where Run 2 is frozen at frame=60 after Run 1 at frame=10 -> MUST FAIL (no cross-run 60-10=50 false pass!)
  const multiRunSamples = parseHealthLog(
    "PortifyHealth: run=old1 frame=10 draws=20 present_err=0 audio_frames=1000 audio_peak=0.4 xrun=0\n" +
      "PortifyHealth: run=new2 frame=60 draws=20 present_err=0 audio_frames=2000 audio_peak=0.4 xrun=0\n" +
      "PortifyHealth: run=new2 frame=60 draws=20 present_err=0 audio_frames=2000 audio_peak=0.4 xrun=0\n"
  );
  const multiRunEval = evaluateHealthSamples(multiRunSamples, { expectsAudio: true });
  results.push({
    id: "sabotage.multi-run-frozen-thread",
    pass: multiRunEval.gateUpdates.BOOT?.status === "fail",
    detail: multiRunEval.gateUpdates.BOOT?.reason || "failed to isolate frozen latest run",
  });

  // 7. Sabotage: skipped video (video_frames=0 when expectsVideo=true) -> MUST FAIL VIDEO
  const videoSamples = parseHealthLog(
    "PortifyHealth: run=r1 frame=100 draws=40 present_err=0 audio_frames=48000 audio_peak=0.3 xrun=0 video_frames=0\n" +
      "PortifyHealth: run=r1 frame=160 draws=42 present_err=0 audio_frames=96000 audio_peak=0.3 xrun=0 video_frames=0\n"
  );
  const videoEval = evaluateHealthSamples(videoSamples, { expectsAudio: true, expectsVideo: true });
  results.push({
    id: "sabotage.skipped-video",
    pass: videoEval.gateUpdates.VIDEO?.status === "fail",
    detail: videoEval.gateUpdates.VIDEO?.reason || "missed skipped video",
  });

  // 8. Sabotage: single white corrupted block in 16x9 parity -> MUST FAIL PARITY
  const refScene = makeRichScene(160, 90, 0);
  const brokenBuf = Buffer.from(refScene.px);
  for (let y = 10; y < 25; y++) {
    for (let x = 10; x < 30; x++) {
      const i = (y * 160 + x) * 4;
      brokenBuf[i] = 255;
      brokenBuf[i + 1] = 255;
      brokenBuf[i + 2] = 255;
    }
  }
  const portScene = decodePng(encodePng(160, 90, brokenBuf));
  const parityRes = blockGridParity(refScene, portScene, { gridCols: 16, gridRows: 9 });
  results.push({
    id: "sabotage.single-block-corruption",
    pass: !parityRes.passed,
    detail: `mean_ssim=${parityRes.mean_ssim}, worst_block=${parityRes.worst_block.ssim}`,
  });

  // 9. Sabotage: uncropped 20:9 phone screencap vs 16:9 console reference -> MUST FAIL aspect_mismatch (never top-left crop!)
  const widePort = makeRichScene(200, 90, 0); // 20:9 vs 16:9 (160x90)
  const aspectRes = blockGridParity(refScene, widePort);
  results.push({
    id: "sabotage.aspect-ratio-top-left-crop-blocked",
    pass: !aspectRes.passed && aspectRes.aspect_mismatch === true,
    detail: aspectRes.error || "missed aspect mismatch",
  });

  // 10. Control: 2x higher-resolution 16:9 frame (320x180) with pillarbox bars + autoCropBars -> MUST PASS resampled parity!
  const hiW = 400;
  const hiH = 180; // 20:9 frame with 40px black pillarboxes left/right around 320x180 16:9 scene
  const hiBuf = Buffer.alloc(hiW * hiH * 4);
  for (let y = 0; y < hiH; y++) {
    for (let x = 0; x < hiW; x++) {
      const idx = (y * hiW + x) * 4;
      if (x >= 40 && x < 360) {
        const rx = (x - 40) >> 1;
        const ry = y >> 1;
        const sIdx = (ry * 160 + rx) * 4;
        hiBuf[idx] = refScene.px[sIdx];
        hiBuf[idx + 1] = refScene.px[sIdx + 1];
        hiBuf[idx + 2] = refScene.px[sIdx + 2];
      }
      hiBuf[idx + 3] = 255;
    }
  }
  const hiImg = decodePng(encodePng(hiW, hiH, hiBuf));
  const resampledParity = blockGridParity(refScene, hiImg, { autoCropBars: true });
  results.push({
    id: "control.cross-res-pillarbox-resampled-parity",
    pass: resampledParity.passed && resampledParity.resampled === true,
    detail: `compared=${resampledParity.dimensions.compared}, mean_ssim=${resampledParity.mean_ssim}`,
  });

  // 11. Sabotage: Stub Debt Ledger captures silent HLE stubs
  const debt = parseStubDebt("PortifyStub: fn=__sceSasConcatenateATRAC3 count=14\nPortifyFallback: addr=0x08F30010 count=420\n");
  results.push({
    id: "sabotage.stub-debt-captured",
    pass: debt.total_stub_calls === 14 && debt.total_fallback_calls === 420,
    detail: `stubs=${debt.total_stub_calls}, fallbacks=${debt.total_fallback_calls}`,
  });

  // 12. Sabotage: WebView Chromium console PortifyTrace parsed cleanly without trailing quote corruption
  const parsedTrace = parsePortifyTraceLog(
    '12-16 12:00:00.100  1234  1234 I chromium: [INFO:CONSOLE(30)] "PortifyTrace: v=1 src=game run=rpg1 seq=1 op=push state=gameplay symbol=Scene_Map", source: https://appassets.portify.local/shim.js (30)'
  );
  results.push({
    id: "control.webview-chromium-trace-parsed",
    pass: parsedTrace.gameStates.has("gameplay") && parsedTrace.gameSymbols.has("Scene_Map"),
    detail: `states=[${[...parsedTrace.gameStates]}], symbols=[${[...parsedTrace.gameSymbols]}]`,
  });

  // 13. Sabotage: UTF-16LE max_bytes catches 2x byte expansion that UTF-8 byteLength missed
  const utf16Bytes = measureEncodedBytes("HelloWorld", "utf-16le", true); // 10*2 + 2 = 22 bytes (vs 10 in UTF-8)
  results.push({
    id: "sabotage.utf16le-byte-budget",
    pass: utf16Bytes === 22,
    detail: `utf16le_null_terminated_bytes=${utf16Bytes} (vs 10 utf8)`,
  });

  // 14. Sabotage: CLI cannot grant PLAYABLE_OK without human_signoff
  const m = createDefaultMatrix("sabotage-game", "abc1234");
  for (const g of MATRIX_GATES) m.gates[g] = { status: "pass", reason: "ok", repo_commit: "abc1234" };
  results.push({
    id: "sabotage.no-auto-playable-ok",
    pass: recomputePlayableOk(m) === false,
    detail: "PLAYABLE_OK remains false without human_signoff.approved=true",
  });

  // 15. Sabotage: Stale commit revokes PLAYABLE_OK even after human_signoff
  m.human_signoff = { approved: true, reviewer: "QA", repo_commit: "abc1234" };
  const staleMatrix = annotateMatrixStaleness(m, (c) => c !== "def5678");
  results.push({
    id: "sabotage.stale-commit-revokes-playable-ok",
    pass: staleMatrix.playable_ok === false && staleMatrix.human_signoff.stale === true,
    detail: "PLAYABLE_OK revoked automatically when code moves past signed-off commit",
  });

  // 16. Sabotage: Pure-Node ELF64 inspector catches 4 KB alignment + DT_TEXTREL
  const tmpElf = path.join(os.tmpdir(), `portify-selftest-${process.pid}.so`);
  try {
    const elfBuf = Buffer.alloc(256);
    elfBuf.write("\x7fELF", 0, "binary");
    elfBuf[4] = 2; // 64-bit
    elfBuf[5] = 1; // little-endian
    elfBuf[6] = 1;
    elfBuf.writeUInt16LE(183, 18); // EM_AARCH64
    elfBuf.writeBigUInt64LE(64n, 32); // e_phoff = 64
    elfBuf.writeUInt16LE(56, 54); // e_phentsize = 56
    elfBuf.writeUInt16LE(2, 56); // e_phnum = 2 (PT_LOAD + PT_DYNAMIC)
    // Phdr 0: PT_LOAD with 4 KB (0x1000) alignment
    elfBuf.writeUInt32LE(1, 64); // PT_LOAD
    elfBuf.writeBigUInt64LE(0x1000n, 64 + 48); // p_align = 4096 (< 16384!)
    // Phdr 1: PT_DYNAMIC pointing to offset 192 with DT_TEXTREL (tag 22)
    elfBuf.writeUInt32LE(2, 120); // PT_DYNAMIC
    elfBuf.writeBigUInt64LE(192n, 120 + 8); // p_offset
    elfBuf.writeBigUInt64LE(32n, 120 + 32); // p_filesz
    elfBuf.writeBigInt64LE(22n, 192); // DT_TEXTREL = 22
    fs.writeFileSync(tmpElf, elfBuf);
    const elfRes = inspectElfFile(tmpElf);
    results.push({
      id: "sabotage.elf64-4kb-and-textrel",
      pass: elfRes.valid && elfRes.aligned16Kb === false && elfRes.hasTextrel === true,
      detail: `aligned16Kb=${elfRes.aligned16Kb} (0x${elfRes.minLoadAlign.toString(16)}), hasTextrel=${elfRes.hasTextrel}`,
    });
  } finally {
    fs.rmSync(tmpElf, { force: true });
  }

  // 17. Sabotage: ELF64 DT_NEEDED missing dep + versioned SONAME (.so.1) + host libEGL.so poisoning -> MUST FAIL
  const tmpDepDir = fs.mkdtempSync(path.join(os.tmpdir(), "portify-elfdep-"));
  try {
    const dynStr = Buffer.from("\0libc++_shared.so\0libfmod.so.13\0libc.so\0", "ascii");
    const elfDep = Buffer.alloc(512);
    elfDep.write("\x7fELF", 0, "binary");
    elfDep[4] = 2;
    elfDep[5] = 1;
    elfDep[6] = 1;
    elfDep.writeUInt16LE(183, 18); // EM_AARCH64
    elfDep.writeBigUInt64LE(64n, 32); // e_phoff
    elfDep.writeUInt16LE(56, 54);
    elfDep.writeUInt16LE(2, 56);
    // Phdr 0: PT_LOAD covering [0..512) at vaddr 0 with 16KB align
    elfDep.writeUInt32LE(1, 64);
    elfDep.writeBigUInt64LE(0n, 64 + 8);
    elfDep.writeBigUInt64LE(0n, 64 + 16);
    elfDep.writeBigUInt64LE(512n, 64 + 32);
    elfDep.writeBigUInt64LE(0x4000n, 64 + 48);
    // Phdr 1: PT_DYNAMIC at offset 192
    elfDep.writeUInt32LE(2, 120);
    elfDep.writeBigUInt64LE(192n, 120 + 8);
    elfDep.writeBigUInt64LE(128n, 120 + 32);
    // Dynstr at offset 384
    dynStr.copy(elfDep, 384);
    let dp = 192;
    const writeDyn = (tag, val) => {
      elfDep.writeBigInt64LE(BigInt(tag), dp);
      elfDep.writeBigUInt64LE(BigInt(val), dp + 8);
      dp += 16;
    };
    writeDyn(5, 384); // DT_STRTAB
    writeDyn(10, dynStr.length); // DT_STRSZ
    writeDyn(1, dynStr.indexOf("libc++_shared.so")); // DT_NEEDED -> libc++_shared.so
    writeDyn(1, dynStr.indexOf("libfmod.so.13")); // DT_NEEDED -> libfmod.so.13
    writeDyn(1, dynStr.indexOf("libc.so")); // DT_NEEDED -> libc.so
    writeDyn(0, 0);

    const gameSo = path.join(tmpDepDir, "libgame.so");
    const poisonSo = path.join(tmpDepDir, "libEGL.so");
    fs.writeFileSync(gameSo, elfDep);
    fs.writeFileSync(poisonSo, elfDep);
    const depAudit = auditElfDependencyClosure([gameSo, poisonSo], "android-arm64");
    results.push({
      id: "sabotage.elf-dt-needed-and-poison",
      pass:
        depAudit.missingDeps.some((d) => d.needed === "libc++_shared.so") &&
        depAudit.versionedSonames.some((d) => d.needed === "libfmod.so.13") &&
        depAudit.poisonedLibs.some((p) => p.file === "libEGL.so"),
      detail: `missing=${depAudit.missingDeps.length}, versioned=${depAudit.versionedSonames.length}, poisoned=${depAudit.poisonedLibs.length}`,
    });
  } finally {
    fs.rmSync(tmpDepDir, { recursive: true, force: true });
  }

  // 18. Sabotage: Windows PE with SteamStub `.bind` DRM section -> MUST DETECT DRM
  const tmpPe = path.join(os.tmpdir(), `portify-pe-drm-${process.pid}.exe`);
  try {
    const peBuf = Buffer.alloc(512);
    peBuf.write("MZ", 0, "ascii");
    peBuf.writeUInt32LE(0x80, 60); // e_lfanew = 0x80
    peBuf.write("PE\0\0", 0x80, "ascii");
    peBuf.writeUInt16LE(0x8664, 0x80 + 4); // x64
    peBuf.writeUInt16LE(2, 0x80 + 6); // 2 sections
    peBuf.writeUInt16LE(0, 0x80 + 20); // optHeaderSize = 0
    peBuf.write(".text\0\0\0", 0x80 + 24, "ascii");
    peBuf.write(".bind\0\0\0", 0x80 + 24 + 40, "ascii");
    fs.writeFileSync(tmpPe, peBuf);
    const peDet = inspectPeDetails(tmpPe);
    results.push({
      id: "sabotage.pe-steamstub-drm",
      pass: Boolean(peDet && peDet.drmMarkers.some((m) => m.includes("SteamStub"))),
      detail: peDet ? `sections=[${peDet.sections.join(",")}], drm=[${peDet.drmMarkers.join(",")}]` : "parse failed",
    });
  } finally {
    fs.rmSync(tmpPe, { force: true });
  }

  // 19. Sabotage: GameMaker YYC (empty CODE chunk) vs VM (populated CODE chunk) disambiguation
  const tmpGm = path.join(os.tmpdir(), `portify-gm-yyc-${process.pid}.win`);
  try {
    const gmBuf = Buffer.alloc(64);
    gmBuf.write("FORM", 0, "ascii");
    gmBuf.writeUInt32LE(40, 4);
    gmBuf.write("GEN8", 8, "ascii");
    gmBuf.writeUInt32LE(8, 12);
    gmBuf[17] = 17; // bytecode version 17
    gmBuf.write("CODE", 24, "ascii");
    gmBuf.writeUInt32LE(4, 28);
    gmBuf.writeUInt32LE(0, 32); // 0 scripts -> YYC native AOT
    fs.writeFileSync(tmpGm, gmBuf);
    const gmRes = inspectGameMakerArchive(tmpGm);
    results.push({
      id: "sabotage.gamemaker-yyc-disambiguation",
      pass: Boolean(gmRes && gmRes.mode === "yyc" && gmRes.bytecodeVersion === 17),
      detail: gmRes ? `mode=${gmRes.mode}, bc=${gmRes.bytecodeVersion}` : "parse failed",
    });
  } finally {
    fs.rmSync(tmpGm, { force: true });
  }

  // 20. Sabotage: shader-audit catches missing fragment precision & gl_FragColor in #version 300 es
  const tmpShDir = fs.mkdtempSync(path.join(os.tmpdir(), "portify-shader-"));
  try {
    fs.writeFileSync(
      path.join(tmpShDir, "broken.frag"),
      "#version 300 es\nvoid main() { gl_FragColor = vec4(1.0); }\n",
      "utf8"
    );
    const shRes = auditShaderDir(tmpShDir, null);
    results.push({
      id: "sabotage.shader-audit-essl300",
      pass: !shRes.ok && shRes.findings.some((f) => f.rule === "missing-frag-precision") && shRes.findings.some((f) => f.rule === "essl300-gl-fragcolor"),
      detail: `findings=[${shRes.findings.map((f) => f.rule).join(",")}]`,
    });
  } finally {
    fs.rmSync(tmpShDir, { recursive: true, force: true });
  }

  // 21. Sabotage: ELF64 with p_align=16384 but incongruent p_vaddr/p_offset (mod 16KB) -> MUST FAIL
  const tmpIncong = path.join(os.tmpdir(), `portify-incong-${process.pid}.so`);
  try {
    const elfInc = Buffer.alloc(256);
    elfInc.write("\x7fELF", 0, "binary");
    elfInc[4] = 2;
    elfInc[5] = 1;
    elfInc[6] = 1;
    elfInc.writeUInt16LE(183, 18);
    elfInc.writeBigUInt64LE(64n, 32);
    elfInc.writeUInt16LE(56, 54);
    elfInc.writeUInt16LE(1, 56);
    elfInc.writeUInt32LE(1, 64); // PT_LOAD
    elfInc.writeBigUInt64LE(0x4000n, 64 + 8); // p_offset = 0x4000
    elfInc.writeBigUInt64LE(0x5000n, 64 + 16); // p_vaddr = 0x5000 (incongruent mod 16KB!)
    elfInc.writeBigUInt64LE(0x4000n, 64 + 48); // p_align = 16384
    fs.writeFileSync(tmpIncong, elfInc);
    const incRes = inspectElfFile(tmpIncong);
    results.push({
      id: "sabotage.elf64-16kb-congruence",
      pass: incRes.valid && incRes.congruent16Kb === false && incRes.aligned16Kb === false,
      detail: `congruent16Kb=${incRes.congruent16Kb}, aligned16Kb=${incRes.aligned16Kb}`,
    });
  } finally {
    fs.rmSync(tmpIncong, { force: true });
  }

  // 22. Control: Lossless CRLF normalizer preserves Shift-JIS bytes without UTF-8 U+FFFD corruption
  const sjisRaw = Buffer.from([0x54, 0x3d, 0x96, 0x60, 0x8c, 0xaf, 0x0d, 0x0a]);
  const sjisNorm = normalizeCrlfBuffer(sjisRaw);
  results.push({
    id: "control.cooker-lossless-sjis-crlf",
    pass: sjisNorm.changed && sjisNorm.buffer.equals(Buffer.from([0x54, 0x3d, 0x96, 0x60, 0x8c, 0xaf, 0x0a])),
    detail: `preserved Shift-JIS bytes cleanly (${sjisNorm.buffer.length}B)`,
  });

  // 23. Control: path registry is structurally valid (13 families + 1 modifier)
  const registry = loadPathRegistry(PORTIFY_ROOT);
  const registryErrors = validatePathRegistry(registry);
  results.push({
    id: "control.path-registry-valid",
    pass: registryErrors.length === 0 && familyIds(registry).length === 13 && modifierIds(registry).join(",") === "pivot-delta",
    detail: registryErrors.length ? registryErrors.join("; ") : `${familyIds(registry).length} families + ${modifierIds(registry).length} modifier`,
  });

  // 24. Sabotage: registry/docs/schema drift MUST be caught (stale "six paths" era)
  const driftErrors = checkPathConsistency(PORTIFY_ROOT, registry);
  const sabotaged = JSON.parse(JSON.stringify(registry));
  sabotaged.paths.push({ ...sabotaged.paths[0] });
  const sabotageCaught = validatePathRegistry(sabotaged).some((e) => e.includes("duplicate path id"));
  results.push({
    id: "sabotage.path-registry-drift",
    pass: driftErrors.length === 0 && sabotageCaught,
    detail: driftErrors.length ? driftErrors.join("; ") : "docs, schema enums, and generated table agree with registry; duplicate id caught",
  });

  // 25. Sabotage: BLOCKED_PROVEN without a typed proof MUST be rejected
  const unproven = [{
    id: "B-001", claim: "cannot run", assumed_because: "guess", evidence_level: "assumed",
    resolution_known: false, status: "BLOCKED_PROVEN", signature: "guess",
    flipped_assumptions: [], proof: null, budget_ref: "default",
  }];
  const provenDrm = blockersFromChecks([
    { id: "doctor.drm-encrypted-binary", status: "fail", message: "SteamStub .bind DRM detected" },
  ]);
  results.push({
    id: "sabotage.blocked-proven-without-proof",
    pass:
      validateBlockers(unproven).some((e) => e.includes("requires a typed proof")) &&
      validateBlockers(provenDrm).length === 0 &&
      provenDrm[0].status === "BLOCKED_PROVEN" &&
      provenDrm[0].proof.type === "legal" &&
      deriveFeasibility(provenDrm) === "blocked_proven",
    detail: `unproven rejected; DRM blocker proven legal; legacy infeasible reads as ${normalizeFeasibility("infeasible").feasibility}/${normalizeFeasibility("infeasible").proof}`,
  });

  // 26. Control: unknown-route blocker is FRONTIER, known-resolution stays conditional, rank closes DRM routes
  const frontierBlockers = blockersFromChecks([
    { id: "doctor.code-origin", status: "fail", message: "binary_only with no known route on selected path" },
  ]);
  const rankedDrm = rankPaths(registry, {
    sourcePlatform: "windows-x64", targetPlatform: "android-arm64",
    codeOrigin: "binary_only", hasDrm: true,
  });
  const compat = rankedDrm.find((r) => r.path === "compat-layer");
  results.push({
    id: "control.frontier-status-and-rank",
    pass:
      frontierBlockers[0].status === "FRONTIER" &&
      deriveFeasibility(frontierBlockers, { conditional: true }) === "conditional" &&
      deriveFeasibility([{ ...frontierBlockers[0], resolution_known: false }]) === "frontier" &&
      compat.alive === false &&
      compat.blocked_by.includes("drm-present") &&
      rankedDrm[0].alive === true,
    detail: `frontier derivation ok; compat-layer closed by drm-present; top living path ${rankedDrm.find((r) => r.alive)?.path}`,
  });

  // 27. Sabotage: L3 experiment while the sandbox gate has not passed MUST be rejected
  const frontierState = {
    blockers: [{ id: "B-001", claim: "x", assumed_because: "y", evidence_level: "inferred", resolution_known: false, status: "FRONTIER", signature: "x", flipped_assumptions: [], proof: null, budget_ref: "default" }],
    budget: defaultBudget(),
    entries: [],
  };
  const l3 = governExperiment(frontierState, {
    blocker: "B-001", hypothesis: "forge a lifter", flips: "A-01", level: "L3",
    predicted_outcome: "tool builds", oracle: "O-selftest",
  });
  const noPrediction = governExperiment(frontierState, {
    blocker: "B-001", hypothesis: "probe", flips: "A-01", level: "L0", oracle: "O-selftest",
  });
  results.push({
    id: "sabotage.frontier-l3-locked",
    pass: !l3.ok && l3.errors.some((e) => e.includes("locked")) && !noPrediction.ok,
    detail: `L3 rejected (${l3.errors[0]}); missing prediction rejected`,
  });

  // 28. Sabotage: editing an old ledger line MUST break the hash chain
  const e1 = { seq: 1, prev: "", blocker: "B-001", hypothesis: "h", flips: "A-01", level: "L0", predicted_outcome: "p", oracle: "O", result: "planned" };
  e1.hash = entryHash(e1);
  const e2 = { seq: 2, prev: e1.hash, blocker: "B-001", hypothesis: "h", flips: "A-01", level: "L0", predicted_outcome: "p", oracle: "O", result: "refuted", resolves: 1, observed: "no" };
  e2.hash = entryHash(e2);
  const tampered = [{ ...e1, hypothesis: "edited after the fact" }, e2];
  results.push({
    id: "sabotage.frontier-ledger-tamper",
    pass: verifyLedger([e1, e2]).length === 0 && verifyLedger(tampered).length > 0,
    detail: "clean chain verifies; edited history detected",
  });

  // 29. Sabotage: changing one byte of a locked oracle file MUST fail integrity
  const tmpOracleDir = fs.mkdtempSync(path.join(os.tmpdir(), "portify-oracle-"));
  try {
    fs.mkdirSync(path.join(tmpOracleDir, "frontier"), { recursive: true });
    fs.writeFileSync(path.join(tmpOracleDir, "ref.txt"), "PASS\n", "utf8");
    addOracle(tmpOracleDir, { id: "O-ref", kind: "file-contains", file: "ref.txt", pattern: "PASS", files: ["ref.txt"] });
    const unlockedRun = runOracle(tmpOracleDir, "O-ref");
    lockOracle(tmpOracleDir, "O-ref");
    const cleanRun = runOracle(tmpOracleDir, "O-ref");
    const gateBefore = confirmationGate(tmpOracleDir, { oracle: "O-ref", timestamp: new Date(Date.now() - 60000).toISOString() });
    fs.writeFileSync(path.join(tmpOracleDir, "ref.txt"), "PASS!\n", "utf8");
    const tampered = verifyOracleIntegrity(tmpOracleDir, getOracle(loadOracles(tmpOracleDir), "O-ref"));
    const tamperedRun = runOracle(tmpOracleDir, "O-ref");
    const redefine = addOracle(tmpOracleDir, { id: "O-ref", kind: "file-contains", file: "ref.txt", pattern: "PASS!", files: ["ref.txt"] });
    results.push({
      id: "sabotage.oracle-lock-tamper",
      pass:
        !unlockedRun.ok &&
        cleanRun.ok && cleanRun.verdict.result === "pass" &&
        gateBefore.ok &&
        tampered.length > 0 &&
        !tamperedRun.ok && tamperedRun.integrity_failed === true &&
        !redefine.ok,
      detail: "unlocked run refused; locked run passes; one-byte edit fails integrity; locked id cannot be redefined",
    });
  } finally {
    fs.rmSync(tmpOracleDir, { recursive: true, force: true });
  }

  // 30. Sabotage: sandbox policy with open egress or a fake gate MUST be rejected
  const openPolicy = { ...defaultSandboxPolicy(), network: { egress: "allow", dns: "deny" } };
  const fakeGate = { ...defaultSandboxPolicy(), sandbox_gate_passed: true, backend: "none" };
  results.push({
    id: "sabotage.sandbox-policy",
    pass:
      validateSandboxPolicy(defaultSandboxPolicy()).length === 0 &&
      validateSandboxPolicy(openPolicy).length > 0 &&
      validateSandboxPolicy(fakeGate).length > 0,
    detail: "default policy valid; open egress and gate-without-backend rejected",
  });

  // 31. Control: version strings stay in sync across package, CLI, and headers
  const pkgVersion = JSON.parse(fs.readFileSync(path.join(PORTIFY_ROOT, "package.json"), "utf8")).version;
  const headerFiles = ["README.md", "SPEC.md", "docs/TUTORIAL.md", "bin/portify.mjs"];
  const staleHeaders = headerFiles.filter((rel) => {
    const text = fs.readFileSync(path.join(PORTIFY_ROOT, rel), "utf8");
    return !text.includes(`v${VERSION}`);
  });
  const changelog = fs.readFileSync(path.join(PORTIFY_ROOT, "CHANGELOG.md"), "utf8");
  results.push({
    id: "control.version-sync",
    pass: pkgVersion === VERSION && staleHeaders.length === 0 && changelog.includes(`## ${VERSION}`),
    detail: `package=${pkgVersion} cli=${VERSION} stale headers=${staleHeaders.join(",") || "none"}`,
  });

  // 32. Sabotage: sandbox run without a backend or above the gate MUST refuse
  const noBackend = buildSandboxCommand({
    backendInfo: { backend: "none", reason: "no backend" },
    policy: defaultSandboxPolicy(),
    argv: ["node", "experiment.mjs"],
    projectDir: "/tmp/project",
    level: "L2",
  });
  const l3Locked = buildSandboxCommand({
    backendInfo: { backend: "linux-userns" },
    policy: defaultSandboxPolicy(),
    argv: ["node", "experiment.mjs"],
    projectDir: "/tmp/project",
    level: "L3",
  });
  const l2Built = buildSandboxCommand({
    backendInfo: { backend: "linux-userns" },
    policy: defaultSandboxPolicy(),
    argv: ["node", "experiment.mjs"],
    projectDir: "/tmp/project",
    level: "L2",
  });
  const macDetect = detectBackend({ platform: "darwin", env: {}, exec: () => { throw new Error("no"); } });
  const winNoDistro = detectBackend({
    platform: "win32",
    env: {},
    exec: () => "Ubuntu\r\n",
  });
  results.push({
    id: "sabotage.sandbox-backend-refusal",
    pass:
      !noBackend.ok &&
      !l3Locked.ok && l3Locked.errors.some((e) => e.includes("locked")) &&
      l2Built.ok && l2Built.args.includes("--net") &&
      macDetect.backend === "none" &&
      winNoDistro.backend === "none",
    detail: "no-backend and L3-without-gate refused; L2 command carries net namespace; macOS and missing-distro honestly none",
  });

  // 33. Sabotage: one escaped attempt MUST fail the gate; stale evidence MUST expire
  const tmpGateDir = fs.mkdtempSync(path.join(os.tmpdir(), "portify-gate-"));
  try {
    fs.mkdirSync(path.join(tmpGateDir, "frontier"), { recursive: true });
    const policy = defaultSandboxPolicy();
    const contained = runEscapeTest({
      projectDir: tmpGateDir,
      policy,
      backendInfo: { backend: "linux-bwrap" },
      runner: () => ({ ok: true, status: 0, stdout: "CONTAINED\n" }),
    });
    const gateOk = gateStatus({ projectDir: tmpGateDir, policy, backendInfo: { backend: "linux-bwrap" } });
    const changedPolicy = { ...policy, limits: { ...policy.limits, memory_mb: 4096 } };
    const gateStale = gateStatus({ projectDir: tmpGateDir, policy: changedPolicy, backendInfo: { backend: "linux-bwrap" } });
    const escaped = runEscapeTest({
      projectDir: tmpGateDir,
      policy,
      backendInfo: { backend: "linux-bwrap" },
      runner: ({ id }) => ({ ok: true, status: 0, stdout: id === "egress-ip" ? "ESCAPED\n" : "CONTAINED\n" }),
    });
    const gateFailed = gateStatus({ projectDir: tmpGateDir, policy, backendInfo: { backend: "linux-bwrap" } });
    results.push({
      id: "sabotage.sandbox-escape-gate",
      pass:
        contained.ok && contained.evidence.passed && gateOk.passed &&
        !gateStale.passed &&
        escaped.ok && !escaped.evidence.passed && !gateFailed.passed &&
        policyHash(policy) !== policyHash(changedPolicy),
      detail: "all-contained passes; policy change expires gate; one escape fails it",
    });
  } finally {
    fs.rmSync(tmpGateDir, { recursive: true, force: true });
  }

  // 34. Control: L3 governor unlock follows gate evidence state
  const l3WithGate = governExperiment(
    { ...frontierState, budget: { ...defaultBudget(), sandbox_gate_passed: true } },
    { blocker: "B-001", hypothesis: "forge a lifter", flips: "A-01", level: "L3", predicted_outcome: "tool builds", oracle: "O-selftest" }
  );
  results.push({
    id: "control.frontier-l3-unlock",
    pass: l3WithGate.ok,
    detail: "L3 accepted only with passed gate; rejected without it (sabotage.frontier-l3-locked)",
  });

  // 35. Sabotage: tampered or unsigned verdicts MUST fail signature checks;
  // a verifier key inside the workspace MUST be refused
  const tmpVerifierDir = fs.mkdtempSync(path.join(os.tmpdir(), "portify-verifier-"));
  try {
    const proj = path.join(tmpVerifierDir, "proj");
    fs.mkdirSync(path.join(proj, "frontier"), { recursive: true });
    const insideKey = initVerifier(proj, { keyDir: path.join(proj, "keys") });
    const init = initVerifier(proj, { keyDir: path.join(tmpVerifierDir, "keys") });
    const record = loadVerifier(proj);
    const verdict = { timestamp: new Date().toISOString(), oracle: "O-x", lock_hash: "abc", result: "pass", detail: "ok" };
    const signed = signVerdict(record, verdict);
    const validCheck = verifyVerdictSignature(record, signed);
    const tamperedCheck = verifyVerdictSignature(record, { ...signed, result: "fail" });
    const unsignedCheck = verifyVerdictSignature(record, verdict);
    results.push({
      id: "sabotage.verifier-signature",
      pass:
        !insideKey.ok &&
        init.ok &&
        validCheck.ok &&
        !tamperedCheck.ok &&
        !unsignedCheck.ok,
      detail: "key inside workspace refused; signed verdict verifies; tampered and unsigned rejected",
    });
  } finally {
    fs.rmSync(tmpVerifierDir, { recursive: true, force: true });
  }

  // 36. Sabotage: unsupported claims in project docs MUST be flagged;
  // negated claims must not be
  const tmpClaimsDir = fs.mkdtempSync(path.join(os.tmpdir(), "portify-claims-"));
  try {
    fs.writeFileSync(path.join(tmpClaimsDir, "NOTES.md"), "The port is fully playable and release-ready.\nIt is not playable on low-end devices yet.\n", "utf8");
    const lint = lintClaims(tmpClaimsDir);
    results.push({
      id: "sabotage.claims-lint",
      pass: lint.findings.length === 2 && lint.findings.every((f) => f.line === 1),
      detail: "playable + release-ready flagged without receipts; negated claim ignored",
    });
  } finally {
    fs.rmSync(tmpClaimsDir, { recursive: true, force: true });
  }

  // 37. Sabotage: a confirmed experiment without a passing locked-oracle
  // verdict MUST NOT become a promotion candidate
  const tmpPromoteDir = fs.mkdtempSync(path.join(os.tmpdir(), "portify-promote-"));
  try {
    fs.mkdirSync(path.join(tmpPromoteDir, "frontier"), { recursive: true });
    const planned = { seq: 1, timestamp: "2026-01-01T00:00:00.000Z", blocker: "B-001", hypothesis: "h", flips: "A-01", level: "L1", predicted_outcome: "p", oracle: "O-x", result: "planned" };
    const resolution = { seq: 2, timestamp: "2026-01-01T01:00:00.000Z", blocker: "B-001", hypothesis: "h", flips: "A-01", level: "L1", oracle: "O-x", result: "confirmed", resolves: 1, observed: "looks fine" };
    fs.writeFileSync(path.join(tmpPromoteDir, "frontier", "experiments.jsonl"), JSON.stringify(planned) + "\n" + JSON.stringify(resolution) + "\n", "utf8");
    fs.writeFileSync(path.join(tmpPromoteDir, "frontier", "blockers.json"), "[]\n", "utf8");
    fs.writeFileSync(path.join(tmpPromoteDir, "frontier", "budget.json"), JSON.stringify(defaultBudget(), null, 2) + "\n", "utf8");
    fs.writeFileSync(path.join(tmpPromoteDir, "frontier", "oracles.json"), JSON.stringify({ schema_version: "1.0", oracles: [{ id: "O-x", kind: "file-contains", locked: true, lock_hash: "abc" }] }, null, 2) + "\n", "utf8");
    const assessed = promotionCandidates(tmpPromoteDir);
    results.push({
      id: "sabotage.promote-candidate-eligibility",
      pass: assessed.candidates.length === 0 && assessed.ineligible.length === 1,
      detail: "confirmed without passing verdict is ineligible for promotion",
    });
  } finally {
    fs.rmSync(tmpPromoteDir, { recursive: true, force: true });
  }

  // 38. Sabotage: memory entries without provenance/approval MUST be rejected
  const tmpMemoryDir = fs.mkdtempSync(path.join(os.tmpdir(), "portify-memory-"));
  try {
    const noApproval = addMemoryEntry({
      path_family: "compat-layer",
      assumption_flipped: "A-01",
      resolution: "shim the missing service",
      provenance: { project: "game-a", experiment_seq: 3 },
    }, { dir: tmpMemoryDir });
    const approved = addMemoryEntry({
      path_family: "compat-layer",
      assumption_flipped: "A-01",
      resolution: "shim the missing service",
      provenance: { project: "game-a", experiment_seq: 3, approved_by: "owner" },
    }, { dir: tmpMemoryDir });
    const found = searchMemory({ query: "shim service", dir: tmpMemoryDir });
    results.push({
      id: "sabotage.memory-provenance",
      pass:
        !noApproval.ok &&
        approved.ok &&
        found.length === 1 &&
        validateMemoryEntry({ tier: "T3" }).length > 0,
      detail: "unapproved entry rejected; approved entry stored and searchable",
    });
  } finally {
    fs.rmSync(tmpMemoryDir, { recursive: true, force: true });
  }

  // 39. Sabotage: promotion without human approval MUST be refused
  const noApprovalPromotion = applyPromotion(os.tmpdir(), { experimentSeq: 1, to: "memory" });
  results.push({
    id: "sabotage.promote-requires-approval",
    pass: !noApprovalPromotion.ok && /approved-by/.test(noApprovalPromotion.errors[0]),
    detail: "promotion without --approved-by is refused before anything is read or written",
  });

  // 40-46. Performance gate (v3.6.0 phase 1: tests precede implementation).
  // Designed API: evaluateHealthSamples(samples, { perfBudget: { p99MsMax, minSamples, mode, notApplicableReason } })
  // emits a health.perf check and writes gateUpdates.PERF. Enforce is the default mode;
  // warn is explicit-only and never writes PERF. SOAK is never touched by the perf check.
  const perfBudget = { p99MsMax: 50, minSamples: 5 };
  const perfLog = (p99s, states = []) =>
    p99s
      .map(
        (p, i) =>
          `PortifyHealth: run=perf1 frame=${100 + i * 60} draws=40 present_err=0 audio_frames=${48000 * (i + 1)} audio_peak=0.3 xrun=0` +
          (p === null ? "" : ` frame_p99_ms=${p}`) +
          ` state=${states[i] || "gameplay"}`
      )
      .join("\n");
  const evalPerf = (log, budget = perfBudget) =>
    evaluateHealthSamples(parseHealthLog(log), { expectsAudio: false, perfBudget: budget });
  const perfCheck = (ev) => ev.checks.find((c) => c.id === "health.perf");

  // 40. Sabotage: 3 FPS port (median frame_p99_ms=333 vs 50 ms budget, default enforce) -> MUST FAIL PERF, SOAK untouched
  const slowEval = evalPerf(perfLog([333, 333, 333, 333, 333]));
  results.push({
    id: "sabotage.perf-333ms-over-budget",
    pass:
      perfCheck(slowEval)?.status === "fail" &&
      slowEval.gateUpdates.PERF?.status === "fail" &&
      /333/.test(perfCheck(slowEval)?.message || "") &&
      /50/.test(perfCheck(slowEval)?.message || "") &&
      slowEval.gateUpdates.SOAK === undefined,
    detail: perfCheck(slowEval)?.message || "health.perf check missing (perf gate not implemented)",
  });

  // 41. Control: p99 inside budget -> MUST PASS PERF, SOAK untouched
  const fastEval = evalPerf(perfLog([28, 30, 31, 29, 32]));
  results.push({
    id: "control.perf-within-budget",
    pass:
      perfCheck(fastEval)?.status === "pass" &&
      fastEval.gateUpdates.PERF?.status === "pass" &&
      fastEval.gateUpdates.SOAK === undefined,
    detail: perfCheck(fastEval)?.message || "health.perf check missing (perf gate not implemented)",
  });

  // 42. Sabotage: legacy log without frame_p99_ms telemetry -> MUST FAIL in default enforce mode;
  // explicit warn mode downgrades to warn and writes no PERF gate
  const noTelemetryEval = evalPerf(perfLog([null, null, null, null, null]));
  const warnEval = evalPerf(perfLog([333, 333, 333, 333, 333]), { ...perfBudget, mode: "warn" });
  results.push({
    id: "sabotage.perf-missing-telemetry-fails-closed",
    pass:
      perfCheck(noTelemetryEval)?.status === "fail" &&
      noTelemetryEval.gateUpdates.PERF?.status === "fail" &&
      perfCheck(warnEval)?.status === "warn" &&
      warnEval.gateUpdates.PERF === undefined,
    detail:
      perfCheck(noTelemetryEval)?.message ||
      "health.perf check missing (missing telemetry not gated)",
  });

  // 43. Sabotage: invalid frame_p99_ms values (non-numeric, zero) -> MUST FAIL as invalid, never silently pass
  const nanEval = evalPerf(perfLog(["abc", "abc", "abc", "abc", "abc"]));
  const zeroEval = evalPerf(perfLog([0, 0, 0, 0, 0]));
  results.push({
    id: "sabotage.perf-invalid-telemetry",
    pass:
      perfCheck(nanEval)?.status === "fail" &&
      nanEval.gateUpdates.PERF?.status === "fail" &&
      /invalid/i.test(perfCheck(nanEval)?.message || "") &&
      perfCheck(zeroEval)?.status === "fail" &&
      zeroEval.gateUpdates.PERF?.status === "fail" &&
      /invalid/i.test(perfCheck(zeroEval)?.message || ""),
    detail: perfCheck(nanEval)?.message || "health.perf check missing (invalid telemetry not gated)",
  });

  // 44. Control: one 400 ms outlier among five healthy heartbeats -> median passes, worst sample named;
  // loading-state samples are excluded from the median entirely
  const outlierEval = evalPerf(perfLog([30, 31, 29, 400, 30]));
  const loadingEval = evalPerf(
    perfLog([30, 31, 29, 30, 32, 900, 900, 900, 900, 900], [
      "gameplay", "gameplay", "gameplay", "gameplay", "gameplay",
      "loading", "loading", "loading", "loading", "loading",
    ])
  );
  results.push({
    id: "control.perf-median-outlier-and-loading-excluded",
    pass:
      perfCheck(outlierEval)?.status === "pass" &&
      outlierEval.gateUpdates.PERF?.status === "pass" &&
      /400/.test(perfCheck(outlierEval)?.message || "") &&
      perfCheck(loadingEval)?.status === "pass" &&
      loadingEval.gateUpdates.PERF?.status === "pass",
    detail: perfCheck(outlierEval)?.message || "health.perf check missing (perf gate not implemented)",
  });

  // 45. Sabotage: opt-out without a written reason is refused (blank reason and mode "off" are not opt-outs);
  // a written reason yields skip + PERF not_applicable quoting the reason
  const blankOptOutEval = evalPerf(perfLog([null, null, null, null, null]), { ...perfBudget, notApplicableReason: "   " });
  const offModeEval = evalPerf(perfLog([333, 333, 333, 333, 333]), { ...perfBudget, mode: "off" });
  const optOutReason = "Turn-based title; frame pacing is not a playability factor";
  const optOutEval = evalPerf(perfLog([null, null, null, null, null]), { ...perfBudget, notApplicableReason: optOutReason });
  results.push({
    id: "sabotage.perf-opt-out-requires-reason",
    pass:
      perfCheck(blankOptOutEval)?.status === "fail" &&
      perfCheck(offModeEval)?.status === "fail" &&
      offModeEval.gateUpdates.PERF?.status === "fail" &&
      perfCheck(optOutEval)?.status === "skip" &&
      optOutEval.gateUpdates.PERF?.status === "not_applicable" &&
      (optOutEval.gateUpdates.PERF?.reason || "").includes(optOutReason),
    detail: perfCheck(optOutEval)?.message || "health.perf check missing (opt-out not implemented)",
  });

  // 46. Sabotage: fewer heartbeats than minSamples -> MUST FAIL as insufficient in enforce mode;
  // a legacy 1.0 matrix without PERF can no longer be playable_ok, and PERF is a matrix gate
  const fewSamplesEval = evalPerf(perfLog([30, 31]));
  const legacyMatrix = {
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
  results.push({
    id: "sabotage.perf-insufficient-samples-and-legacy-matrix",
    pass:
      perfCheck(fewSamplesEval)?.status === "fail" &&
      fewSamplesEval.gateUpdates.PERF?.status === "fail" &&
      /insufficient/i.test(perfCheck(fewSamplesEval)?.message || "") &&
      MATRIX_GATES.includes("PERF") &&
      recomputePlayableOk(legacyMatrix) === false,
    detail:
      perfCheck(fewSamplesEval)?.message ||
      "health.perf check missing; legacy matrix without PERF must not be playable_ok",
  });

  // 47. Sabotage: encrypted PS Vita PKG without license -> BLOCKED_PROVEN
  // (missing_input); a misnamed .pkg header must not be claimed as a PKG
  const pkgHead = Buffer.alloc(0x100);
  pkgHead[0] = 0x7f;
  pkgHead.write("PKG", 1, "ascii");
  pkgHead.write("JP0507-PCSG00406_00-NDFFXXXXXXXXXXXX", 0x30, "ascii");
  const pkgDetected = detectPsPkg(pkgHead);
  const pkgBlockers = blockersFromChecks([
    { id: "doctor.ps-pkg-encrypted", status: "fail", message: "Encrypted PS Vita PKG, no license supplied" },
  ]);
  results.push({
    id: "sabotage.ps-pkg-encrypted-no-license",
    pass:
      pkgDetected?.platform === "ps-vita" &&
      pkgDetected?.titleId === "PCSG00406" &&
      detectPsPkg(Buffer.from("plain text")) === null &&
      isPsLicenseName("sce_sys/package/work.bin") === true &&
      isPsLicenseName("game.pkg") === false &&
      pkgBlockers[0]?.status === "BLOCKED_PROVEN" &&
      pkgBlockers[0]?.proof?.type === "missing_input" &&
      deriveFeasibility(pkgBlockers) === "blocked_proven",
    detail: `PKG title=${pkgDetected?.titleId}; blocker=${pkgBlockers[0]?.signature}/${pkgBlockers[0]?.proof?.type}`,
  });

  // 48. Sabotage: Bifrost report with unknown schema/kind, privacy field,
  // or stub advertising -> refused/flagged; honest report -> clean summary
  const bifrostBase = {
    schema_version: 1,
    kind: "bifrost-device-report",
    version: "1.5.1",
    gpu_name: "Mali-G57 MC2",
    vendor_id: "0x13b5",
    device_id: "0x90930010",
    driver_version_raw: "0x08001000",
    api_version: "1.1.177",
    native_extensions: ["VK_KHR_timeline_semaphore"],
    native_features: { textureCompressionBC: false, fillModeNonSolid: false, logicOp: false },
    formats: { bc7_optimal: "0xd401" },
    micro_tests: [],
    stock: { extension_count: 69, textureCompressionBC: false, fillModeNonSolid: false, logicOp: false },
    bifrost: { extension_count: 74, textureCompressionBC: true, fillModeNonSolid: false, logicOp: false },
  };
  const bifrostSummary = summarizeBifrostReport(bifrostBase);
  results.push({
    id: "sabotage.bifrost-report-honesty",
    pass:
      validateBifrostDeviceReport(bifrostBase).length === 0 &&
      validateBifrostDeviceReport({ ...bifrostBase, schema_version: 2 }).length > 0 &&
      validateBifrostDeviceReport({ ...bifrostBase, kind: "nope" }).length > 0 &&
      validateBifrostDeviceReport({ ...bifrostBase, device_serial: "X" }).length > 0 &&
      bifrostSummary.extension_delta === 5 &&
      bifrostSummary.stub_advertised.length === 0 &&
      summarizeBifrostReport({
        ...bifrostBase,
        bifrost: { ...bifrostBase.bifrost, logicOp: true },
      }).stub_advertised.includes("logic_op"),
    detail: `delta=${bifrostSummary.extension_delta}, caps=${bifrostSummary.capabilities.length}, stub flagging works`,
  });

  // 49. Sabotage: forged trust / incomplete negative claim -> T0;
  // hash-bound M1 with spot-check -> T1 only
  const evidenceTmp = fs.mkdtempSync(path.join(os.tmpdir(), "portify-selftest-evidence-"));
  try {
    const artifact = path.join(evidenceTmp, "artifact.txt");
    fs.writeFileSync(artifact, "marker\n", "utf8");
    const hashed = hashArtifact(artifact);
    const bundle = {
      schema_version: "1.0",
      subject: { kind: "file", name: "artifact.txt", sha256: hashed.sha256, size_bytes: hashed.size_bytes, format: "text" },
      producer: { tool_id: "fixture", tool_version: "1.0.0", mode: "M1", created_at: new Date().toISOString() },
      investigation: { question: "marker present?", status: "answered" },
      findings: [{ evidence_id: "ev_selftest", claim: "marker present", claim_type: "positive", confidence: "high", locations: ["artifact.txt"], spot_check: { kind: "file-contains", path: "artifact.txt", pattern: "marker" } }],
      completeness: { scope: "artifact.txt", included: ["artifact.txt"], excluded: [], complete: true },
      limitations: ["synthetic"], unknowns: ["runtime"],
    };
    const negative = structuredClone(bundle);
    negative.findings[0].claim_type = "negative";
    negative.completeness.complete = false;
    results.push({
      id: "sabotage.evidence-trust",
      pass:
        assessEvidenceBundle(bundle, { artifactPath: artifact }).trust_level === "T1" &&
        assessEvidenceBundle({ ...bundle, trust_level: "T2" }, { artifactPath: artifact }).trust_level === "T0" &&
        assessEvidenceBundle(negative, { artifactPath: artifact }).trust_level === "T0",
      detail: "forged trust and incomplete negative claim are T0; valid M1 caps at T1",
    });
  } finally {
    fs.rmSync(evidenceTmp, { recursive: true, force: true });
  }

  // 50. Sabotage: registry/class drift, forbidden capability, N64 ROM-only
  const toolRegistry = loadToolRegistry(PORTIFY_ROOT);
  const loose = structuredClone(toolRegistry);
  loose.tools[0].pin.version = "latest";
  let forbiddenRefused = false;
  try { resolveToolCapability(toolRegistry, "setup"); } catch { forbiddenRefused = true; }
  results.push({
    id: "sabotage.tool-registry-and-class-profiles",
    pass:
      validateToolRegistry(toolRegistry).length === 0 &&
      validateToolRegistry(loose).length > 0 &&
      forbiddenRefused &&
      validateClassProfiles(loadClassProfiles(PORTIFY_ROOT)).length === 0 &&
      inspectN64Target({}).ready_for_static_recomp === false,
    detail: "pinned registry validates, loose pin/forbidden capability refused, class profiles honest",
  });

  // 51. Sabotage: undeclared localization must not pass the shared gate,
  // and RPG Maker \c[14] must not read as an unclosed BBCode tag (v3.10.0)
  const locTmp = fs.mkdtempSync(path.join(os.tmpdir(), "portify-selftest-loc-"));
  try {
    const undeclared = evaluateLocalizationGate({ projectDir: locTmp, plan: { game_id: "x" }, portifyRoot: PORTIFY_ROOT });
    const translatedMissing = evaluateLocalizationGate({
      projectDir: locTmp,
      plan: { game_id: "x", localization: { mode: "translated", source_language: "ja", target_language: "id" } },
      portifyRoot: PORTIFY_ROOT,
    });
    results.push({
      id: "sabotage.localization-gate-enforcement",
      pass:
        undeclared.checks.find((c) => c.id === "loc.declaration")?.status === "warn" &&
        translatedMissing.checks.find((c) => c.id === "loc.deterministic-rules")?.status === "fail" &&
        checkPairedTagOrder("\\c[14]Hello\\c[0]").ok === true &&
        checkPairedTagOrder("[b]Hello").ok === false,
      detail: "undeclared=INCOMPLETE warn, translated-without-file=fail, \\c[14] not a tag, broken BBCode still caught",
    });
  } finally {
    fs.rmSync(locTmp, { recursive: true, force: true });
  }

  // 52. Sabotage: foreground parser must not call unknown output safe,
  // and publish staging must reject original localization text (v3.10.0)
  const pubTmp = fs.mkdtempSync(path.join(os.tmpdir(), "portify-selftest-publish-"));
  try {
    fs.writeFileSync(path.join(pubTmp, "localization.json"),
      JSON.stringify({ entries: [{ id: "e1", source: "Original synthetic line", target: "Baris" }] }), "utf8");
    const staging = evaluatePublishStaging({ stagingDir: pubTmp, plan: { packaging: { requires_cooker: false } } });
    results.push({
      id: "sabotage.foreground-and-publish-staging",
      pass:
        parseForegroundPackage("mCurrentFocus=Window{a u0 com.example.other/.Main}") === "com.example.other" &&
        parseForegroundPackage("unrecognized OEM output") === null &&
        staging.checks.find((c) => c.id === "publish.original-text")?.status === "fail",
      detail: "foreground parsed, unknown=null (never safe), original text rejected from staging",
    });
  } finally {
    fs.rmSync(pubTmp, { recursive: true, force: true });
  }

  // 53. Sabotage: duplicate ZIP entry must fail container-index, and
  // engine crash patterns must classify (v3.10.1)
  const ciTmp = fs.mkdtempSync(path.join(os.tmpdir(), "portify-selftest-ci-"));
  try {
    const zipPath = path.join(ciTmp, "dup.apk");
    const mkEntry = (name, data) => {
      const n = Buffer.from(name, "utf8");
      const lh = Buffer.alloc(30);
      lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4);
      lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22);
      lh.writeUInt16LE(n.length, 26);
      return { local: Buffer.concat([lh, n, data]), name: n, size: data.length };
    };
    const e1 = mkEntry("assets/a.txt", Buffer.from("one"));
    const e2 = mkEntry("assets/a.txt", Buffer.from("two"));
    const central = [];
    let off = 0;
    for (const e of [e1, e2]) {
      const ch = Buffer.alloc(46);
      ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
      ch.writeUInt32LE(e.size, 20); ch.writeUInt32LE(e.size, 24);
      ch.writeUInt16LE(e.name.length, 28); ch.writeUInt32LE(off, 42);
      central.push(ch, e.name);
      off += e.local.length;
    }
    const cd = Buffer.concat(central);
    const eo = Buffer.alloc(22);
    eo.writeUInt32LE(0x06054b50, 0); eo.writeUInt16LE(2, 8); eo.writeUInt16LE(2, 10);
    eo.writeUInt32LE(cd.length, 12); eo.writeUInt32LE(off, 16);
    fs.writeFileSync(zipPath, Buffer.concat([e1.local, e2.local, cd, eo]));
    const zipRes = inspectZipIndex(zipPath);
    results.push({
      id: "sabotage.container-index-and-crash-classify",
      pass:
        zipRes.errors.some((e) => e.includes("duplicate")) &&
        classifyCrashLog("LabelNotFound: start").length === 1 &&
        classifyCrashLog("all quiet").length === 0,
      detail: "duplicate ZIP entry named, LabelNotFound classified, quiet log clean",
    });
  } finally {
    fs.rmSync(ciTmp, { recursive: true, force: true });
  }

  // 54. Sabotage: doctor code-origin verdicts come from the registry and
  // a registry missing a verdict is drift, not a silent pass (v3.11.0)
  {
    const registry = loadPathRegistry(PORTIFY_ROOT);
    const drifted = structuredClone(registry);
    delete drifted.paths[0].code_origin_compat.binary_only;
    results.push({
      id: "sabotage.code-origin-registry",
      pass:
        codeOriginVerdict(registry, "compat-layer", "binary_only").verdict === "pass" &&
        codeOriginVerdict(registry, "engine-rebuild", "binary_only").verdict === "fail" &&
        codeOriginVerdict(registry, "no-such-path", "binary_only").verdict === "fail" &&
        validatePathRegistry(registry).length === 0 &&
        validatePathRegistry(drifted).length > 0 &&
        // Maturity enforcement is registry-wide, not path-only: raising any
        // platform/runtime/engine/tool entry to beta/stable/pilot-verified
        // without pilot_evidence, or reviving proven/production, is drift.
        validateMaturityClaims(JSON.parse(fs.readFileSync(path.join(PORTIFY_ROOT, "patterns", "recomp-ecosystem.json"), "utf8")).platforms, "platform").length === 0 &&
        validateMaturityClaims([{ id: "sabotage", maturity: "stable" }], "platform").length > 0 &&
        validateMaturityClaims([{ id: "sabotage", maturity: "proven" }], "runtime").length > 0 &&
        validateMaturityClaims([{ id: "sabotage", integration: "pilot-verified" }], "tool").length > 0 &&
        // Pilot claims must resolve to per-capability L2+ ledger records;
        // a free-form string or an UNMEASURED record cannot raise a claim.
        validatePilotLedger(JSON.parse(fs.readFileSync(path.join(PORTIFY_ROOT, "metrics", "pilot-3.12.1.json"), "utf8"))).length === 0 &&
        validateRegistryPilotEvidence(
          [{ id: "sabotage", maturity: "experimental", integration: "pilot-verified", capabilities: ["gamecube-static-recomp-codegen"], pilot_evidence: "trust me" }],
          { root: PORTIFY_ROOT, kind: "tool" },
        ).length > 0 &&
        validateRegistryPilotEvidence(
          [{ id: "sabotage", maturity: "experimental", integration: "pilot-verified", capabilities: ["gamecube-static-recomp-codegen", "wii-static-recomp-codegen"], pilot_evidence: ["metrics/pilot-3.12.1.json#gamecube-static-recomp-codegen"] }],
          { root: PORTIFY_ROOT, kind: "platform" },
        ).length > 0 &&
        validateRegistryPilotEvidence(loadToolRegistry(PORTIFY_ROOT).tools, { root: PORTIFY_ROOT, kind: "tool" }).length === 0 &&
        validateRegistryPilotEvidence(
          JSON.parse(fs.readFileSync(path.join(PORTIFY_ROOT, "patterns", "recomp-ecosystem.json"), "utf8")).platforms,
          { root: PORTIFY_ROOT, kind: "platform", capabilitiesFor: (entry) => entry.pilot_capabilities || [] },
        ).length === 0 &&
        // Platform pilot scope is pinned here, not self-declared: shrinking
        // pilot_capabilities to dodge a capability is registry drift.
        (() => {
          const expected = {
            n64: ["n64-static-recomp-codegen"],
            gc_wii: ["gamecube-static-recomp-codegen", "wii-static-recomp-codegen", "gamecube-rel-codegen", "wii-rel-codegen"],
            wii_u: ["wiiu-rpx-codegen"],
            ps2: ["ps2-static-recomp-codegen", "ps2-elf-analyzer-fallback"],
            xbox360: ["xbox360-jump-table-analyse", "xbox360-static-recomp-codegen"],
          };
          const platforms = JSON.parse(fs.readFileSync(path.join(PORTIFY_ROOT, "patterns", "recomp-ecosystem.json"), "utf8")).platforms;
          return Object.entries(expected).every(([id, caps]) => {
            const entry = platforms.find((p) => p.id === id);
            return entry && JSON.stringify(entry.pilot_capabilities) === JSON.stringify(caps);
          });
        })() &&
        // beta/stable cannot ride on L2 codegen refs; runtime slice claims
        // in the ledger are validated, not free-form.
        validateRegistryPilotEvidence(
          [{ id: "sabotage", maturity: "stable", capabilities: ["gamecube-static-recomp-codegen"], pilot_evidence: ["metrics/pilot-3.12.1.json#gamecube-static-recomp-codegen"] }],
          { root: PORTIFY_ROOT, kind: "tool" },
        ).length > 0 &&
        validatePilotLedger({
          schema_version: "1.0", release: "3.12.1", capabilities: [],
          runtime_evidence: [{ slice: "perf", status: "MEASURED", level: "L6", limitations: ["fabricated"] }],
        }).length > 0,
      detail: "compat-layer/binary_only passes, engine-rebuild/binary_only fails, unknown path fails closed, missing verdict is registry drift, maturity/pilot claims enforced across registries with per-capability ledger refs",
    });
  }

  // 55. Sabotage: playable_ok needs BOOT+PERF physical provenance;
  // AVD-only or legacy-unknown provenance lapses it (v3.11.0)
  {
    const build = (bootClass, perfClass) => {
      const m = createDefaultMatrix("selftest", "untracked");
      for (const g of MATRIX_GATES) {
        m.gates[g] = { ...m.gates[g], status: "pass", reason: "selftest", device_class: "avd" };
      }
      m.gates.BOOT.device_class = bootClass;
      m.gates.PERF.device_class = perfClass;
      m.human_signoff = { ...m.human_signoff, approved: true, reviewer: "selftest" };
      return m;
    };
    const legacy = build("physical", "physical");
    delete legacy.gates.BOOT.device_class;
    results.push({
      id: "sabotage.playable-provenance",
      pass:
        recomputePlayableOk(build("avd", "avd")) === false &&
        recomputePlayableOk(build("physical", "avd")) === false &&
        recomputePlayableOk(build("physical", "physical")) === true &&
        recomputePlayableOk(legacy) === false,
      detail: "all-gates-pass + signoff is not playable on AVD BOOT/PERF or legacy unknown provenance; physical BOOT+PERF is",
    });
  }

  // 56. Sabotage: watchdog/GATE_BYPASS log evidence is detected, clean
  // playback log is not flagged (v3.11.0)
  results.push({
    id: "sabotage.gate-bypass-detection",
    pass:
      detectGateBypass("VideoPlayer watchdog: skipping video, releasing gate").length > 0 &&
      detectGateBypass("GATE_BYPASS video_skipped=1").length > 0 &&
      detectGateBypass("PortifyHealth state=gameplay video_frames=120").length === 0,
    detail: "watchdog skip and GATE_BYPASS marker detected; clean health log untouched",
  });

  // 57. Sabotage: scenario schema rejects unknown steps, accepts a
  // minimal valid scenario (v3.11.0)
  results.push({
    id: "sabotage.scenario-validation",
    pass:
      validateScenario({ schema_version: "1.0", id: "x", steps: [{ type: "teleport" }] }).length > 0 &&
      validateScenario({ schema_version: "1.0", id: "x", steps: [{ type: "launch" }, { type: "assert_state", state: "title" }] }).length === 0,
    detail: "unknown step type is a schema error, never silently ignored",
  });

  // 58. Sabotage: repo template READMEs carry no unmarked strong claims
  // (v3.11.0 claims lint over templates)
  {
    const findings = lintTemplateClaims(PORTIFY_ROOT);
    results.push({
      id: "sabotage.template-claims-lint",
      pass: findings.length === 0,
      detail: findings.length === 0
        ? "every strong template claim carries [test:<id>] or UNVERIFIED"
        : `unmarked template claims: ${findings.map((f) => `${f.file}:${f.line}`).join(", ")}`,
    });
  }

  // 59. Sabotage: SoC calibration entries without provenance are
  // rejected, a provenance-bound entry validates, budgets stay
  // provisional (v3.11.0 format only, no invented numbers)
  {
    const tiersData = JSON.parse(fs.readFileSync(path.join(PORTIFY_ROOT, "patterns", "soc-tiers.json"), "utf8"));
    const valid = {
      tier_id: tiersData.tiers[0].id,
      device_model: "Selftest Phone",
      device_class: "physical",
      fingerprint_sha256: "a".repeat(64),
      receipt_digest_sha256: "b".repeat(64),
      measured_p99_ms: 16.7,
      measured_at: "2026-12-24T00:00:00.000Z",
    };
    results.push({
      id: "sabotage.soc-calibration-format",
      pass:
        validateCalibrationEntries(tiersData).length === 0 &&
        validateCalibrationEntry({ tier_id: valid.tier_id, measured_p99_ms: 10 }, tiersData.tiers).length > 0 &&
        validateCalibrationEntry({ ...valid, device_class: "avd" }, tiersData.tiers).length > 0 &&
        validateCalibrationEntry(valid, tiersData.tiers).length === 0 &&
        tiersData.tiers.every((t) => t.perf_budget?.provisional === true),
      detail: "anecdote/AVD calibration rejected, physical provenance-bound entry accepted, all tier budgets remain provisional",
    });
  }

  // 60. Sabotage: PE import probe reads a synthetic d3d11 import and
  // refuses non-PE input (v3.11.0 Win32 compat profile)
  {
    const peTmp = fs.mkdtempSync(path.join(os.tmpdir(), "portify-selftest-pe-"));
    try {
      const peOff = 0x80, optSize = 240, rdataRva = 0x2000, rdataOff = 0x400;
      const buf = Buffer.alloc(0x800);
      buf.write("MZ", 0, "ascii");
      buf.writeUInt32LE(peOff, 60);
      buf.write("PE\0\0", peOff, "ascii");
      buf.writeUInt16LE(0x8664, peOff + 4);
      buf.writeUInt16LE(2, peOff + 6);
      buf.writeUInt16LE(optSize, peOff + 20);
      const optOff = peOff + 24;
      buf.writeUInt16LE(0x20b, optOff);
      buf.writeUInt32LE(16, optOff + 108);
      buf.writeUInt32LE(rdataRva, optOff + 112 + 8);
      buf.writeUInt32LE(40, optOff + 112 + 12);
      [".text", ".rdata"].forEach((name, i) => {
        const sOff = peOff + 24 + optSize + i * 40;
        buf.write(name, sOff, "ascii");
        buf.writeUInt32LE(0x1000, sOff + 8);
        buf.writeUInt32LE(i === 0 ? 0x1000 : rdataRva, sOff + 12);
        buf.writeUInt32LE(0x400, sOff + 16);
        buf.writeUInt32LE(i === 0 ? 0x200 : rdataOff, sOff + 20);
      });
      buf.writeUInt32LE(rdataRva + 40, rdataOff + 12);
      buf.write("d3d11.dll\0", rdataOff + 40, "ascii");
      const exePath = path.join(peTmp, "game.exe");
      fs.writeFileSync(exePath, buf);
      const probe = inspectPeImports(exePath);
      const notPePath = path.join(peTmp, "notpe.exe");
      fs.writeFileSync(notPePath, "plain text, not a PE");
      results.push({
        id: "sabotage.pe-import-probe",
        pass:
          probe?.arch === "x64" &&
          probe?.graphics_api === "d3d11" &&
          probe?.imports?.some((i) => /d3d11\.dll/i.test(i)) &&
          inspectPeImports(notPePath) === null,
        detail: "synthetic PE32+ d3d11 import inventoried as x64/d3d11; non-PE refused",
      });
    } finally {
      fs.rmSync(peTmp, { recursive: true, force: true });
    }
  }

  const allPassed = results.every((r) => r.pass);
  console.log(`\n=== portify selftest (Sabotage Suite v${VERSION}) ===`);
  console.log(`Result: ${allPassed ? "PASSED" : "FAILED"} (${results.filter((r) => r.pass).length}/${results.length} caught)`);
  for (const r of results) {
    console.log(`  [${r.pass ? "PASS" : "FAIL"}] ${r.id}: ${r.detail}`);
  }
  console.log("");
  process.exitCode = allPassed ? 0 : 1;
}
