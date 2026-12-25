/**
 * Frontier status model (v3.1.0 phase 2).
 *
 * A blocker is only `BLOCKED_PROVEN` with a typed proof record
 * (`legal`, `missing_input`, or `physical`). Without one it is `FRONTIER`:
 * no known route, impossibility not proven. The bare word `infeasible` is a
 * legacy receipt value, read as `blocked_proven` with `proof: "legacy"`,
 * and is never emitted by doctor v2.
 */

export const BLOCKER_STATUSES = ["FRONTIER", "BLOCKED_PROVEN", "FRONTIER_EXHAUSTED"];
export const PROOF_TYPES = ["legal", "missing_input", "physical"];
export const EVIDENCE_LEVELS = ["observed", "inferred", "assumed"];
export const FEASIBILITY_VALUES = [
  "feasible",
  "conditional",
  "frontier",
  "blocked_proven",
  "frontier_exhausted",
  "infeasible", // legacy, read-only
];

/**
 * Doctor check id -> blocker classification. Only checks listed here become
 * blockers; everything else stays a plain check. `proof` is set only where
 * the check itself is direct evidence of a legal impossibility (DRM or
 * encryption the user has no lawful key for). Everything else is FRONTIER,
 * with `resolution_known` recording whether the registry already holds a
 * route around it.
 */
export const BLOCKER_RULES = {
  "doctor.drm-encrypted-binary": {
    signature: "drm-present",
    assumed_because: "DRM/encryption markers were detected in the supplied binary",
    evidence_level: "observed",
    resolution_known: false,
    proof_type: "legal",
  },
  "doctor.encrypted-archive": {
    signature: "encrypted-archive",
    assumed_because: "Game archives are encrypted and no lawful key or unencrypted source was supplied",
    evidence_level: "observed",
    resolution_known: false,
    proof_type: "legal",
  },
  "doctor.unity-encrypted-metadata": {
    signature: "encrypted-metadata",
    assumed_because: "Unity IL2CPP global-metadata.dat is encrypted and no lawful key was supplied",
    evidence_level: "observed",
    resolution_known: false,
    proof_type: "legal",
  },
  "doctor.ps-pkg-encrypted": {
    signature: "encrypted-pkg-no-license",
    assumed_because:
      "The supplied PlayStation PKG is encrypted and no license (work.bin/RIF/zRIF) or decrypted dump from the user's own console was supplied",
    evidence_level: "observed",
    resolution_known: false,
    proof_type: "missing_input",
  },
  "doctor.code-origin": {
    signature: "path-code-origin-mismatch",
    assumed_because: "The selected path assumes source or decompilation that the declared code_origin does not provide",
    evidence_level: "inferred",
    resolution_known: true,
  },
  "doctor.arm64-deps": {
    signature: "arm64-incompatible-dependency",
    assumed_because: "Declared dependencies have no verified arm64 build",
    evidence_level: "inferred",
    resolution_known: true,
  },
  "doctor.unity-il2cpp-aot": {
    signature: "il2cpp-native-code",
    assumed_because: "IL2CPP ships native code, so a Mono runtime swap cannot load the game logic",
    evidence_level: "observed",
    resolution_known: true,
  },
  "doctor.unreal-binary-only": {
    signature: "unreal-binary-only",
    assumed_because: "Desktop/mobile Unreal binaries do not swap across platforms without the source project",
    evidence_level: "inferred",
    resolution_known: true,
  },
  "doctor.gamemaker-yyc-aot": {
    signature: "gamemaker-yyc-native",
    assumed_because: "YYC compiles GameMaker logic to native code, so VM runners cannot load it",
    evidence_level: "observed",
    resolution_known: true,
  },
  "doctor.apk-abi": {
    signature: "arm32-only-apk",
    assumed_because: "The APK ships only 32-bit native libraries for a 64-bit-only target",
    evidence_level: "observed",
    resolution_known: true,
  },
  "doctor.dxbc-shader-trap": {
    signature: "dxbc-only-shaders",
    assumed_because: "Only compiled DXBC shaders were found, with no HLSL/GLSL/SPIR-V source",
    evidence_level: "inferred",
    resolution_known: true,
  },
  "doctor.unity-dxbc-only": {
    signature: "dxbc-only-shaders",
    assumed_because: "Only compiled DXBC shaders were found, with no HLSL/GLSL/SPIR-V source",
    evidence_level: "inferred",
    resolution_known: true,
  },
  "doctor.win32-compat-dx12": {
    signature: "win32-d3d12-vs-device-gpu",
    assumed_because: "The game imports d3d12.dll (DirectX 12/SM6) but the proven target GPU class has no DirectX 12 route through the compat layer; blocker found at doctor time instead of on the phone",
    evidence_level: "observed",
    resolution_known: false,
  },
  "doctor.vfs-case-collisions": {
    signature: "vfs-case-collision",
    assumed_because: "Paths that differ only by case collide on a case-insensitive VFS",
    evidence_level: "observed",
    resolution_known: true,
  },
};

