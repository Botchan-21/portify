/** `portify doctor` */
import fs from "node:fs";
import path from "node:path";
import { validateProjectContracts } from "../lib/schema.mjs";
import { matchFailurePatterns } from "../lib/matrix.mjs";
import { walkFiles, scanSourceGameDir } from "../lib/probes.mjs";
import { matchRuntimeForDetection, evaluateFootprintAgainstTiers, computeFeasibilityScores } from "../lib/runtime.mjs";
import { PORTIFY_ROOT, VERSION, overall, exitCodeForResult, writeReceipt, tokenizeName, printSummary } from "./_shared.mjs";
import { loadPathRegistry, codeOriginVerdict, livingPathsForCodeOrigin } from "../lib/paths.mjs";
import { blockersFromChecks, validateBlockers, deriveFeasibility, rankPaths } from "../lib/frontier.mjs";
import { loadBifrostReport, describeBifrostSummary } from "../lib/bifrost-report.mjs";
import { evidenceChecks, parseRequiredEvidence, attachEvidenceRefs } from "../lib/evidence-integration.mjs";
import { inspectClassProfilesForSource } from "../lib/class-profiles.mjs";
import { analyzeAssetRisk } from "../lib/asset-risk.mjs";
import { buildDoctorBundle } from "../lib/redact.mjs";

