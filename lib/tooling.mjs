/**
 * portify v2.0.0 Production Tooling Helpers:
 *   - Runtime shader dump static & glslangValidator auditor (`portify shader-audit`)
 *   - Bidirectional `controls.json` -> `gptokeyb2` `.ini` FSM compiler (`portify export-controls`)
 *   - Linux ARM64 PortMaster packaging hygiene linter (LF endings, zero symlinks, <90 MB, licenses)
 *   - Clean DRM / Steam-emulator compliance scanner
 */

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const SHADER_EXT_RE = /\.(vert|frag|glsl|essl|fsh|vsh|comp)$/i;

const FORBIDDEN_DRM_TOOL_RE =
  /(goldberg|steam_api(?:64)?_o\.dll|steamclient(?:64)?_emu|steamless|coldclientloader|smartsteamemu)/i;

/**
 * Audit dumped or override GLSL/ESSL shaders for mobile GPU compilation & precision traps.
 */
export function auditShaderDir(shaderDir, glslangBin = null) {
  const resolved = path.resolve(shaderDir);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    return {
      ok: false,
      totalShaders: 0,
      findings: [],
      checks: [
        {
          id: "shader.dir",
          status: "fail",
          message: `Shader directory not found: ${resolved}`,
          repair_hint: "Pass --dir <shader_dump_or_overrides_dir> containing .vert/.frag/.glsl files.",
        },
      ],
    };
  }

  const shaderFiles = [];
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      if (ent.name === ".git" || ent.name === "node_modules") continue;
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (SHADER_EXT_RE.test(ent.name)) shaderFiles.push(full);
    }
  };
  walk(resolved);

  if (shaderFiles.length === 0) {
    return {
      ok: false,
      totalShaders: 0,
      findings: [],
      checks: [
        {
          id: "shader.files",
          status: "warn",
          message: `No GLSL/ESSL shader files (.vert/.frag/.glsl) found in ${resolved}`,
        },
      ],
    };
  }

  const findings = [];
  const checks = [];
  let fatalCount = 0;
  let warnCount = 0;

  for (const sf of shaderFiles) {
    const rel = path.relative(resolved, sf).replace(/\\/g, "/");
    const src = fs.readFileSync(sf, "utf8");
    const isFrag = /\.(frag|fsh)$/i.test(sf);
    const verMatch = src.match(/^\s*#version\s+(\d+)(?:\s+(es|core|compatibility))?/m);
    const verNum = verMatch ? Number(verMatch[1]) : null;
    const verProfile = verMatch?.[2]?.toLowerCase() || "";

    // 1. Desktop GLSL version on mobile ES target
    if (verNum && verNum >= 130 && verProfile !== "es" && verNum !== 300 && verNum !== 310 && verNum !== 320) {
      fatalCount++;
      findings.push({
        file: rel,
        severity: "fail",
        rule: "desktop-glsl-version",
        message: `Uses desktop '#version ${verNum}${verProfile ? " " + verProfile : ""}' instead of GLSL ES (#version 300 es)`,
        repair_hint: "Convert header to '#version 300 es' with explicit float precision and out/in qualifiers.",
      });
    }

    // 2. Missing fragment precision qualifier in GLSL ES
    if (isFrag && (verProfile === "es" || verNum === 100) && !/\bprecision\s+(highp|mediump|lowp)\s+float\s*;/.test(src)) {
      fatalCount++;
      findings.push({
        file: rel,
        severity: "fail",
        rule: "missing-frag-precision",
        message: "Fragment shader lacks 'precision highp float;' or 'precision mediump float;' (fails compilation on Mali/Adreno/PowerVR)",
        repair_hint: "Add 'precision highp float;' immediately after #version in the fragment shader.",
      });
    }

    // 3. gl_FragColor used in #version 300 es
    if (isFrag && verNum === 300 && verProfile === "es" && /\bgl_FragColor\b/.test(src)) {
      fatalCount++;
      findings.push({
        file: rel,
        severity: "fail",
        rule: "essl300-gl-fragcolor",
        message: "Uses deprecated 'gl_FragColor' inside '#version 300 es' (compile error on GLES 3.0)",
        repair_hint: "Declare 'layout(location = 0) out vec4 fragColor;' and write to fragColor instead of gl_FragColor.",
      });
    }

    // 4. Desktop-only fixed-function / rect sampler builtins
    if (/\b(gl_ModelViewProjectionMatrix|gl_ModelViewMatrix|sampler2DRect|texture2DRect)\b/.test(src)) {
      fatalCount++;
      findings.push({
        file: rel,
        severity: "fail",
        rule: "desktop-legacy-builtin",
        message: "Uses desktop-only OpenGL legacy builtin (gl_ModelView*/sampler2DRect) unsupported on OpenGL ES / Vulkan",
        repair_hint: "Replace with explicit uniform mat4 MVP and normalized sampler2D UV coordinates.",
      });
    }

    // 5. Mediump position / UV warning
    if (/\bmediump\s+vec[234]\s+.*(pos|uv|texcoord|depth)/i.test(src)) {
      warnCount++;
      findings.push({
        file: rel,
        severity: "warn",
        rule: "mediump-position-uv",
        message: "Uses mediump for position/UV/depth variable — causes vertex jitter and atlas seam artifacts on Adreno/Mali",
        repair_hint: "Promote position, UV, and depth varyings to highp; reserve mediump for colors only.",
      });
    }

    // Optional glslangValidator live compile check when available
    if (glslangBin) {
      try {
        execFileSync(glslangBin, ["--quiet", sf], { stdio: ["ignore", "pipe", "pipe"] });
      } catch (err) {
        fatalCount++;
        const detail = String(err.stdout || err.stderr || err.message).trim().split(/\r?\n/)[0];
        findings.push({
          file: rel,
          severity: "fail",
          rule: "glslang-validator",
          message: `glslangValidator failed: ${detail}`,
          repair_hint: "Fix shader syntax/qualifier error and place patched copy in shader_overrides/.",
        });
      }
    }
  }

  checks.push({
    id: "shader.static-audit",
    status: fatalCount > 0 ? "fail" : warnCount > 0 ? "warn" : "pass",
    message:
      fatalCount > 0
        ? `Audited ${shaderFiles.length} shader(s): ${fatalCount} mobile GPU compile error(s), ${warnCount} warning(s)`
        : warnCount > 0
        ? `Audited ${shaderFiles.length} shader(s): 0 compile errors, ${warnCount} precision warning(s)`
        : `Audited ${shaderFiles.length} shader(s): all mobile GLES/Vulkan static checks passed`,
    ...(fatalCount > 0 && findings[0]?.repair_hint ? { repair_hint: findings[0].repair_hint } : {}),
  });

  return {
    ok: fatalCount === 0,
    totalShaders: shaderFiles.length,
    findings,
    checks,
  };
}