/** Build blocker records from doctor checks. Pass/warn-only noise stays out. */
export function blockersFromChecks(checks) {
  const blockers = [];
  const seenSignatures = new Set();
  for (const check of checks || []) {
    const rule = BLOCKER_RULES[check.id];
    if (!rule) continue;
    if (check.status === "pass" || check.status === "skip") continue;
    if (seenSignatures.has(rule.signature)) continue;
    seenSignatures.add(rule.signature);
    const proven = Boolean(rule.proof_type);
    blockers.push({
      id: `B-${String(blockers.length + 1).padStart(3, "0")}`,
      claim: check.message,
      assumed_because: rule.assumed_because,
      evidence_level: rule.evidence_level,
      resolution_known: rule.resolution_known,
      status: proven ? "BLOCKED_PROVEN" : "FRONTIER",
      signature: rule.signature,
      check_id: check.id,
      flipped_assumptions: [],
      proof: proven
        ? { type: rule.proof_type, evidence: check.message, check_id: check.id }
        : null,
      budget_ref: "default",
    });
  }
  return blockers;
}

/** Structural validation. BLOCKED_PROVEN without a typed proof is rejected. */
export function validateBlockers(blockers) {
  const errors = [];
  if (!Array.isArray(blockers)) return ["blockers must be an array"];
  const seen = new Set();
  for (const blocker of blockers) {
    const label = blocker?.id || "<missing id>";
    if (!blocker?.id) {
      errors.push("blocker missing id");
      continue;
    }
    if (seen.has(blocker.id)) errors.push(`duplicate blocker id: ${blocker.id}`);
    seen.add(blocker.id);
    if (!blocker.claim) errors.push(`${label}: missing claim`);
    if (!EVIDENCE_LEVELS.includes(blocker.evidence_level)) {
      errors.push(`${label}: evidence_level must be one of ${EVIDENCE_LEVELS.join(", ")}`);
    }
    if (!BLOCKER_STATUSES.includes(blocker.status)) {
      errors.push(`${label}: status must be one of ${BLOCKER_STATUSES.join(", ")}`);
    }
    if (typeof blocker.resolution_known !== "boolean") {
      errors.push(`${label}: resolution_known must be a boolean`);
    }
    if (blocker.status === "BLOCKED_PROVEN") {
      if (!blocker.proof || !PROOF_TYPES.includes(blocker.proof.type)) {
        errors.push(
          `${label}: BLOCKED_PROVEN requires a typed proof (${PROOF_TYPES.join(", ")}); without one it is FRONTIER`
        );
      } else if (!blocker.proof.evidence) {
        errors.push(`${label}: proof.evidence is required`);
      }
    }
    if (blocker.status === "FRONTIER" && blocker.proof) {
      errors.push(`${label}: FRONTIER blocker must not carry a proof; use BLOCKED_PROVEN`);
    }
    if (blocker.status === "FRONTIER_EXHAUSTED" && !blocker.dossier) {
      errors.push(`${label}: FRONTIER_EXHAUSTED requires a dossier reference`);
    }
  }
  return errors;
}

/**
 * Overall feasibility from blockers plus the doctor's conditional flag.
 * Proven beats frontier beats conditional beats feasible. A FRONTIER
 * blocker with a known resolution does not force `frontier` overall: the
 * route exists, the plan just has to take it.
 */
export function deriveFeasibility(blockers, { conditional = false } = {}) {
  const list = blockers || [];
  if (list.some((b) => b.status === "BLOCKED_PROVEN")) return "blocked_proven";
  if (list.some((b) => b.status === "FRONTIER_EXHAUSTED")) return "frontier_exhausted";
  if (list.some((b) => b.status === "FRONTIER" && !b.resolution_known)) return "frontier";
  if (conditional || list.length > 0) return "conditional";
  return "feasible";
}

/** Read a legacy feasibility value. `infeasible` predates typed proofs. */
export function normalizeFeasibility(value) {
  if (value === "infeasible") return { feasibility: "blocked_proven", proof: "legacy", legacy: true };
  return { feasibility: value, proof: null, legacy: false };
}

