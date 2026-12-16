/**
 * portify Chained Pivot Delta Analyzer (`SPEC.md` §4 compliant, v1.0.0)
 *
 * - Validates target against VALID_TARGETS.
 * - Diffs recorded `assumptions[]` (endianness, pointer width, page size, BCn textures, filesystem case, graphics API)
 *   against the target platform's hardware capability profile.
 * - Emits a concrete per-layer `delta_report` (`work_items[]`, `incompatible_assumptions[]`, `audited_reuse_pct`).
 * - Appends new port entry to `ports[]` history when `--record` is set (never overwrites prior history).
 */

import fs from "node:fs";
import path from "node:path";
import { VALID_TARGETS } from "./schema.mjs";

export const TARGET_CAPABILITIES = {
  "android-arm64": {
    arch: "arm64",
    endian: "little",
    ptr_bits: 64,
    max_page_size_kb: 16,
    bcn_textures: false,
    astc_etc2_textures: true,
    case_sensitive_fs: true,
    graphics_apis: ["vulkan", "gles3"],
    primary_input: "touch_and_gamepad",
  },
  "android-armv7-legacy": {
    arch: "arm32",
    endian: "little",
    ptr_bits: 32,
    max_page_size_kb: 4,
    bcn_textures: false,
    astc_etc2_textures: true,
    case_sensitive_fs: true,
    graphics_apis: ["gles3", "vulkan"],
    primary_input: "touch_and_gamepad",
  },
  "windows-x64": {
    arch: "x64",
    endian: "little",
    ptr_bits: 64,
    max_page_size_kb: 4,
    bcn_textures: true,
    astc_etc2_textures: false,
    case_sensitive_fs: false,
    graphics_apis: ["vulkan", "dx11", "dx12", "opengl"],
    primary_input: "keyboard_mouse_gamepad",
  },
  "linux-x64": {
    arch: "x64",
    endian: "little",
    ptr_bits: 64,
    max_page_size_kb: 4,
    bcn_textures: true,
    astc_etc2_textures: false,
    case_sensitive_fs: true,
    graphics_apis: ["vulkan", "opengl"],
    primary_input: "keyboard_mouse_gamepad",
  },
  "linux-arm64": {
    arch: "arm64",
    endian: "little",
    ptr_bits: 64,
    max_page_size_kb: 16,
    bcn_textures: false,
    astc_etc2_textures: true,
    case_sensitive_fs: true,
    graphics_apis: ["vulkan", "opengl", "gles3"],
    primary_input: "keyboard_mouse_gamepad",
  },
  "macos-arm64": {
    arch: "arm64",
    endian: "little",
    ptr_bits: 64,
    max_page_size_kb: 16,
    bcn_textures: true,
    astc_etc2_textures: true,
    case_sensitive_fs: false,
    graphics_apis: ["metal", "vulkan"],
    primary_input: "keyboard_mouse_gamepad",
  },
};