export function cmdDoctor(args) {
  const projectDir = path.resolve(args.project || ".");
  const { checks, plan, profile } = validateProjectContracts(PORTIFY_ROOT, projectDir);
  let conditional = false;

  if (profile && plan) {
    // v3.11.0: verdict comes from patterns/path-registry.json
    // (code_origin_compat), the single source of truth. The old
    // hand-written whitelist rejected compat-layer on binary_only while
    // its own error message suggested compat-layer.
    const registry = loadPathRegistry(PORTIFY_ROOT);
    const origin = profile.game.code_origin;
    const { verdict } = codeOriginVerdict(registry, plan.selected_path, origin);
    if (verdict === "fail") {
      conditional = true;
      const living = livingPathsForCodeOrigin(registry, origin);
      checks.push({
        id: "doctor.code-origin",
        status: "fail",
        message:
          `code_origin is '${origin}' and selected_path '${plan.selected_path}' has no known route from that origin (registry verdict: fail); this is FRONTIER, not proven impossible. ` +
          `Run \`portify paths rank\` and switch selected_path to a living family for '${origin}' (registry pass: ${living.join(", ") || "none"}).`,
      });
    } else if (verdict === "warn") {
      conditional = true;
      checks.push({
        id: "doctor.code-origin",
        status: "warn",
        message:
          `code_origin '${origin}' with path '${plan.selected_path}' has a route with a named caveat (registry verdict: warn)` +
          (origin === "binary_only" && plan.selected_path === "decomp-reimpl"
            ? " — valid for clean-room engine reimplementation (consider setting code_origin: 'clean_room_reimpl' once engine scaffold exists)."
            : plan.selected_path === "remote-stream"
              ? " — remote-stream is not a port and cannot claim PLAYABLE_OK from streamed frames."
              : " — name the caveat in the plan before claiming feasibility."),
      });
    } else {
      checks.push({
        id: "doctor.code-origin",
        status: "pass",
        message: `code_origin '${origin}' compatible with path '${plan.selected_path}' (registry verdict: pass)`,
      });
    }

    const incompatDeps = (profile.dependencies || []).filter((d) => d.arm64 === "incompatible");
    const unverifiedDeps = (profile.dependencies || []).filter((d) => d.arm64 === "unverified");
    if (incompatDeps.length > 0 && plan.target_platform === "android-arm64") {
      conditional = true;
      checks.push({
        id: "doctor.arm64-deps",
        status: "warn",
        message: `Incompatible arm64 dependencies (${incompatDeps.map((d) => d.name).join(", ")}). Gate 1 Constraint Relaxation: keep arm64-v8a (embedded-emulator) OR explicitly relax target_platform to 'android-armv7-legacy' (32-bit, 4 KB, legacy devices only).`,
      });
    } else if (incompatDeps.length > 0 && plan.target_platform === "android-armv7-legacy") {
      conditional = true;
      checks.push({
        id: "doctor.arm64-deps",
        status: "warn",
        message: `Legacy 32-bit relaxation active (android-armv7-legacy); arm64-incompatible deps (${incompatDeps.map((d) => d.name).join(", ")}) permitted for 32-bit sideload only.`,
      });
    } else if (unverifiedDeps.length > 0) {
      conditional = true;
      checks.push({
        id: "doctor.arm64-deps",
        status: "warn",
        message: `Unverified arm64 dependencies require audit/stubbing: ${unverifiedDeps.map((d) => d.name).join(", ")}`,
      });
    } else {
      checks.push({ id: "doctor.arm64-deps", status: "pass", message: "All declared dependencies verified or stubbed for arm64" });
    }
  }

  let scanMeta = null;
  if (!args.source) {
    // Doctor without a source scans no game input at all. Reporting
    // FEASIBLE on zero evidence is how an encrypted PKG once passed as
    // CONDITIONAL/PASSED; cap the verdict at CONDITIONAL instead.
    conditional = true;
    checks.push({
      id: "doctor.no-source",
      status: "warn",
      message:
        "No --source supplied: doctor validated contracts only and scanned no game input, so feasibility is capped at CONDITIONAL. Run `portify doctor --project . --source <game-dir-or-image>` for a verdict on the actual input.",
      repair_hint: "Re-run doctor with --source pointing at the game directory or console image.",
    });
  }
  if (args.source) {
    const resolvedSrc = path.resolve(args.source);
    if (plan) {
      const planTokens = new Set([...tokenizeName(plan.game_id), ...tokenizeName(plan.game_title)]);
      const srcBase = path.basename(resolvedSrc, path.extname(resolvedSrc));
      const srcTokens = tokenizeName(srcBase);
      if (planTokens.size > 0 && srcTokens.length > 0 && !srcTokens.some((t) => planTokens.has(t))) {
        conditional = true;
        checks.push({
          id: "doctor.stale-contract",
          status: "warn",
          message: `Possible stale workspace contracts: port-plan.json ('${plan.game_id}') does not match --source ('${path.basename(resolvedSrc)}'). Isolate per-game under ports/<game-id>.`,
        });
      }
    }
    const scanRes = scanSourceGameDir(resolvedSrc);
    checks.push(...scanRes.checks);
    scanMeta = scanRes.meta || null;
    if (scanRes.forceInfeasible) {
      // DRM/encryption checks become BLOCKED_PROVEN blockers with typed legal
      // proof in blockersFromChecks(); feasibility is derived below.
      conditional = true;
    }
    // If Unity IL2CPP, Unreal binary, or GameMaker YYC is paired with engine-runtime-swap, escalate clearly
    if (
      plan?.selected_path === "engine-runtime-swap" &&
      scanRes.checks.some(
        (c) =>
          c.id === "doctor.unity-il2cpp-aot" ||
          c.id === "doctor.unreal-binary-only" ||
          c.id === "doctor.gamemaker-yyc-aot"
      )
    ) {
      conditional = true;
    }
    // ARM32-only APK detected → offer ARM32→ARM64 static-recomp revival path
    if (
      scanRes.checks.some((c) => c.id === "doctor.apk-abi" && c.status === "warn") &&
      plan?.target_platform === "android-arm64"
    ) {
      conditional = true;
      checks.push({
        id: "doctor.arm32-to-arm64-revival",
        status: "warn",
        message:
          "ARM32-only APK detected but target is android-arm64 — modern SoCs (Snapdragon 8 Elite) drop hardware ARM32. Use selected_path 'static-recomp' for a clean ARM32→ARM64 revival (no 32-bit sideload on unsupported hardware).",
      });
    }
    // Same-ISA ARM64 source (Switch/Switch 2) targeting android-arm64 → recommend direct-isa-shim
    if (
      plan?.target_platform === "android-arm64" &&
      plan?.source_platform &&
      /^(switch|switch 2|switch2)$/.test(plan.source_platform.toLowerCase())
    ) {
      checks.push({
        id: "doctor.direct-isa-shim-advisory",
        status: "pass",
        message:
          "Same-ISA ARM64→ARM64 source detected (Switch/Switch 2). Recommended selected_path: 'direct-isa-shim' (native execution + syscall host + AOT NVN→Vulkan shader replay) instead of static-recomp or embedded-emulator.",
      });
    }
    // PC Win32/x64 → android-arm64 without source → lazy-jit-hybrid alternative to embedded-emulator
    if (
      plan?.target_platform === "android-arm64" &&
      plan?.source_platform &&
      /^(windows-x64|windows-x32|pc)$/.test(plan.source_platform.toLowerCase()) &&
      !scanRes.checks.some((c) => c.id.startsWith("doctor.source-engine"))
    ) {
      checks.push({
        id: "doctor.lazy-jit-hybrid-advisory",
        status: "pass",
        message:
          "PC Win32/x64 binary-only source targeting android-arm64 with no portable engine detected. Consider selected_path 'lazy-jit-hybrid' (on-device lazy JIT + persistent code cache, optional Self-Build AOT) as an alternative to embedded-emulator.",
      });
    }
    if (scanRes.forceConditional) {
      conditional = true;
    }
  }

  // Bifrost device report (v3.8.0): device evidence only. It can add
  // warnings, never upgrade feasibility; the no-source CONDITIONAL cap
  // above stays exactly as it was with or without a report.
  let bifrostSummary = null;
  if (args["bifrost-report"] !== undefined) {
    if (args["bifrost-report"] === true) {
      conditional = true;
      checks.push({
        id: "doctor.bifrost-report",
        status: "fail",
        message: "--bifrost-report needs a file path: portify doctor --bifrost-report <device-report.json>",
      });
    } else {
      const loaded = loadBifrostReport(path.resolve(String(args["bifrost-report"])));
      if (!loaded.ok) {
        conditional = true;
        checks.push({
          id: "doctor.bifrost-report",
          status: "fail",
          message: `Bifrost device report refused: ${loaded.errors.join("; ")}`,
          repair_hint: "Capture a schema-v1 report with Bifrost (bifrost_bench --probe-json) or fix the file; unknown schemas are not guessed.",
        });
      } else {
        bifrostSummary = loaded.summary;
        checks.push({
          id: "doctor.bifrost-report",
          status: "pass",
          message: `Bifrost device report accepted as device evidence (does not prove the game runs): ${describeBifrostSummary(bifrostSummary)}`,
        });
        if (bifrostSummary.synthetic) {
          conditional = true;
          checks.push({
            id: "doctor.bifrost-synthetic",
            status: "warn",
            message: "Bifrost report is synthetic (fixture, not captured from hardware); treat its GPU facts as illustrative only.",
          });
        }
        if (bifrostSummary.stub_advertised.length > 0) {
          conditional = true;
          checks.push({
            id: "doctor.bifrost-stub-advertised",
            status: "warn",
            message: `Report advertises stub-class feature(s) ${bifrostSummary.stub_advertised.join(", ")} that stock does not provide; honest Bifrost never advertises stubs, so this is compat mode or a bad report. Do not rely on those features.`,
          });
        }
        if (!bifrostSummary.bc_available) {
          conditional = true;
          checks.push({
            id: "doctor.bifrost-bc-missing",
            status: "warn",
            message: `textureCompressionBC is unavailable on ${bifrostSummary.gpu_name} even with Bifrost; BCn/DXT textures need ETC2/ASTC transcoding in the cooker for this device.`,
          });
        }
        const failedMicro = bifrostSummary.micro_tests.failed + bifrostSummary.micro_tests.crashed + bifrostSummary.micro_tests.timeout;
        if (failedMicro > 0) {
          conditional = true;
          checks.push({
            id: "doctor.bifrost-micro-tests",
            status: "warn",
            message: `Bifrost micro-tests on ${bifrostSummary.gpu_name}: ${failedMicro} failed/crashed/timed out (${JSON.stringify(bifrostSummary.micro_tests)}); device evidence is not clean.`,
          });
        }
      }
    }
  }

  const files = walkFiles(projectDir, 4);
  // v3.10.1: never read a giant file whole during the project scan, and
  // one unreadable file must not take the whole doctor down.
  const SCAN_READ_CAP = 2 * 1024 * 1024;
  const scanUnreadable = [];
  const readScanText = (f) => {
    try {
      const st = fs.statSync(f);
      if (st.size <= SCAN_READ_CAP) return fs.readFileSync(f, "utf8");
      const fd = fs.openSync(f, "r");
      try {
        const buf = Buffer.alloc(SCAN_READ_CAP);
        const n = fs.readSync(fd, buf, 0, SCAN_READ_CAP, 0);
        return buf.subarray(0, n).toString("utf8");
      } finally { fs.closeSync(fd); }
    } catch (e) {
      scanUnreadable.push(`${path.relative(projectDir, f).replace(/\\/g, "/")} (${e.code || e.message})`);
      return "";
    }
  };
  const lowerMap = new Map();
  const collisions = [];
  const hardcoded4096 = [];
  const dxbcHits = [];
  const statxHits = [];
  const crlfTables = [];
  const largeHeapHits = [];
  const libvulkanHits = [];
  const manifestNetworkParadox = [];

  for (const f of files) {
    const rel = path.relative(projectDir, f).replace(/\\/g, "/");
    const low = rel.toLowerCase();
    if (lowerMap.has(low) && lowerMap.get(low) !== rel) {
      collisions.push(`${lowerMap.get(low)} <-> ${rel}`);
    } else {
      lowerMap.set(low, rel);
    }
    if (/\.(c|cc|cpp|h|hpp|rs|kt|java)$/i.test(f)) {
      const txt = readScanText(f);
      if (/\b4096\b/.test(txt) && /(page|mmap|align|alloc)/i.test(txt)) hardcoded4096.push(rel);
      if (/DXBC/i.test(txt) && /shader/i.test(txt)) dxbcHits.push(rel);
      if (/\bstatx\s*\(/.test(txt)) statxHits.push(rel);
    } else if (/\.(tsv|csv|ini)$/i.test(f)) {
      if (readScanText(f).includes("\r\n")) crlfTables.push(rel);
    } else if (/AndroidManifest\.xml$/i.test(f)) {
      const txt = readScanText(f);
      if (/android:largeHeap\s*=\s*["']true["']/i.test(txt)) largeHeapHits.push(rel);
      // Detect Android kernel AF_INET network paradox: stripping INTERNET while enabling cleartext loopback server without VirtualHttpsVfsIntercept
      const stripsInternet = /android\.permission\.INTERNET[^>]*tools:node\s*=\s*["']remove["']/i.test(txt);
      const siblingFiles = walkFiles(path.dirname(f), 3);
      const usesServerSocket = siblingFiles.some(
        (sf) => /\.(kt|java)$/i.test(sf) && /ServerSocket\s*\(/.test(readScanText(sf))
      );
      const hasVirtualHttps = siblingFiles.some((sf) => /VirtualHttpsVfsIntercept/i.test(path.basename(sf)));
      if (stripsInternet && usesServerSocket && !hasVirtualHttps) {
        manifestNetworkParadox.push(rel);
      }
    } else if (path.basename(f).toLowerCase() === "libvulkan.so") {
      libvulkanHits.push(rel);
    }
  }

  if (scanUnreadable.length) {
    checks.push({
      id: "doctor.scan-unreadable",
      status: "warn",
      message: `Doctor could not read ${scanUnreadable.length} project file(s) during scan: ${scanUnreadable.slice(0, 5).join(", ")}`,
      repair_hint: "Check file permissions; the rest of the doctor scan completed without them.",
    });
  }
  checks.push({
    id: "doctor.vfs-case-collisions",
    status: collisions.length ? "fail" : "pass",
    message: collisions.length ? `Case collisions found: ${collisions.join(", ")}` : "No case-sensitivity path collisions detected",
    ...(collisions.length ? { repair_hint: "Rename colliding files so lowercase paths are unique in the VFS." } : {}),
  });
  checks.push({
    id: "doctor.page-size-4096",
    status: hardcoded4096.length ? "warn" : "pass",
    message: hardcoded4096.length
      ? `Potential hardcoded 4096 page-size assumptions in: ${hardcoded4096.join(", ")}`
      : "No hardcoded 4096 page-size assumptions detected in scanned source",
    ...(hardcoded4096.length ? { repair_hint: "Replace hardcoded 4096 with sysconf(_SC_PAGESIZE) for 16 KB Android devices." } : {}),
  });
  if (manifestNetworkParadox.length) {
    checks.push({
      id: "doctor.android-loopback-eacces",
      status: "fail",
      message: `AndroidManifest strips INTERNET permission alongside TCP ServerSocket without VirtualHttpsVfsIntercept (${manifestNetworkParadox.join(", ")}) — crashes on Android with SocketException: EACCES`,
      repair_hint: "Use VirtualHttpsVfsIntercept (https://appassets.portify.local/ via shouldInterceptRequest) or retain android.permission.INTERNET.",
    });
  }
  if (dxbcHits.length) {
    conditional = true;
    checks.push({
      id: "doctor.dxbc-shader-trap",
      status: "warn",
      message: `DXBC shader references found in ${dxbcHits.join(", ")} — confirm GLSL/SPIR-V/source or shader remapping plan`,
      repair_hint: "Read references/asset-shader-pipeline.md and document GLSL/SPIR-V or Unity shader remapping in port-plan.json.",
    });
  }
  const minSdk = plan?.packaging?.min_sdk ?? 26;
  if (statxHits.length && minSdk <= 29) {
    checks.push({
      id: "doctor.android10-statx",
      status: "warn",
      message: `Linux statx() syscall found in ${statxHits.join(", ")} with min_sdk=${minSdk} (crashes Android 10 via seccomp SIGSYS)`,
      repair_hint: "Disable statx (e.g., -DBOOST_FILESYSTEM_DISABLE_STATX) or raise packaging.min_sdk >= 30.",
    });
  }
  if (crlfTables.length) {
    checks.push({
      id: "doctor.crlf-data-tables",
      status: "warn",
      message: `Windows CRLF line endings found in data table(s): ${crlfTables.slice(0, 6).join(", ")} (appends '\\r' to filenames on Android VFS)`,
      repair_hint: "Normalize .tsv/.csv/.ini files to LF or strip '\\r' in the VFS table parser.",
    });
  }
  if (largeHeapHits.length) {
    checks.push({
      id: "doctor.manifest-largeheap",
      status: "warn",
      message: `android:largeHeap="true" detected in ${largeHeapHits.join(", ")} (masks leaks and causes GC spikes)`,
      repair_hint: 'Remove android:largeHeap="true" from AndroidManifest.xml and enforce fixed native/GPU memory budgets.',
    });
  }
  if (libvulkanHits.length) {
    checks.push({
      id: "doctor.android17-libvulkan",
      status: "warn",
      message: `Bundled libvulkan.so detected in ${libvulkanHits.join(", ")} (ignored by Android 17+; custom Vulkan driver shim will not load)`,
      repair_hint: "Rename custom Vulkan shim to libvkshim.so and link against it explicitly.",
    });
  }

  const detectedEngineMsgs = [
    ...checks.filter((c) => c.id.startsWith("doctor.source-")).map((c) => c.message),
    ...(scanMeta?.engines || []),
  ];
  const matchedPatterns = matchFailurePatterns(PORTIFY_ROOT, {
    sourcePlatform: plan?.source_platform,
    chosenPath: plan?.selected_path,
    detectedEngines: detectedEngineMsgs,
  });
  if (matchedPatterns.length > 0) {
    checks.push({
      id: "doctor.failure-patterns",
      status: "warn",
      message: `Matched ${matchedPatterns.length} historical failure pattern(s) for the detected engine/path — read before starting: ${matchedPatterns.map((p) => `${p.id} (${p.title})`).join("; ")}`,
      repair_hint: "Full trap catalog: patterns/failure-patterns.json (symptom, root cause, detection, fix guidance per entry).",
    });
  }

  // v2.0.0 Runtime Registry match, SoC Memory-Tier evaluation & Quantitative Feasibility Scorer
  let runtimeMatches = [];
  let socTierReport = [];
  let assetRiskChecklist = [];
  if (scanMeta) {
    runtimeMatches = matchRuntimeForDetection(PORTIFY_ROOT, {
      engines: scanMeta.engines,
      targetPlatform: plan?.target_platform || "android-arm64",
      hasGodotMono: scanMeta.hasGodotMono,
      gmMode: scanMeta.gmMode,
    });
    if (runtimeMatches.length > 0) {
      checks.push({
        id: "doctor.runtime-match",
        status: "pass",
        message: `Matched runtime(s): ${runtimeMatches.map((r) => `${r.runtime_id} -> shell=${r.shell_template} (${r.runtime_name})`).join("; ")}`,
      });
    }
    // v3.10.1: asset risk -> named VIDEO/PERF gate checklist.
    try {
      const tiers = JSON.parse(fs.readFileSync(path.join(PORTIFY_ROOT, "patterns", "soc-tiers.json"), "utf8")).tiers;
      const tier = tiers.find((t) => t.id === (args.tier || "tier-4gb-mid")) || tiers[2];
      const risk = analyzeAssetRisk(path.resolve(String(args.source)), tier);
      if (risk.checklist.length) {
        checks.push({
          id: "doctor.asset-risk-checklist",
          status: "warn",
          message: `Asset risk for ${tier.id} (${tier.label}): ${risk.checklist.map((c) => `[${c.gate}] ${c.item}`).join("; ")}`,
          repair_hint: "Work the checklist into the VIDEO/PERF matrix gates; a generic CONDITIONAL is not a device test.",
        });
        assetRiskChecklist = risk.checklist;
      }
    } catch {}
    if (scanMeta.footprint && (scanMeta.footprint.textureCount > 0 || scanMeta.footprint.uncompressedAudioMb > 0)) {
      const tierEval = evaluateFootprintAgainstTiers(PORTIFY_ROOT, scanMeta.footprint, args.tier || null);
      checks.push(...tierEval.checks);
      socTierReport = tierEval.tier_report;
    }
  }

  const feasibilityScores = computeFeasibilityScores({
    sourcePlatform: plan?.source_platform || "windows-x64",
    targetPlatform: plan?.target_platform || "android-arm64",
    engines: scanMeta?.engines || [],
    hasDrm: scanMeta?.hasDrm || false,
    hasEncryptedArchive: scanMeta?.hasEncryptedArchive || false,
    gmMode: scanMeta?.gmMode || null,
    isUnityIl2Cpp: scanMeta?.isUnityIl2Cpp || false,
    isUnreal: scanMeta?.isUnreal || false,
    isConsoleImage: checks.some((c) => c.id === "doctor.source-image"),
    codeOrigin: profile?.game?.code_origin || "binary_only",
    hasPcOnlyShaders: scanMeta?.hasPcOnlyShaders || false,
  });

  // Compute Direct Import vs Cooker On-Demand (`requires_cooker`)
  const cookerReasons = [];
  if (checks.some((c) => c.id === "doctor.s3tc-dds-textures" && c.status !== "pass")) {
    cookerReasons.push("S3TC/DXT .dds textures require ETC2/ASTC/KTX2 transcoding");
  }
  if (checks.some((c) => c.id === "doctor.source-image") || (args.source && /\.(rar|7z|iso|bin|cue|cso|chd)$/i.test(args.source))) {
    cookerReasons.push("Non-ZIP archive or console disc image requires extraction/re-pack");
  }
  if (scanMeta?.hasPcOnlyShaders) {
    cookerReasons.push("PC-only shaders require SPIR-V / ES 3.00 conversion");
  }
  if (scanMeta?.footprint?.maxTextureDim >= 4096) {
    cookerReasons.push(`4K+ textures (${scanMeta.footprint.maxTextureDim}px) risk mobile OOM without downscale`);
  }
  if (socTierReport.some((t) => t.tier === (args.tier || "tier-4gb-mid") && t.status === "fail")) {
    cookerReasons.push("Asset footprint exceeds target SoC RAM tier without cooker optimization");
  }
  const requiresCooker = cookerReasons.length > 0;
  checks.push({
    id: "doctor.cooker-necessity",
    status: "pass",
    message: requiresCooker
      ? `requires_cooker=true (Cooker / portify-pack needed: ${cookerReasons.join("; ")})`
      : "requires_cooker=false (Direct Import ready: standard ZIP/web/RPGMV/Ren'Py assets can stream directly on-device)",
  });

  let blockers = blockersFromChecks(checks);
  const blockerErrors = validateBlockers(blockers);
  if (blockerErrors.length > 0) {
    checks.push({
      id: "doctor.blocker-model",
      status: "fail",
      message: `Internal blocker model violation: ${blockerErrors.join("; ")}`,
    });
  }
  const evidence = evidenceChecks(projectDir, {
    requiredIds: parseRequiredEvidence(args),
    artifactPath: args["evidence-artifact"] ? path.resolve(String(args["evidence-artifact"])) : null,
    requireSigned: Boolean(args["require-signed"]),
  });
  checks.push(...evidence.checks);
  if (evidence.conditional) conditional = true;
  const classProfiles = args.source ? inspectClassProfilesForSource(path.resolve(String(args.source))) : [];
  for (const profile of classProfiles) {
    const needsConditional = profile.profile_id === "n64-static-recomp" ? !profile.ready_for_static_recomp
      : profile.profile_id === "electron-asar" ? profile.native_addons.length > 0
      : profile.profile_id === "win32-compat-layer" ? Boolean(profile.graphics_api || profile.anti_tamper?.length)
      : (profile.native_boundaries || []).length > 0;
    if (needsConditional) conditional = true;
    checks.push({
      id: `doctor.class-profile.${profile.profile_id}`,
      status: needsConditional ? "warn" : "pass",
      message: `${profile.profile_id} detected (${profile.maturity}); unknowns: ${profile.unknowns.join("; ")}`,
    });
  }
  // v3.11.0 Win32 compat feasibility: proven game need (PE imports) vs
  // proven device capability (Bifrost report GPU / declared SoC tier).
  // This may only lower the verdict; a Bifrost report still never raises
  // feasibility (3.8.0 rule), and import evidence is not runtime proof.
  const win32Profile = classProfiles.find((p) => p.profile_id === "win32-compat-layer");
  if (win32Profile) {
    let tierLabel = "";
    try {
      const tiers = JSON.parse(fs.readFileSync(path.join(PORTIFY_ROOT, "patterns", "soc-tiers.json"), "utf8")).tiers;
      const tierId = args.tier || plan?.performance?.target_tier || null;
      tierLabel = tiers.find((t) => t.id === tierId)?.label || "";
    } catch {}
    const deviceEvidence = [bifrostSummary?.gpu_name || "", tierLabel].join(" ");
    const knownMaliG5 = /Mali-G5[0-9]/i.test(deviceEvidence);
    const api = win32Profile.graphics_api;
    if (api === "d3d12" && knownMaliG5) {
      conditional = true;
      checks.push({
        id: "doctor.win32-compat-dx12",
        status: "fail",
        message: `Win32 compat blocker at doctor time: ${win32Profile.executable} imports d3d12.dll (${win32Profile.feature_level_implied}) but the proven target device class (${deviceEvidence.trim()}) has no DirectX 12 route through Wine/Box64/VKD3D on Mali-G5x — this is the blocker field ports otherwise discover on the phone. FRONTIER, not proven impossible for every layer/device.`,
        repair_hint: "Target a device/layer with proven DX12-class support, find a d3d11 renderer path in the game, or record a Frontier experiment; do not plan a playable claim on this GPU class.",
      });
    } else if (api === "d3d12") {
      conditional = true;
      checks.push({
        id: "doctor.win32-compat-dx12",
        status: "warn",
        message: `Win32 compat: ${win32Profile.executable} imports d3d12.dll (${win32Profile.feature_level_implied}); no proven target-GPU capability supplied (pass --bifrost-report or --tier), so DX12 feasibility is unproven, not feasible.`,
        repair_hint: "Supply a Bifrost device report or declared SoC tier so doctor can compare need vs capability before device time.",
      });
    } else if (api === "d3d11" || api === "d3d10" || api === "d3d9") {
      conditional = true;
      checks.push({
        id: "doctor.win32-compat-graphics",
        status: "warn",
        message: `Win32 compat: ${win32Profile.executable} imports ${api} (${win32Profile.feature_level_implied}); CONDITIONAL via DXVK translation over Vulkan — descriptor-indexing and feature support on the target Mali/Adreno driver remain device-proven only, and dynamic loading can still reach other APIs.`,
        repair_hint: "Plan DXVK + a device descriptor-indexing probe early; PERF needs a declared adapter (performance.adapter) or health emitter.",
      });
    } else if (api) {
      conditional = true;
      checks.push({
        id: "doctor.win32-compat-graphics",
        status: "warn",
        message: `Win32 compat: ${win32Profile.executable} imports ${api} (${win32Profile.feature_level_implied}); translation/driver capability on the target device is unproven.`,
      });
    }
    if (win32Profile.anti_tamper?.length) {
      conditional = true;
      checks.push({
        id: "doctor.win32-compat-anti-tamper",
        status: "warn",
        message: `Win32 compat anti-tamper/platform markers in ${win32Profile.executable}: ${win32Profile.anti_tamper.join("; ")}. Compat layers routinely fail here; a lawful DRM-free build is the clean route.`,
      });
    }
    // Blockers recomputed so the DX12 check becomes a Frontier blocker.
    blockers = blockersFromChecks(checks);
  }
  const feasibility = deriveFeasibility(blockers, { conditional });
  const rankedPaths = rankPaths(loadPathRegistry(PORTIFY_ROOT), {
    sourcePlatform: plan?.source_platform || "",
    targetPlatform: plan?.target_platform || "android-arm64",
    codeOrigin: profile?.game?.code_origin || "binary_only",
    selectedPath: plan?.selected_path || null,
    blockerSignatures: blockers.map((b) => b.signature),
    hasDrm: scanMeta?.hasDrm || false,
    hasEncryptedArchive: scanMeta?.hasEncryptedArchive || false,
  });
  const rankedWithEvidence = attachEvidenceRefs(rankedPaths, evidence.summary);
  if (blockers.length > 0) {
    checks.push({
      id: "doctor.frontier-status",
      status: feasibility === "blocked_proven" ? "fail" : "warn",
      message:
        feasibility === "blocked_proven"
          ? `BLOCKED_PROVEN: ${blockers.filter((b) => b.status === "BLOCKED_PROVEN").map((b) => `${b.id} (${b.proof.type})`).join(", ")}. Do not attempt DRM/encryption bypass; a lawful unencrypted source or a different SKU is required.`
          : feasibility === "frontier"
            ? `FRONTIER: no known route and impossibility is not proven (${blockers.map((b) => b.id).join(", ")}). Load references/frontier.md; do not report infeasible.`
            : `Blockers with known resolutions: ${blockers.map((b) => `${b.id} ${b.signature}`).join(", ")}. Living paths: ${rankedPaths.filter((r) => r.alive).slice(0, 5).map((r) => r.path).join(", ")}.`,
    });
  }

  const required = ["schema.port-plan", "schema.port-profile", "schema.controls", "doctor.vfs-case-collisions"];
  const result =
    feasibility === "blocked_proven" || feasibility === "frontier" || feasibility === "frontier_exhausted"
      ? "FAILED"
      : overall(required, checks);
  const { outPath, receipt } = writeReceipt(projectDir, "gate-doctor.json", {
    command: "doctor",
    lane: "static",
    timestamp: new Date().toISOString(),
    feasibility,
    blockers,
    ranked_paths: rankedWithEvidence,
    requires_cooker: requiresCooker,
    cooker_reasons: cookerReasons,
    result,
    passed: result === "PASSED",
    required_checks: required,
    feasibility_scores: feasibilityScores,
    ...(bifrostSummary ? { bifrost_report: bifrostSummary } : {}),
    evidence_summary: evidence.summary,
    ...(classProfiles.length ? { class_profiles: classProfiles } : {}),
    ...(runtimeMatches.length > 0 ? { runtime_matches: runtimeMatches } : {}),
    ...(socTierReport.length > 0 ? { soc_tier_report: socTierReport } : {}),
    ...(assetRiskChecklist.length ? { asset_risk_checklist: assetRiskChecklist } : {}),
    matched_patterns: matchedPatterns.map((p) => ({
      id: p.id,
      title: p.title,
      symptom: p.symptom,
      fix_guidance: p.fix_guidance,
    })),
    checks,
    artifacts: [],
  });

  printSummary("doctor", receipt, outPath);
  if (args.bundle !== undefined) {
    const bundlePath = args.bundle === true
      ? path.join(projectDir, "receipts", "doctor-bundle.json")
      : path.resolve(String(args.bundle));
    const bundle = buildDoctorBundle({ receipt, projectDir, version: VERSION });
    fs.mkdirSync(path.dirname(bundlePath), { recursive: true });
    fs.writeFileSync(bundlePath, JSON.stringify(bundle, null, 2) + "\n", "utf8");
    console.log(`Doctor bundle (redacted, review before sharing): ${bundlePath}`);
  }
  process.exitCode = exitCodeForResult(result);
}
