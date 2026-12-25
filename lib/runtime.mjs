/**
 * portify Runtime Registry Matcher, SoC Memory Tier Evaluator & Quantitative Feasibility Scorer (v2.0.0)
 *
 * Distilled from PortsMaster/PortMaster-New (`runtimes/runtimes.json` + hardware diversity matrix)
 * and JohnnyonFlame/gmloader-next (VM vs YYC & cross-OS ARM64 ABI thunking).
 */

import fs from "node:fs";
import path from "node:path";

export function loadRuntimeRegistry(portifyRoot) {
  const regPath = path.join(portifyRoot, "patterns", "runtime-registry.json");
  if (!fs.existsSync(regPath)) return { runtimes: [] };
  return JSON.parse(fs.readFileSync(regPath, "utf8"));
}

export function matchEngineSetupGuide(portifyRoot, engineName) {
  const query = String(engineName || "").trim().toLocaleLowerCase();
  if (!query) return null;
  const reg = loadRuntimeRegistry(portifyRoot);
  return (reg.setup_guides || []).find((guide) =>
    [guide.id, ...(guide.aliases || [])].some((name) => String(name).trim().toLocaleLowerCase() === query)
  ) || null;
}

export function loadSocTiers(portifyRoot) {
  const tierPath = path.join(portifyRoot, "patterns", "soc-tiers.json");
  if (!fs.existsSync(tierPath)) return { tiers: [] };
  return JSON.parse(fs.readFileSync(tierPath, "utf8"));
}

/**
 * Match detected engine(s) and scripting ABI against `patterns/runtime-registry.json`
 * for the requested target platform.
 */
export function matchRuntimeForDetection(portifyRoot, opts = {}) {
  const { engines = [], targetPlatform = "android-arm64", hasGodotMono = false, gmMode = null } = opts;
  const reg = loadRuntimeRegistry(portifyRoot);
  const engJoined = engines.join(" | ");
  const matches = [];

  for (const rt of reg.runtimes || []) {
    if (!engJoined.toLowerCase().includes(rt.engine_match.toLowerCase())) continue;

    // Disambiguate Godot 4 GDScript vs Godot 4 Mono (C#)
    if (rt.id === "godot-4.x-mono" && !hasGodotMono) continue;
    if (rt.id === "godot-4.x-gdscript" && hasGodotMono) continue;

    // Disambiguate GameMaker VM vs YYC
    if (rt.id === "gamemaker-vm" && gmMode === "yyc") continue;

    const targetSpec = rt.targets?.[targetPlatform] || rt.targets?.["android-arm64"] || null;
    if (targetSpec) {
      matches.push({
        runtime_id: rt.id,
        scripting_abi: rt.scripting_abi,
        target_platform: targetPlatform,
        exact_target_supported: Boolean(rt.targets?.[targetPlatform]),
        ...targetSpec,
      });
    }
  }
  return matches;
}

/**
 * Evaluate estimated source asset footprint against SoC hardware tiers.
 */
export function evaluateFootprintAgainstTiers(portifyRoot, footprint, preferredTierId = null) {
  const { tiers = [] } = loadSocTiers(portifyRoot);
  if (!footprint || tiers.length === 0) return { checks: [], tier_report: [] };

  const tierReport = [];
  for (const t of tiers) {
    const warnings = [];
    if (footprint.maxTextureDim > t.max_texture_dim) {
      warnings.push(`max texture ${footprint.maxTextureDim}px > tier limit ${t.max_texture_dim}px`);
    }
    if (footprint.estimatedVramMb > t.texture_budget_mb) {
      warnings.push(`est. uncompressed VRAM ${footprint.estimatedVramMb} MB > budget ${t.texture_budget_mb} MB`);
    }
    if (footprint.uncompressedAudioMb > t.uncompressed_audio_warn_mb) {
      warnings.push(`uncompressed audio ${footprint.uncompressedAudioMb} MB > warn threshold ${t.uncompressed_audio_warn_mb} MB`);
    }
    tierReport.push({
      id: t.id,
      label: t.label,
      ram_mb: t.ram_mb,
      status: warnings.length === 0 ? "fits" : "needs_cooking",
      warnings,
      cooker_guidance: t.cooker_guidance,
    });
  }

  const targetTier =
    (preferredTierId && tierReport.find((t) => t.id === preferredTierId)) ||
    tierReport.find((t) => t.id === "tier-4gb-mid") ||
    tierReport[0];

  const checks = [];
  if (targetTier) {
    checks.push({
      id: "doctor.soc-memory-budget",
      status: targetTier.status === "fits" ? "pass" : "warn",
      message:
        targetTier.status === "fits"
          ? `Asset footprint fits ${targetTier.id} (est. VRAM=${footprint.estimatedVramMb} MB, maxTex=${footprint.maxTextureDim}px, wav=${footprint.uncompressedAudioMb} MB)`
          : `Asset footprint exceeds ${targetTier.id} budget: ${targetTier.warnings.join("; ")}`,
      ...(targetTier.status !== "fits" ? { repair_hint: targetTier.cooker_guidance } : {}),
    });
  }

  return { checks, tier_report: tierReport };
}

/**
 * Compute deterministic 0-100 confidence scores across all 6 porting paths (+ Cross-ABI bridge advisory).
 */