export function analyzePivot(profile, target, isBaselineStale, opts = {}) {
  if (!VALID_TARGETS.includes(target)) {
    return {
      validTarget: false,
      error: `Unknown target '${target}'. Valid targets: ${VALID_TARGETS.join(", ")}`,
    };
  }

  const cap = TARGET_CAPABILITIES[target];
  const counts = { agnostic: 0, adapt: 0, platform_specific: 0, unknown: 0 };
  const layerWorkItems = [];

  for (const l of profile.layers || []) {
    counts[l.portability] = (counts[l.portability] || 0) + 1;
    const apiLow = String(l.api || "").toLowerCase();
    let action = "reuse_directly";
    let risk = "low";
    let detail = `Run deterministic replay/unit verification on ${target}.`;

    if (l.portability === "unknown") {
      action = "audit_required";
      risk = "high";
      detail = `Audit '${l.name}' before estimating reuse or writing platform code.`;
    } else if (l.portability === "platform_specific") {
      action = "rewrite_for_target";
      risk = "high";
      detail =
        cap.primary_input === "touch_and_gamepad"
          ? `Implement ${target} safe-area touch overlay + verified PortifyTrace state hooks.`
          : `Implement ${target} desktop_bindings (Keyboard/Mouse/Gamepad) + window focus handling.`;
    } else if (l.portability === "adapt") {
      action = "adapt_backend";
      risk = "medium";
      if ((apiLow.includes("dx11") || apiLow.includes("dx12")) && !cap.graphics_apis.includes(apiLow)) {
        detail = `Translate ${l.api} backend/shaders to ${cap.graphics_apis[0].toUpperCase()} + pipeline cache.`;
        risk = "high";
      } else if (!cap.bcn_textures && l.name.includes("render")) {
        detail = `Add KTX2/ASTC/ETC2 texture transcoding & surface recreation state machine for ${target}.`;
      } else {
        detail = l.notes || `Adapt '${l.name}' (${l.api || "PAL"}) backend for ${target}.`;
      }
    }
    layerWorkItems.push({
      layer: l.name,
      current_api: l.api || "unspecified",
      portability: l.portability,
      action,
      risk,
      detail,
    });
  }

  const assumptionConflicts = [];
  const unverifiedAssumptions = [];
  for (const a of profile.assumptions || []) {
    const c = String(a.claim || "").toLowerCase();
    const isNegated = /^(no|not|without)_/.test(c);
    if (!a.verified) {
      unverifiedAssumptions.push(a.claim);
    }
    if (isNegated) continue;
    if (c.includes("big_endian") && cap.endian === "little") {
      assumptionConflicts.push(`Assumption '${a.claim}' conflicts with ${target} (little-endian)`);
    }
    if ((c.includes("32bit_pointer") || c.includes("ilp32")) && cap.ptr_bits === 64) {
      assumptionConflicts.push(`Assumption '${a.claim}' conflicts with ${target} (64-bit LP64/LLP64 pointers)`);
    }
    if ((c.includes("4kb_page_only") || c.includes("hardcoded_4096")) && cap.max_page_size_kb === 16) {
      assumptionConflicts.push(`Assumption '${a.claim}' conflicts with ${target} (16 KB hardware page size)`);
    }
    if (c.includes("bcn_native") && !cap.bcn_textures) {
      assumptionConflicts.push(`Assumption '${a.claim}' conflicts with ${target} (no native BC1-BC7 GPU texture decode)`);
    }
    if (c.includes("case_insensitive_os_fs") && cap.case_sensitive_fs) {
      assumptionConflicts.push(`Assumption '${a.claim}' conflicts with ${target} (case-sensitive OS filesystem; lowercase VFS required)`);
    }
  }

  const total = (profile.layers || []).length || 1;
  const auditedReusePct = counts.unknown > 0 ? null : Math.round((counts.agnostic / total) * 100);

  const checks = [
    {
      id: "pivot.baseline-commit",
      status: isBaselineStale ? "warn" : "pass",
      message: isBaselineStale
        ? `Evidence stale: profile baseline (${profile.baseline?.repo_commit}) differs from current project tree`
        : `Baseline commit verified (${profile.baseline?.repo_commit})`,
    },
    {
      id: "pivot.assumptions-delta",
      status: assumptionConflicts.length > 0 ? "fail" : unverifiedAssumptions.length > 0 ? "warn" : "pass",
      message:
        assumptionConflicts.length > 0
          ? `Target assumption conflict(s) for ${target}: ${assumptionConflicts.join("; ")}`
          : unverifiedAssumptions.length > 0
          ? `${unverifiedAssumptions.length} assumption(s) still unverified (${unverifiedAssumptions.join(", ")})`
          : `All ${(profile.assumptions || []).length} recorded assumption(s) compatible with ${target} (${cap.arch}, ${cap.max_page_size_kb}KB max page)`,
      ...(assumptionConflicts.length > 0
        ? { repair_hint: `Refactor conflicting assumptions (${assumptionConflicts[0]}) inside PAL/VFS before pivoting to ${target}.` }
        : {}),
    },
    {
      id: "pivot.layer-audit",
      status: counts.unknown > 0 ? "warn" : "pass",
      message:
        counts.unknown > 0
          ? `${counts.unknown} layer(s) still 'unknown' — audit before quoting reuse percentage`
          : `Audited direct reuse for ${target}: ${auditedReusePct}% (${counts.agnostic}/${total} agnostic, ${counts.adapt} adapt, ${counts.platform_specific} rewrite)`,
    },
  ];

  // Append non-destructively to `ports[]` history when requested (`--record`)
  let recordedEntry = null;
  if (opts.record && opts.projectDir) {
    const ports = Array.isArray(profile.ports) ? profile.ports : [];
    const lastPort = ports[ports.length - 1];
    const fromPlat = lastPort?.to || "unknown";
    const alreadyExists = ports.some((p) => p.from === fromPlat && p.to === target && p.status === "in_progress");
    if (!alreadyExists) {
      recordedEntry = {
        from: fromPlat,
        to: target,
        path: "pivot-delta",
        status: "in_progress",
        recorded_at: new Date().toISOString().slice(0, 10),
      };
      profile.ports = [...ports, recordedEntry];
      fs.writeFileSync(path.join(opts.projectDir, "port-profile.json"), JSON.stringify(profile, null, 2) + "\n", "utf8");
    }
  }

  return {
    validTarget: true,
    checks,
    deltaReport: {
      target,
      target_capabilities: cap,
      audited_reuse_pct: auditedReusePct,
      layer_counts: counts,
      assumption_conflicts: assumptionConflicts,
      unverified_assumptions: unverifiedAssumptions,
      layer_work_items: layerWorkItems,
      recorded_history_entry: recordedEntry,
    },
  };
}