// v3.12.0: ranking follows wiring depth (integration), not a maturity claim.
// Maturity is evidence honesty (planned|experimental|beta|stable|frontier);
// a catalogued route must not outrank a runnable one on label alone.
const INTEGRATION_SCORE = { "pilot-verified": 30, integrated: 22, runnable: 18, preflight: 12, catalogued: 6 };
const CONSOLE_SOURCES = /^(psp|ps2|ps1|ps-vita|psvita|vita|n64|gamecube|wii|xbox360|dreamcast|saturn|3ds|nds|gba|snes|nes|genesis|megadrive)$/;
const PC_SOURCES = /^(windows-x64|windows-x32|windows|pc|linux-x64|macos)$/;
const SWITCH_SOURCES = /^(switch|switch 2|switch2)$/;

/**
 * Rank every registry family for a game context. Deterministic scoring with
 * human-readable reasons; families whose known blockers match an active
 * blocker signature are marked not alive instead of silently dropped, so
 * the report shows all routes and why each is open or closed.
 */
export function rankPaths(registry, context = {}) {
  const {
    sourcePlatform = "",
    targetPlatform = "android-arm64",
    codeOrigin = "binary_only",
    selectedPath = null,
    blockerSignatures = [],
    hasDrm = false,
    hasEncryptedArchive = false,
  } = context;
  const source = String(sourcePlatform).toLowerCase();
  const signatures = new Set(blockerSignatures);
  if (hasDrm) signatures.add("drm-present");
  if (hasEncryptedArchive) signatures.add("encrypted-archive");

  const ranked = [];
  for (const entry of registry?.paths || []) {
    if (entry.kind !== "family") continue;
    let score = entry.maturity === "frontier" ? 0 : (INTEGRATION_SCORE[entry.integration] ?? 0);
    const reasons = [`maturity ${entry.maturity}, integration ${entry.integration || "catalogued"}`];
    const blockedBy = (entry.known_blockers || []).filter((b) => signatures.has(b));

    if (entry.id === selectedPath) {
      score += 5;
      reasons.push("currently selected path");
    }
    if (codeOrigin === "source" || codeOrigin === "source_available") {
      if (entry.axes.provenance === "source-available") {
        score += 25;
        reasons.push("source is available");
      }
    } else if (codeOrigin === "decompiled" || codeOrigin === "decomp_available") {
      if (entry.axes.provenance === "decomp-available") {
        score += 25;
        reasons.push("decompilation is available");
      }
    } else if (entry.axes.provenance === "binary-only") {
      score += 10;
      reasons.push("works from binary only");
    }

    if (PC_SOURCES.test(source)) {
      if (["compat-layer", "lazy-jit-hybrid", "engine-runtime-swap", "managed-vm-relocation"].includes(entry.id)) {
        score += 20;
        reasons.push("PC source with a translation/runtime route to the target");
      }
      if (["static-recomp", "hybrid-recomp-emu", "direct-isa-shim"].includes(entry.id)) {
        score -= 10;
        reasons.push("console-oriented route for a PC source");
      }
    }
    if (CONSOLE_SOURCES.test(source)) {
      if (["static-recomp", "embedded-emulator", "hybrid-recomp-emu", "decomp-reimpl", "oracle-guided-reimpl"].includes(entry.id)) {
        score += 20;
        reasons.push("console source with a recompilation/emulation route");
      }
      if (["compat-layer", "lazy-jit-hybrid", "managed-vm-relocation"].includes(entry.id)) {
        score -= 15;
        reasons.push("PC-oriented route for a console source");
      }
    }
    if (SWITCH_SOURCES.test(source) && entry.id === "direct-isa-shim") {
      score += 30;
      reasons.push("same-ISA source and target");
    }
    if (entry.id === "remote-stream") {
      score = Math.min(score, 20);
      reasons.push("playable fallback and oracle reference source; not a port");
    }
    if (entry.id === "guest-os-virtualization") {
      score = Math.min(score, 5);
      reasons.push("frontier: device VM/GPU support is fragmented");
    }
    if (targetPlatform !== "android-arm64" && entry.id === "compat-layer") {
      score -= 20;
      reasons.push("compat-layer targets android-arm64");
    }

    ranked.push({
      path: entry.id,
      kind: entry.kind,
      maturity: entry.maturity,
      integration: entry.integration || "catalogued",
      score,
      alive: blockedBy.length === 0,
      blocked_by: blockedBy,
      reasons,
    });
  }
  ranked.sort((a, b) => Number(b.alive) - Number(a.alive) || b.score - a.score || a.path.localeCompare(b.path));
  return ranked;
}