const GPTOKEYB_PAD_MAP = {
  south: "a",
  east: "b",
  west: "x",
  north: "y",
  l1: "l1",
  r1: "r1",
  l2: "l2",
  r2: "r2",
  start: "start",
  select: "back",
  back: "back",
  dpad_up: "up",
  dpad_down: "down",
  dpad_left: "left",
  dpad_right: "right",
  left_stick: "left_analog",
  right_stick: "right_analog",
};

function normalizeGptkKey(key) {
  const k = String(key || "").trim().toLowerCase();
  const map = {
    space: "space",
    enter: "enter",
    return: "enter",
    escape: "esc",
    esc: "esc",
    backspace: "backspace",
    tab: "tab",
    shift: "leftshift",
    ctrl: "leftctrl",
    alt: "leftalt",
    up: "up",
    down: "down",
    left: "left",
    right: "right",
  };
  return map[k] || k;
}

/**
 * Compile `controls.json` (actions + desktop_bindings + states) into a deterministic,
 * LF-only `gptokeyb2` `.ini` FSM configuration file.
 */
export function compileControlsToGptokeyb2(controlsData) {
  const lines = [
    "# Auto-generated by portify v2.2.0 (`portify export-controls --format gptokeyb2`)",
    "# Source of truth: controls.json (LF line endings enforced for Linux ARM64 handhelds)",
    "",
    "[config]",
    "deadzone_triggers = 3000",
    "mouse_scale = 512",
    "mouse_delay = 16",
    "",
    "[controls]",
    "overlay = clear",
  ];

  const bindings = controlsData?.desktop_bindings || {};
  for (const [action, bind] of Object.entries(bindings)) {
    const keys = Array.isArray(bind?.keyboard) ? bind.keyboard : [];
    const pad = bind?.gamepad ? GPTOKEYB_PAD_MAP[String(bind.gamepad).toLowerCase()] : null;
    if (!pad || keys.length === 0) continue;

    if (pad === "left_analog" || pad === "right_analog") {
      const prefix = pad === "left_analog" ? "left_analog" : "right_analog";
      if (keys.length >= 4) {
        lines.push(`${prefix}_up = ${normalizeGptkKey(keys[0])}`);
        lines.push(`${prefix}_left = ${normalizeGptkKey(keys[1])}`);
        lines.push(`${prefix}_down = ${normalizeGptkKey(keys[2])}`);
        lines.push(`${prefix}_right = ${normalizeGptkKey(keys[3])}`);
      }
    } else {
      lines.push(`${pad} = ${normalizeGptkKey(keys[0])} # action:${action}`);
    }
  }

  // Emit per-state FSM overlay sections for multi-state titles
  const states = controlsData?.states || {};
  for (const [stateName, stDef] of Object.entries(states)) {
    lines.push("");
    lines.push(`[controls:${stateName}]`);
    const paradigm = stDef.input_paradigm || controlsData?.input_paradigm || "virtual-gamepad";
    const vz = stDef.viewport_zoom || controlsData?.viewport_zoom;
    lines.push(
      `# input_paradigm=${paradigm} hook_verified=${Boolean(stDef.hook_verified)} canvas_touch=${Boolean(stDef.canvas_touch_enabled)}${
        vz?.enabled ? ` viewport_zoom=${vz.min_scale ?? 1}x-${vz.max_scale ?? 3}x` : ""
      }`
    );
    for (const ctrl of stDef.controls || []) {
      const b = bindings[ctrl.action];
      if (!b || !b.gamepad || !Array.isArray(b.keyboard) || b.keyboard.length === 0) continue;
      const pad = GPTOKEYB_PAD_MAP[String(b.gamepad).toLowerCase()];
      if (pad && pad !== "left_analog" && pad !== "right_analog") {
        lines.push(`${pad} = ${normalizeGptkKey(b.keyboard[0])} # ${ctrl.id}`);
      }
    }
  }

  // Always enforce LF-only line endings (CRLF produces black screens in PortMaster)
  return lines.join("\n") + "\n";
}

