/**
 * portify Runtime Registry Matcher, SoC Memory Tier Evaluator & Quantitative Feasibility Scorer (v2.0.0)
 *
 * Distilled from PortsMaster/PortMaster-New (`runtimes/runtimes.json` + hardware diversity matrix)
 * and JohnnyonFlame/gmloader-next (VM vs YYC & cross-OS ARM64 ABI thunking).
 */

import fs from "node:fs";
import path from "node:path";
import { validateMaturityClaims } from "./paths.mjs";

export function loadRuntimeRegistry(portifyRoot) {
  const regPath = path.join(portifyRoot, "patterns", "runtime-registry.json");
  if (!fs.existsSync(regPath)) return { runtimes: [] };
  const registry = JSON.parse(fs.readFileSync(regPath, "utf8"));
  const errors = [
    ...validateMaturityClaims(registry.runtimes, "runtime"),
    ...validateMaturityClaims(registry.engine_profiles, "engine profile"),
  ];
  if (errors.length) throw new Error(`runtime registry maturity claims are invalid: ${errors.join("; ")}`);
  return registry;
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

/**
 * Engine-profile route resolution (v3.12.0, plan phase 4).
 *
 * A profile verdict separates three things the setup guides alone could not:
 * the route (engine-rebuild vs engine-runtime-swap vs frontier), the verdict
 * for the artifact actually in hand (source project vs packaged PC build),
 * and what is still missing (exact version, local editor, target modules).
 * Discovery is read-only: an explicit --editor-path or a profile env var is
 * checked for existence; Portify never downloads, installs, activates, or
 * accepts a license, and a found editor binary does not prove its version or
 * installed modules — that stays an explicit unknown.
 */
export function findEngineProfile(portifyRoot, engineName) {
  const query = String(engineName || "").trim().toLocaleLowerCase();
  if (!query) return null;
  const reg = loadRuntimeRegistry(portifyRoot);
  return (reg.engine_profiles || []).find((profile) =>
    [profile.id, ...(profile.aliases || [])].some(
      (name) => String(name).trim().toLocaleLowerCase() === query
    )
  ) || null;
}

export function discoverLocalEditor(profile, { editorPath = null, env = process.env } = {}) {
  const candidates = [];
  if (editorPath) candidates.push({ source: "--editor-path", path: String(editorPath) });
  for (const name of profile?.editor_env || []) {
    if (env?.[name]) candidates.push({ source: `env:${name}`, path: String(env[name]) });
  }
  if (!candidates.length) {
    return {
      status: "not_checked",
      detail: profile?.editor_env?.length
        ? `no editor path supplied; pass --editor-path or set ${profile.editor_env.join(" / ")} (read-only existence check only)`
        : "profile has no editor discovery contract",
      candidates: [],
    };
  }
  const checked = candidates.map((c) => ({ ...c, exists: fs.existsSync(c.path) && fs.lstatSync(c.path).isFile() }));
  const found = checked.find((c) => c.exists);
  return {
    status: found ? "found" : "not_found",
    detail: found
      ? `editor path exists via ${found.source}; version and installed target modules are NOT proven by existence`
      : "supplied editor path(s) do not exist; install manually from the official page — Portify will not download or accept a license",
    candidates: checked,
  };
}

export function resolveEngineProfile(portifyRoot, opts = {}) {
  const {
    engine,
    version = null,
    artifact = null,
    targetPlatform = "android-arm64",
    editorPath = null,
    env = process.env,
  } = opts;
  const profile = findEngineProfile(portifyRoot, engine);
  if (!profile) {
    return {
      ok: false,
      verdict: "unknown_engine",
      reasons: [`no engine profile registered for '${engine}'; profile it as unknown-pc first instead of guessing an engine`],
    };
  }
  if (artifact && !["source-project", "packaged-pc"].includes(artifact)) {
    return { ok: false, verdict: "invalid_artifact", profile_id: profile.id,
      reasons: [`unknown artifact '${artifact}'; valid values: source-project, packaged-pc`] };
  }
  const missing = [];
  const reasons = [];
  let route = null;
  let verdict = "incomplete";
  if (!artifact) {
    missing.push("artifact kind (source-project vs packaged-pc) — the route cannot be chosen without it");
  } else {
    const spec = profile.routes?.[artifact];
    route = spec?.route || null;
    verdict = spec?.verdict || "incomplete";
    if (spec?.reason) reasons.push(spec.reason);
    for (const req of spec?.requires || []) reasons.push(`requires: ${req}`);
  }
  const KNOWN_TARGETS = ["android-arm64", "android-arm32", "android-x86_64", "linux-x86_64", "linux-arm64", "windows-x86_64", "macos-arm64", "macos-x86_64"];
  if (!KNOWN_TARGETS.includes(targetPlatform)) {
    return { ok: false, verdict: "invalid_target", profile_id: profile.id,
      reasons: [`unknown target platform '${targetPlatform}'; valid values: ${KNOWN_TARGETS.join(", ")}`] };
  }
  if (profile.version_policy === "exact" && artifact === "source-project") {
    const versionText = String(version || "").trim();
    if (!versionText) {
      missing.push(`exact ${profile.engine} version (profile version_policy is exact; latest is not a substitute)`);
      if (verdict === "conditional") verdict = "incomplete";
    } else if (!/^\d+(\.\d+){1,3}([-.+][0-9A-Za-z.-]+)?$/.test(versionText)) {
      missing.push(`exact ${profile.engine} version in numeric form (got '${versionText}'; 'latest' and free text are not exact versions)`);
      if (verdict === "conditional") verdict = "incomplete";
    }
  }
  const editor = discoverLocalEditor(profile, { editorPath, env });
  if (artifact === "source-project" && verdict === "conditional" && editor.status !== "found") {
    missing.push(editor.status === "not_found"
      ? "locally installed matching editor (supplied path does not exist or is not a file)"
      : "locally installed matching editor (pass --editor-path or set the profile env var; existence is checked read-only, version/modules are not proven)");
    verdict = "incomplete";
  }
  return {
    ok: verdict === "conditional",
    profile_id: profile.id,
    engine: profile.engine,
    backend: profile.backend,
    artifact,
    target_platform: targetPlatform,
    version: version ? String(version) : null,
    version_policy: profile.version_policy,
    route,
    verdict,
    missing,
    reasons,
    editor_discovery: editor,
    official_setup_url: profile.official_setup_url,
    maturity: profile.maturity,
    integration: profile.integration,
    maturity_basis: profile.maturity_basis,
    detection: profile.detection,
  };
}