export function computeFeasibilityScores(ctx = {}) {
  const {
    sourcePlatform = "windows-x64",
    targetPlatform = "android-arm64",
    engines = [],
    hasDrm = false,
    hasEncryptedArchive = false,
    gmMode = null,
    isUnityIl2Cpp = false,
    isUnreal = false,
    isConsoleImage = false,
    codeOrigin = "binary_only",
    hasPcOnlyShaders = false,
  } = ctx;

  const engStr = engines.join(" ").toLowerCase();
  const isRuntimeSwappable =
    /godot|rpg maker|rgss|l[öo]ve|ren'py|xna|fna|monogame/.test(engStr) ||
    (engStr.includes("gamemaker") && gmMode !== "yyc");

  const scores = {
    "engine-runtime-swap": 25,
    "static-recomp": 20,
    "decomp-reimpl": 30,
    "engine-rebuild": 20,
    "embedded-emulator": 65,
    "pivot-delta": 15,
  };

  const notes = {};

  // 1. Hard legal / DRM / encryption blockers
  if (hasDrm || hasEncryptedArchive) {
    scores["engine-runtime-swap"] = 0;
    scores["static-recomp"] = 0;
    scores["decomp-reimpl"] = 0;
    scores["engine-rebuild"] = 0;
    scores["embedded-emulator"] = 0;
    scores["pivot-delta"] = 0;
    notes["engine-runtime-swap"] = "Blocked by DRM/encrypted binary — use a DRM-free SKU (GOG/itch.io) or legally decrypted user copy.";
  } else {
    // 2. Source code availability boosts rebuild/reimpl/pivot
    if (codeOrigin === "source" || codeOrigin === "decompiled" || codeOrigin === "clean_room_reimpl") {
      scores["decomp-reimpl"] = 88;
      scores["engine-rebuild"] = 78;
      scores["pivot-delta"] = 75;
    }

    // 3. Engine runtime swap scoring
    if (isRuntimeSwappable) {
      scores["engine-runtime-swap"] = 90;
      if (hasPcOnlyShaders) {
        scores["engine-runtime-swap"] -= 25;
        notes["engine-runtime-swap"] = "PC-only DXBC shaders detected; requires Unity shader remapping or runtime shader_overrides.";
      }
      if (engStr.includes("l") && engStr.includes("love")) scores["engine-runtime-swap"] = 96;
      if (engStr.includes("gamemaker") && gmMode === "vm") {
        scores["engine-runtime-swap"] = 92;
        notes["engine-runtime-swap"] =
          targetPlatform === "linux-arm64"
            ? "GameMaker VM bytecode: high feasibility via gmloader-next (Android-ELF-to-Linux thunking)."
            : "GameMaker VM bytecode: high feasibility via native Android YoYo runner + shader_overrides.";
      }
    }
    if (engStr.includes("gamemaker") && gmMode === "yyc") {
      scores["engine-runtime-swap"] = 5;
      notes["engine-runtime-swap"] = "GameMaker YYC (native C++ AOT) cannot run on VM runtime wrappers; evaluate Box64/FEX or embedded-emulator.";
    }
    if (isUnityIl2Cpp) {
      scores["engine-runtime-swap"] = 10;
      notes["engine-runtime-swap"] = "Unity IL2CPP AOT native binary: dnlib CIL stubbing inapplicable.";
    }
    if (engStr.includes("unity") && !isUnityIl2Cpp) {
      scores["engine-runtime-swap"] = 5;
      notes["engine-runtime-swap"] = "A packaged Unity PC player is not a target runtime; a matching editor download alone does not port it. Prefer a lawful source-project target build or another separately proven route.";
    }
    if (isUnreal) {
      scores["engine-runtime-swap"] = 5;
      notes["engine-runtime-swap"] = "Unreal binary-only build (.pak/IoStore): requires UE project source for engine-rebuild.";
    }

    // 4. Console static recomp scoring
    if (isConsoleImage || /^(n64|psp|ps2|ps1|xbox360|gc|wii)$/.test(sourcePlatform.toLowerCase())) {
      scores["static-recomp"] = /^(n64|psp|ps2|xbox360)$/.test(sourcePlatform.toLowerCase()) ? 80 : 45;
      scores["embedded-emulator"] = 85;
      scores["engine-runtime-swap"] = 5;
    }
  }

  const ranked = Object.entries(scores)
    .map(([p, score]) => ({
      path: p,
      score,
      tier: score >= 75 ? "recommended" : score >= 45 ? "viable" : score >= 15 ? "experimental" : "blocked",
      ...(notes[p] ? { note: notes[p] } : {}),
    }))
    .sort((a, b) => b.score - a.score);

  // Cross-ABI / Cross-ISA Bridge advisory (gmloader-next / Box64 / FEX)
  let abiBridge = null;
  if (!hasDrm && !hasEncryptedArchive) {
    if (engStr.includes("gamemaker") && gmMode === "vm" && targetPlatform === "linux-arm64") {
      abiBridge = "gmloader-next (Android ARM64 libyoyo.so ELF thunking on Linux ARM64)";
    } else if ((isUnityIl2Cpp || gmMode === "yyc" || isUnreal) && (targetPlatform === "linux-arm64" || targetPlatform === "android-arm64")) {
      abiBridge = "Box64 / FEX-Emu x86_64-to-ARM64 translation bridge (Tier 4 8GB+ SoC recommended)";
    }
  }

  return {
    recommended_path: ranked[0]?.score > 0 ? ranked[0].path : null,
    ranked_paths: ranked,
    abi_bridge_advisory: abiBridge,
  };
}