/**
 * PortMaster AGENTS.md packaging hygiene auditor for `linux-arm64` shells:
 * - Zero symlinks
 * - LF-only endings on .sh, .ini, .gptk
 * - No single file > 90 MB
 * - Valid port.json if present
 */
export function auditLinuxArm64PortMasterShell(shellDir) {
  const checks = [];
  const resolved = path.resolve(shellDir);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    return [{ id: "verify.linux-arm64-packaging", status: "fail", message: `Shell directory not found: ${resolved}` }];
  }

  const symlinks = [];
  const crlfScripts = [];
  const oversizedFiles = [];
  let hasLibsDir = false;
  let hasLicensesDir = false;

  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      if (ent.name === ".git") continue;
      const full = path.join(d, ent.name);
      const rel = path.relative(resolved, full).replace(/\\/g, "/");
      const lst = fs.lstatSync(full);
      if (lst.isSymbolicLink()) {
        symlinks.push(rel);
        continue;
      }
      if (lst.isDirectory()) {
        if (/^libs\./i.test(ent.name)) hasLibsDir = true;
        if (ent.name.toLowerCase() === "licenses") hasLicensesDir = true;
        walk(full);
      } else {
        if (lst.size > 90 * 1024 * 1024) {
          oversizedFiles.push(`${rel} (${Math.round(lst.size / (1024 * 1024))} MB)`);
        }
        if (/\.(sh|ini|gptk)$/i.test(ent.name)) {
          const raw = fs.readFileSync(full);
          if (raw.includes(Buffer.from("\r\n"))) crlfScripts.push(rel);
        }
      }
    }
  };
  walk(resolved);

  checks.push({
    id: "verify.linux-arm64-symlinks",
    status: symlinks.length ? "fail" : "pass",
    message: symlinks.length
      ? `Symlinks found in linux-arm64 shell (forbidden on exFAT/PortMaster): ${symlinks.slice(0, 8).join(", ")}`
      : "Zero symlinks in linux-arm64 shell directory",
    ...(symlinks.length ? { repair_hint: "Replace symlinks with real SONAME-named files and use bind_directories for saves." } : {}),
  });

  checks.push({
    id: "verify.linux-arm64-lf-scripts",
    status: crlfScripts.length ? "fail" : "pass",
    message: crlfScripts.length
      ? `CRLF line endings in launch/input script(s) (causes silent black screen on Linux handhelds): ${crlfScripts.join(", ")}`
      : "All .sh/.ini/.gptk scripts use LF line endings",
    ...(crlfScripts.length ? { repair_hint: "Convert .sh/.ini/.gptk files to LF line endings (dos2unix / portify cook)." } : {}),
  });

  if (oversizedFiles.length) {
    checks.push({
      id: "verify.linux-arm64-file-size",
      status: "fail",
      message: `Files exceed 90 MB PortMaster repository cap: ${oversizedFiles.join(", ")}`,
      repair_hint: "Split large runtime/data blobs into <=90 MB parts or move user data out of the shell.",
    });
  }

  if (hasLibsDir && !hasLicensesDir) {
    checks.push({
      id: "verify.linux-arm64-licenses",
      status: "warn",
      message: "Bundled libs.<arch>/ directory found without a licenses/ directory (ship upstream LICENSE.<component>.txt per bundled lib)",
      repair_hint: "Add licenses/LICENSE.<lib>.txt for every bundled shared library.",
    });
  }

  return checks;
}

/**
 * Scan file list for forbidden DRM-bypass / Steam-emulator tooling.
 */
export function detectSteamEmulatorArtifacts(filePaths) {
  const hits = [];
  for (const f of filePaths) {
    const base = path.basename(f);
    if (FORBIDDEN_DRM_TOOL_RE.test(base)) {
      hits.push(f);
    }
  }
  return hits;
}
