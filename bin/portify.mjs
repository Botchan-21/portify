#!/usr/bin/env node
/**
 * portify CLI (v2.2.0)
 * Deterministic, schema-validated gated game porting pipeline:
 *   init | doctor | runtime | validate | verify | shader-audit | cook | recipe | export-controls | visual | diverge | matrix | loc | patch-check | selftest | trace | pivot | report
 *
 * Exit codes:
 *   0 = PASSED
 *   1 = FAILED
 *   2 = CLI usage / invalid lane or target error
 *   3 = INCOMPLETE (required checks skipped, review required, or missing runtime input)
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  VALID_PATHS,
  VALID_TARGETS,
  VALID_PACKAGING_MODES,
  readJsonSafe,
  loadSchema,
  validateAgainstJsonSchema,
  validateProjectContracts,
  validateReceiptObject,
} from "../lib/schema.mjs";
import {
  listZipEntries,
  extractZipEntries,
  inspectElfFile,
  inspectNativeBinary,
  auditElfDependencyClosure,
  inspectPeDetails,
} from "../lib/archive-elf.mjs";
import {
  sleepMs,
  selectAdbSerial,
  findPackageProcesses,
  inspectExitInfo,
  inspectCrashBuffer,
  parsePortifyTraceLog,
  runAdbLifecycleTorture,
} from "../lib/adb.mjs";
import {
  decodePng,
  encodePng,
  frameStats,
  frameDiffRatio,
  classifyFrame,
  blockGridParity,
  findFirstDivergence,
} from "../lib/visual.mjs";
import {
  MATRIX_GATES,
  VALID_GATE_STATUSES,
  createDefaultMatrix,
  updateMatrix,
  recomputePlayableOk,
  annotateMatrixStaleness,
  parseHealthLog,
  evaluateHealthSamples,
  parseStubDebt,
  matchFailurePatterns,
} from "../lib/matrix.mjs";
import {
  createLocalizationScaffold,
  verifyLocalization,
  measureEncodedBytes,
} from "../lib/localization.mjs";
import {
  walkFiles,
  detectCommercialBinaryMagic,
  scanSourceGameDir,
  inspectGameMakerArchive,
} from "../lib/probes.mjs";
import { analyzePivot } from "../lib/pivot.mjs";
import {
  loadRuntimeRegistry,
  matchRuntimeForDetection,
  evaluateFootprintAgainstTiers,
  computeFeasibilityScores,
} from "../lib/runtime.mjs";
import {
  auditShaderDir,
  compileControlsToGptokeyb2,
  auditLinuxArm64PortMasterShell,
  detectSteamEmulatorArtifacts,
} from "../lib/tooling.mjs";
import { cookDirectory, normalizeCrlfBuffer } from "../templates/cooker/cook-manifest.mjs";
import { generateRecipeGame } from "../lib/recipe.mjs";

export { inspectExitInfo };

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORTIFY_ROOT = path.resolve(__dirname, "..");
const VERSION = "2.2.0";
const IS_WIN = process.platform === "win32";
const EXEC_MAX_BUFFER = 32 * 1024 * 1024;

const VALID_LANES = ["headless", "adb", "avd", "pc", "parity"];
const GENERIC_APP_NAMES = new Set([
  "android app",
  "unity player",
  "godot",
  "my application",
  "app",
  "game",
  "port",
  "shell",
]);
const COMMERCIAL_ASSET_REGEX =
  /\.(iso|cue|pck|rgss3a|rgss2a|rgssad|rpgmvp|rpgmvo|xex|z64|v64|n64|gcm|rvz|wia|cso|chd|pbp|pmf|at3|wad|nsp|xci|3ds|cia|nds|gba|sfc|smc|nes|wbfs|ciso|cpk|usm)$/i;
const GENERIC_BINARY_EXT_REGEX = /\.(bin|dat|pak|utoc|ucas)$/i;
const CLEAN_SHELL_IGNORED_DIRS = new Set([".git"]);
const SHELL_TEMPLATE_MAP = {
  rpgmv: "rpgmv-webview",
  godot4: "godot4-decoupled",
  godot3: "godot3-decoupled",
  mkxpz: "mkxpz-rgss3",
  gamemaker: "gamemaker-runner",
  fna: "fna-monogame-sdl3",
  love2d: "love2d-decoupled",
  renpy: "renpy-decoupled",
  portmaster: "linux-arm64-portmaster",
};

/**
 * Three-state gate aggregator: skip/warn on required checks is NEVER equal to pass.
 */
export function overall(required, checks) {
  const by = new Map(checks.map((c) => [c.id, c.status]));
  if (checks.some((c) => c.status === "fail")) return "FAILED";
  if (!Array.isArray(required) || required.length === 0) return "INCOMPLETE";
  if (required.some((id) => by.get(id) !== "pass")) return "INCOMPLETE";
  return "PASSED";
}

function exitCodeForResult(result) {
  if (result === "PASSED") return 0;
  if (result === "INCOMPLETE") return 3;
  return 1;
}

export function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "-h" || token === "--help") {
      args.help = true;
    } else if (token === "-v" || token === "--version") {
      args.version = true;
    } else if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      if (eqIdx > 2) {
        args[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        const nextIsFlag = next !== undefined && next.startsWith("--");
        if (next === undefined || nextIsFlag) {
          args[key] = true;
        } else {
          args[key] = next;
          i++;
        }
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

function sha256(content) {
  return crypto.createHash("sha256").update(content).digest("hex");
}

function sha256File(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(64 * 1024);
    while (true) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      hash.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

const NON_SOURCE_GIT_EXCLUDES = [
  ":(exclude)receipts",
  ":(exclude)receipts/**",
  ":(exclude)verification-matrix.json",
  ":(exclude)*dashboard*.html",
];

function getGitInfo(dir) {
  try {
    const commit = execFileSync("git", ["-C", dir, "rev-parse", "--short", "HEAD"], {
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
    let status = "";
    try {
      status = execFileSync("git", ["-C", dir, "status", "--porcelain", "--", ".", ...NON_SOURCE_GIT_EXCLUDES], {
        stdio: ["ignore", "pipe", "ignore"],
      })
        .toString()
        .trim();
    } catch {
      status = execFileSync("git", ["-C", dir, "status", "--porcelain", "--", "."], {
        stdio: ["ignore", "pipe", "ignore"],
      })
        .toString()
        .trim();
    }
    return { commit, dirty: status.length > 0 };
  } catch {
    return { commit: "untracked", dirty: false };
  }
}

/**
 * Determine whether project contracts or source files inside `projectDir` changed between `recordedCommit`
 * and `currentCommit` (ignoring generated receipts, matrix, and HTML reports so committing receipts
 * never self-invalidates them!).
 */
function isCommitStaleForProject(projectDir, recordedCommit, currentCommit) {
  if (!recordedCommit || !currentCommit || recordedCommit === "untracked" || currentCommit === "untracked") {
    return false;
  }
  if (recordedCommit === currentCommit) return false;
  try {
    execFileSync(
      "git",
      ["-C", projectDir, "diff", "--quiet", recordedCommit, currentCommit, "--", ".", ...NON_SOURCE_GIT_EXCLUDES],
      { stdio: "ignore" }
    );
    return false;
  } catch {
    return true;
  }
}

function compareSemverDesc(a, b) {
  const pa = a.split(/[^0-9]+/).map((n) => parseInt(n, 10) || 0);
  const pb = b.split(/[^0-9]+/).map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    if ((pb[i] || 0) !== (pa[i] || 0)) return (pb[i] || 0) - (pa[i] || 0);
  }
  return b.localeCompare(a);
}

function getAndroidSdkRoots() {
  const roots = new Set();
  for (const envKey of ["ANDROID_HOME", "ANDROID_SDK_ROOT"]) {
    if (process.env[envKey]) roots.add(process.env[envKey]);
  }
  if (IS_WIN && process.env.LOCALAPPDATA) {
    roots.add(path.join(process.env.LOCALAPPDATA, "Android", "Sdk"));
  }
  const home = os.homedir();
  roots.add(path.join(home, "Android", "Sdk"));
  roots.add(path.join(home, "Library", "Android", "sdk"));
  return [...roots].filter((r) => fs.existsSync(r));
}

function resolveTool(toolName) {
  const exe = IS_WIN ? `${toolName}.exe` : toolName;
  try {
    const finder = IS_WIN ? "where" : "which";
    const out = execFileSync(finder, [exe], { stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim()
      .split(/\r?\n/)[0];
    if (out && fs.existsSync(out.trim())) return out.trim();
  } catch {}

  for (const sdk of getAndroidSdkRoots()) {
    if (toolName === "adb") {
      const p = path.join(sdk, "platform-tools", exe);
      if (fs.existsSync(p)) return p;
    }
    if (toolName === "zipalign" || toolName === "apksigner" || toolName === "aapt2") {
      const btDir = path.join(sdk, "build-tools");
      if (fs.existsSync(btDir)) {
        for (const v of fs.readdirSync(btDir).sort(compareSemverDesc)) {
          const p = path.join(btDir, v, exe);
          if (fs.existsSync(p)) return p;
          if (IS_WIN && toolName === "apksigner") {
            const bat = path.join(btDir, v, "apksigner.bat");
            if (fs.existsSync(bat)) return bat;
          }
        }
      }
    }
    if (toolName === "llvm-objdump") {
      const ndkDir = path.join(sdk, "ndk");
      if (fs.existsSync(ndkDir)) {
        for (const v of fs.readdirSync(ndkDir).sort(compareSemverDesc)) {
          const prebuilt = path.join(ndkDir, v, "toolchains", "llvm", "prebuilt");
          if (fs.existsSync(prebuilt)) {
            for (const host of fs.readdirSync(prebuilt)) {
              const p = path.join(prebuilt, host, "bin", exe);
              if (fs.existsSync(p)) return p;
            }
          }
        }
      }
    }
  }
  return null;
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else if (!fs.existsSync(d)) fs.copyFileSync(s, d);
  }
}

function computeReceiptDigest(receiptObj) {
  const body = { ...receiptObj };
  delete body.digest_sha256;
  delete body.file;
  delete body.integrity;
  return sha256(JSON.stringify(body, null, 2));
}

function writeReceipt(projectDir, filename, payload) {
  const receiptsDir = path.join(projectDir, "receipts");
  fs.mkdirSync(receiptsDir, { recursive: true });
  const git = getGitInfo(projectDir);
  const body = {
    schema_version: "1.0",
    portify_version: VERSION,
    repo_commit: git.commit,
    repo_dirty: git.dirty,
    ...payload,
  };
  delete body.digest_sha256;
  const receipt = { ...body, digest_sha256: computeReceiptDigest(body) };

  // Enforce authoritative receipt schema on every write — prevents future schema drift!
  const schemaErrs = validateReceiptObject(PORTIFY_ROOT, receipt);
  if (schemaErrs.length > 0) {
    throw new Error(`Internal receipt schema violation in ${filename}: ${schemaErrs.join("; ")}`);
  }

  const outPath = path.join(receiptsDir, filename);
  fs.writeFileSync(outPath, JSON.stringify(receipt, null, 2) + "\n", "utf8");
  return { outPath, receipt };
}

function tokenizeName(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !["game", "port", "android", "data", "demo", "the"].includes(t));
}

function cmdInit(args) {
  const dir = path.resolve(args.dir || "./ports/new-port");
  const id = args.id || path.basename(dir);
  const from = args.from || "ps2";
  const to = args.to || "android-arm64";
  if (!VALID_TARGETS.includes(to)) {
    console.error(`Unknown --to target '${to}'. Valid targets: ${VALID_TARGETS.join(", ")}`);
    process.exit(2);
  }
  const selectedPath = args.path ? String(args.path) : "decomp-reimpl";
  if (!VALID_PATHS.includes(selectedPath)) {
    console.error(`Unknown --path '${selectedPath}'. Valid paths: ${VALID_PATHS.join(", ")}`);
    process.exit(2);
  }
  const mode = args.mode ? String(args.mode) : "decoupled-shell";
  if (!VALID_PACKAGING_MODES.includes(mode)) {
    console.error(`Unknown --mode '${mode}'. Valid modes: ${VALID_PACKAGING_MODES.join(", ")}`);
    process.exit(2);
  }
  const templateKey = args.template ? String(args.template).toLowerCase() : null;
  if (templateKey && !SHELL_TEMPLATE_MAP[templateKey]) {
    console.error(`Unknown --template '${templateKey}'. Supported: ${Object.keys(SHELL_TEMPLATE_MAP).join(", ")}`);
    process.exit(2);
  }

  fs.mkdirSync(path.join(dir, "receipts"), { recursive: true });
  const isAndroid = to === "android-arm64" || to === "android-armv7-legacy";

  const plan = {
    schema_version: "1.0",
    game_id: id,
    game_title: id,
    source_platform: from,
    target_platform: to,
    selected_path: selectedPath,
    alternative_paths: VALID_PATHS.filter((p) => p !== selectedPath).map((p) => ({
      path: p,
      feasibility: p === "embedded-emulator" ? "viable" : "experimental",
      effort: "medium",
      summary: `Alternative ${p} pathway (audit required before switching).`,
      blockers: [],
      steps: [],
    })),
    packaging: {
      mode,
      distribution:
        to === "android-arm64"
          ? "android-sideload-apk-arm64"
          : to === "android-armv7-legacy"
          ? "android-sideload-apk-armv7-legacy"
          : "pc-portable",
      package_name: `id.portify.${id.replace(/[^a-z0-9]/gi, "").toLowerCase() || "game"}`,
      app_name: id,
      icon_source: "Extract original game icon from game executable/assets at build time",
      shell_dir: templateKey ? "shell" : ".",
      ...(isAndroid ? { min_sdk: to === "android-armv7-legacy" ? 21 : 26, target_sdk: to === "android-armv7-legacy" ? 28 : 35 } : {}),
      page_size_16kb: to === "android-arm64",
      offline_by_design: true,
      cooker_location: mode === "decoupled-shell" ? "pc-companion-pack" : "pc-build-time",
    },
    graphics: {
      backend: to === "macos-arm64" ? "metal" : "vulkan",
      texture_target: isAndroid ? "ktx2-uastc" : "bcn",
      shader_pipeline: "source -> glslang/DXC -> SPIR-V -> Vulkan",
      pipeline_cache: true,
    },
    pal_vfs: {
      pal_base:
        templateKey === "rpgmv"
          ? "capacitor"
          : templateKey === "godot4" || templateKey === "godot3"
          ? "godot"
          : templateKey === "mkxpz"
          ? "mkxp-z"
          : templateKey === "gamemaker"
          ? "gmloader-next"
          : templateKey === "fna"
          ? "fna"
          : templateKey === "love2d"
          ? "love2d"
          : templateKey === "renpy"
          ? "renpy"
          : "sdl3",
      case_insensitive_vfs: true,
      atomic_saves: true,
      thermal_scaling: isAndroid,
    },
    milestones: [
      { id: "M0", title: "Doctor & PC Baseline Build", gate: "portify doctor feasible + PC build passes", status: "pending" },
      { id: "M1", title: "PAL & VFS Boot", gate: "Main menu boots on target platform", status: "pending" },
      { id: "M2", title: "Renderer & Shaders", gate: "One level renders cleanly across target GPUs", status: "pending" },
      { id: "M3", title: "Lifecycle, Saves & Cooker", gate: "8-point torture tests + reproducible import SHA-256", status: "pending" },
      { id: "M4", title: "Verified Controls & Pivot", gate: "Game completable via controls + port-profile.json extracted", status: "pending" },
    ],
  };

  const git = getGitInfo(dir);
  const profile = {
    schema_version: "1.0",
    game: { id, title: id, code_origin: "source", license: "UNKNOWN" },
    baseline: { repo_commit: git.commit, toolchain: { ndk: "r28", sdl: "3" } },
    ports: [{ from, to, path: selectedPath, status: "in_progress", recorded_at: new Date().toISOString().slice(0, 10) }],
    layers: [
      { name: "game_logic", portability: "unknown", evidence: [] },
      { name: "renderer", api: "unknown", portability: "unknown", evidence: [] },
      { name: "window_input", portability: "platform_specific", evidence: [] },
      { name: "audio", portability: "unknown", evidence: [] },
      { name: "vfs_saves", portability: "adapt", evidence: [] },
    ],
    assumptions: [{ claim: "little_endian", verified: false }],
    dependencies: [],
    patches: [],
    assets: { manifest: "assets.manifest.json", profiles: [] },
  };

  const controls = {
    schema_version: "1.0",
    hook_policy: "verified-runtime-stack",
    runtime_rules: {
      lock_pointer_per_control: true,
      release_all_on_state_change: true,
      auto_hide_on_gamepad: true,
      min_touch_target_dp: 48,
    },
    actions: ["move", "confirm", "cancel", "menu"],
    desktop_bindings: {
      move: { keyboard: ["W", "A", "S", "D"], gamepad: "left_stick" },
      confirm: { keyboard: ["Space", "Enter"], gamepad: "south" },
      cancel: { keyboard: ["Escape", "Backspace"], gamepad: "east" },
      menu: { keyboard: ["Tab"], gamepad: "start" },
    },
    states: {
      gameplay: {
        hook_verified: false,
        hook_symbol: "TBD_verify_via_portify_trace",
        canvas_touch_enabled: false,
        controls: [
          { id: "stick_move", label: "Move", type: "stick", action: "move", anchor: "bottom-left", x: 96, y: 96, size: 128 },
          { id: "btn_confirm", label: "A", type: "button", action: "confirm", anchor: "bottom-right", x: 84, y: 80, size: 68 },
          { id: "btn_cancel", label: "B", type: "button", action: "cancel", anchor: "bottom-right", x: 168, y: 112, size: 60 },
          { id: "btn_menu", label: "Menu", type: "button", action: "menu", anchor: "top-right", x: 48, y: 36, size: 52 },
        ],
      },
      menu: {
        hook_verified: false,
        hook_symbol: "TBD_verify_via_portify_trace",
        canvas_touch_enabled: true,
        controls: [
          { id: "direct_ui", label: "Direct Touch", type: "direct-touch", action: "confirm", anchor: "full-screen" },
          { id: "btn_back", label: "Back", type: "button", action: "cancel", anchor: "top-left", x: 48, y: 36, size: 52 },
        ],
      },
    },
  };

  fs.writeFileSync(path.join(dir, "port-plan.json"), JSON.stringify(plan, null, 2) + "\n");
  fs.writeFileSync(path.join(dir, "port-profile.json"), JSON.stringify(profile, null, 2) + "\n");
  fs.writeFileSync(path.join(dir, "controls.json"), JSON.stringify(controls, null, 2) + "\n");
  const recipe = generateRecipeGame({ plan, profile, portifyVersion: VERSION });
  fs.writeFileSync(path.join(dir, "recipegame.json"), JSON.stringify(recipe, null, 2) + "\n");

  for (const [tpl, dest] of [
    ["HANDOFF.template.md", "HANDOFF.md"],
    ["MEMORY.template.md", "MEMORY.md"],
  ]) {
    const src = path.join(PORTIFY_ROOT, "templates", tpl);
    if (fs.existsSync(src) && !fs.existsSync(path.join(dir, dest))) {
      fs.copyFileSync(src, path.join(dir, dest));
    }
  }

  // Copy drop-in native C/C++ instrumentation SDK header for native/recomp/decomp paths
  if (["static-recomp", "decomp-reimpl", "engine-rebuild"].includes(selectedPath)) {
    const palHdr = path.join(PORTIFY_ROOT, "templates", "sdk", "portify_pal.h");
    if (fs.existsSync(palHdr)) {
      const includeDir = path.join(dir, "include");
      fs.mkdirSync(includeDir, { recursive: true });
      const destHdr = path.join(includeDir, "portify_pal.h");
      if (!fs.existsSync(destHdr)) fs.copyFileSync(palHdr, destHdr);
    }
  }

  if (templateKey) {
    const tplFolder = SHELL_TEMPLATE_MAP[templateKey];
    const tplSrc = path.join(PORTIFY_ROOT, "templates", "shells", tplFolder);
    if (fs.existsSync(tplSrc)) {
      copyDirRecursive(tplSrc, path.join(dir, "shell"));
      console.log(`[portify init] Copied starter shell template '${tplFolder}' -> ${path.join(dir, "shell")}`);
    }
  }

  console.log(`[portify init] Initialized porting workspace at ${dir}`);
}

function cmdDoctor(args) {
  const projectDir = path.resolve(args.project || ".");
  const { checks, plan, profile } = validateProjectContracts(PORTIFY_ROOT, projectDir);
  let feasibility = "feasible";

  if (profile && plan) {
    if (profile.game.code_origin === "binary_only" && plan.selected_path === "decomp-reimpl") {
      if (feasibility === "feasible") feasibility = "conditional";
      checks.push({
        id: "doctor.code-origin",
        status: "warn",
        message:
          "code_origin is 'binary_only' with path 'decomp-reimpl' — valid for clean-room engine reimplementation (consider setting code_origin: 'clean_room_reimpl' once engine scaffold exists).",
      });
    } else if (
      profile.game.code_origin === "binary_only" &&
      !["embedded-emulator", "static-recomp", "engine-runtime-swap"].includes(plan.selected_path)
    ) {
      feasibility = "infeasible";
      checks.push({
        id: "doctor.code-origin",
        status: "fail",
        message:
          "code_origin is 'binary_only' without decomp/recomp/runtime-swap; switch selected_path to 'embedded-emulator', 'static-recomp', 'engine-runtime-swap', or 'decomp-reimpl' (clean-room).",
      });
    } else {
      checks.push({
        id: "doctor.code-origin",
        status: "pass",
        message: `code_origin '${profile.game.code_origin}' compatible with path '${plan.selected_path}'`,
      });
    }

    const incompatDeps = (profile.dependencies || []).filter((d) => d.arm64 === "incompatible");
    const unverifiedDeps = (profile.dependencies || []).filter((d) => d.arm64 === "unverified");
    if (incompatDeps.length > 0 && plan.target_platform === "android-arm64") {
      feasibility = "conditional";
      checks.push({
        id: "doctor.arm64-deps",
        status: "warn",
        message: `Incompatible arm64 dependencies (${incompatDeps.map((d) => d.name).join(", ")}). Gate 1 Constraint Relaxation: keep arm64-v8a (embedded-emulator) OR explicitly relax target_platform to 'android-armv7-legacy' (32-bit, 4 KB, legacy devices only).`,
      });
    } else if (incompatDeps.length > 0 && plan.target_platform === "android-armv7-legacy") {
      if (feasibility === "feasible") feasibility = "conditional";
      checks.push({
        id: "doctor.arm64-deps",
        status: "warn",
        message: `Legacy 32-bit relaxation active (android-armv7-legacy); arm64-incompatible deps (${incompatDeps.map((d) => d.name).join(", ")}) permitted for 32-bit sideload only.`,
      });
    } else if (unverifiedDeps.length > 0) {
      if (feasibility === "feasible") feasibility = "conditional";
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
  if (args.source) {
    const resolvedSrc = path.resolve(args.source);
    if (plan) {
      const planTokens = new Set([...tokenizeName(plan.game_id), ...tokenizeName(plan.game_title)]);
      const srcBase = path.basename(resolvedSrc, path.extname(resolvedSrc));
      const srcTokens = tokenizeName(srcBase);
      if (planTokens.size > 0 && srcTokens.length > 0 && !srcTokens.some((t) => planTokens.has(t))) {
        if (feasibility === "feasible") feasibility = "conditional";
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
      feasibility = "infeasible";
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
      if (feasibility === "feasible") feasibility = "conditional";
    }
    if (scanRes.forceConditional && feasibility === "feasible") {
      feasibility = "conditional";
    }
  }

  const files = walkFiles(projectDir, 4);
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
      const txt = fs.readFileSync(f, "utf8");
      if (/\b4096\b/.test(txt) && /(page|mmap|align|alloc)/i.test(txt)) hardcoded4096.push(rel);
      if (/DXBC/i.test(txt) && /shader/i.test(txt)) dxbcHits.push(rel);
      if (/\bstatx\s*\(/.test(txt)) statxHits.push(rel);
    } else if (/\.(tsv|csv|ini)$/i.test(f)) {
      const raw = fs.readFileSync(f);
      if (raw.includes(Buffer.from("\r\n"))) crlfTables.push(rel);
    } else if (/AndroidManifest\.xml$/i.test(f)) {
      const txt = fs.readFileSync(f, "utf8");
      if (/android:largeHeap\s*=\s*["']true["']/i.test(txt)) largeHeapHits.push(rel);
      // Detect Android kernel AF_INET network paradox: stripping INTERNET while enabling cleartext loopback server without VirtualHttpsVfsIntercept
      const stripsInternet = /android\.permission\.INTERNET[^>]*tools:node\s*=\s*["']remove["']/i.test(txt);
      const siblingFiles = walkFiles(path.dirname(f), 3);
      const usesServerSocket = siblingFiles.some(
        (sf) => /\.(kt|java)$/i.test(sf) && /ServerSocket\s*\(/.test(fs.readFileSync(sf, "utf8"))
      );
      const hasVirtualHttps = siblingFiles.some((sf) => /VirtualHttpsVfsIntercept/i.test(path.basename(sf)));
      if (stripsInternet && usesServerSocket && !hasVirtualHttps) {
        manifestNetworkParadox.push(rel);
      }
    } else if (path.basename(f).toLowerCase() === "libvulkan.so") {
      libvulkanHits.push(rel);
    }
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
    if (feasibility === "feasible") feasibility = "conditional";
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

  const detectedEngineMsgs = checks.filter((c) => c.id.startsWith("doctor.source-")).map((c) => c.message);
  const matchedPatterns = matchFailurePatterns(PORTIFY_ROOT, {
    sourcePlatform: plan?.source_platform,
    chosenPath: plan?.selected_path,
    detectedEngines: detectedEngineMsgs,
  });
  if (matchedPatterns.length > 0) {
    checks.push({
      id: "doctor.failure-patterns",
      status: "warn",
      message: `Matched ${matchedPatterns.length} historical failure pattern(s): ${matchedPatterns.map((p) => p.id).join(", ")}`,
    });
  }

  // v2.0.0 Runtime Registry match, SoC Memory-Tier evaluation & Quantitative Feasibility Scorer
  let runtimeMatches = [];
  let socTierReport = [];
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

  const required = ["schema.port-plan", "schema.port-profile", "schema.controls", "doctor.vfs-case-collisions"];
  const result = feasibility === "infeasible" ? "FAILED" : overall(required, checks);
  const { outPath, receipt } = writeReceipt(projectDir, "gate-doctor.json", {
    command: "doctor",
    lane: "static",
    timestamp: new Date().toISOString(),
    feasibility,
    result,
    passed: result === "PASSED",
    required_checks: required,
    feasibility_scores: feasibilityScores,
    ...(runtimeMatches.length > 0 ? { runtime_matches: runtimeMatches } : {}),
    ...(socTierReport.length > 0 ? { soc_tier_report: socTierReport } : {}),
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
  process.exitCode = exitCodeForResult(result);
}

function cmdValidate(args) {
  const projectDir = path.resolve(args.project || ".");
  const { checks } = validateProjectContracts(PORTIFY_ROOT, projectDir);
  const required = ["schema.port-plan", "schema.port-profile", "schema.controls"];
  for (const optId of ["schema.checkpoints", "schema.matrix", "schema.localization", "schema.recipegame"]) {
    if (checks.some((c) => c.id === optId)) required.push(optId);
  }
  const result = overall(required, checks);
  const { outPath, receipt } = writeReceipt(projectDir, "gate-validate.json", {
    command: "validate",
    lane: "static",
    timestamp: new Date().toISOString(),
    result,
    passed: result === "PASSED",
    required_checks: required,
    checks,
    artifacts: ["port-plan.json", "port-profile.json", "controls.json"],
  });
  printSummary("validate", receipt, outPath);
  process.exitCode = exitCodeForResult(result);
}

function runAndroidDeviceLane({ lane, args, projectDir, plan, checks, required, apkSha, gitCommit }) {
  const isAvd = lane === "avd";
  required.push("verify.adb-device", "verify.adb-package", "verify.adb-alive", "verify.adb-crash-buffer", "verify.adb-exit-info");
  if (isAvd && plan?.packaging?.page_size_16kb !== false) {
    required.push("verify.avd-16kb-page");
  }
  let deviceSerial = null;
  let tortureResults = undefined;

  const adbBin = resolveTool("adb");
  if (!adbBin) {
    checks.push({ id: "verify.adb-device", status: "fail", message: "adb not found in PATH or Android SDK platform-tools" });
    return { deviceSerial, tortureResults };
  }

  try {
    const devSel = selectAdbSerial(adbBin, args.serial, isAvd);
    if (!devSel.ok) {
      checks.push({
        id: "verify.adb-device",
        status: isAvd && !args.serial ? "skip" : "fail",
        message: devSel.error,
      });
      return { deviceSerial, tortureResults };
    }

    deviceSerial = devSel.serial;
    const pageSizeStr = execFileSync(adbBin, ["-s", deviceSerial, "shell", "getconf", "PAGE_SIZE"], {
      maxBuffer: EXEC_MAX_BUFFER,
    })
      .toString()
      .trim();
    const pageSize = Number(pageSizeStr) || 0;
    const note = devSel.note ? ` (${devSel.note})` : "";
    checks.push({
      id: "verify.adb-device",
      status: "pass",
      message: `Connected ${isAvd ? "AVD" : "device"} ${deviceSerial}, PAGE_SIZE=${pageSizeStr}${note}`,
    });

    if (isAvd && plan?.packaging?.page_size_16kb !== false) {
      checks.push({
        id: "verify.avd-16kb-page",
        status: pageSize >= 16384 ? "pass" : "warn",
        message:
          pageSize >= 16384
            ? `AVD kernel confirmed running 16 KB page size (PAGE_SIZE=${pageSize})`
            : `AVD is running ${pageSize || pageSizeStr}-byte pages; boot an Android 15+ 16 KB system image to prove 16 KB runtime safety`,
        ...(pageSize < 16384 ? { repair_hint: "Select an Android 15/16/17 google_apis_ps16k arm64-v8a AVD image." } : {}),
      });
    }

    const pkg = args.package || plan?.packaging?.package_name;
    if (!pkg) {
      checks.push({ id: "verify.adb-package", status: "fail", message: "Missing --package <pkg> and packaging.package_name in port-plan.json" });
      return { deviceSerial, tortureResults };
    }

    const pmOut = execFileSync(adbBin, ["-s", deviceSerial, "shell", "pm", "path", pkg], {
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: EXEC_MAX_BUFFER,
    })
      .toString()
      .trim();
    if (!pmOut.includes("package:")) {
      checks.push({ id: "verify.adb-package", status: "fail", message: `Package '${pkg}' is not installed on ${deviceSerial}` });
      return { deviceSerial, tortureResults };
    }
    checks.push({ id: "verify.adb-package", status: "pass", message: `Package '${pkg}' installed (${pmOut.split(/\r?\n/)[0]})` });

    const waitSec = args.wait !== undefined ? Number(args.wait) : 3;
    let launchTimestampMs = 0;
    try {
      execFileSync(adbBin, ["-s", deviceSerial, "logcat", "-c"], { stdio: "ignore" });
    } catch {}

    if (args.launch) {
      try {
        const devSec = Number(
          execFileSync(adbBin, ["-s", deviceSerial, "shell", "date", "+%s"], { stdio: ["ignore", "pipe", "ignore"] })
            .toString()
            .trim()
        );
        launchTimestampMs = Number.isFinite(devSec) && devSec > 1e9 ? devSec * 1000 - 2000 : Date.now() - 2000;
      } catch {
        launchTimestampMs = Date.now() - 2000;
      }
      try {
        execFileSync(adbBin, ["-s", deviceSerial, "shell", "am", "force-stop", pkg], { stdio: "ignore" });
      } catch {}
      try {
        execFileSync(
          adbBin,
          ["-s", deviceSerial, "shell", "monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1"],
          { stdio: "ignore" }
        );
        checks.push({ id: "verify.adb-launch", status: "pass", message: `Force-stopped and launched '${pkg}'` });
      } catch (e) {
        checks.push({ id: "verify.adb-launch", status: "fail", message: `Launch command failed for '${pkg}': ${e.message}` });
      }
      sleepMs(Math.max(0, waitSec) * 1000);
    }

    // Multi-process discovery (`<pkg>` AND `<pkg>:godot`, `<pkg>:unity`, etc.)
    const procs = findPackageProcesses(adbBin, deviceSerial, pkg);
    if (procs.length === 0) {
      checks.push({
        id: "verify.adb-alive",
        status: "fail",
        message: `No running process found for '${pkg}' (checked base package & '${pkg}:*' subprocesses)`,
      });
    } else {
      checks.push({
        id: "verify.adb-alive",
        status: "pass",
        message: `Process(es) alive: ${procs.map((p) => `${p.name} (PID=${p.pid})`).join(", ")}`,
      });
    }

    // Multi-line crash buffer inspection
    try {
      const crashOut = execFileSync(adbBin, ["-s", deviceSerial, "logcat", "-b", "crash", "-d"], {
        stdio: ["ignore", "pipe", "ignore"],
        maxBuffer: EXEC_MAX_BUFFER,
      }).toString();
      const hits = inspectCrashBuffer(crashOut, pkg);
      checks.push({
        id: "verify.adb-crash-buffer",
        status: hits.length ? "fail" : "pass",
        message: hits.length
          ? `Detected ${hits.length} crash block(s) for '${pkg}' in logcat crash buffer: ${hits[0]}`
          : `Zero crash blocks for '${pkg}' in logcat -b crash`,
      });
    } catch {
      checks.push({ id: "verify.adb-crash-buffer", status: "skip", message: "Could not read logcat -b crash buffer" });
    }

    // Android 11+ exit-info inspection
    try {
      const exitOut = execFileSync(adbBin, ["-s", deviceSerial, "shell", "dumpsys", "activity", "exit-info", pkg], {
        stdio: ["ignore", "pipe", "ignore"],
        maxBuffer: EXEC_MAX_BUFFER,
      }).toString();
      const badExits = inspectExitInfo(exitOut, launchTimestampMs);
      checks.push({
        id: "verify.adb-exit-info",
        status: badExits.length ? "fail" : "pass",
        message: badExits.length
          ? `dumpsys activity exit-info reported ${badExits.length} abnormal exit(s) for '${pkg}': ${badExits[0]}`
          : `dumpsys activity exit-info clean for '${pkg}'`,
      });
    } catch {
      checks.push({ id: "verify.adb-exit-info", status: "skip", message: "Could not query dumpsys activity exit-info" });
    }

    // Aggregate memory across main process & subprocesses (e.g. `:godot`)
    try {
      let totalPssKb = 0;
      const targets = procs.length > 0 ? procs.map((p) => p.name) : [pkg];
      for (const procName of targets) {
        const memOut = execFileSync(adbBin, ["-s", deviceSerial, "shell", "dumpsys", "meminfo", procName], {
          stdio: ["ignore", "pipe", "ignore"],
          maxBuffer: EXEC_MAX_BUFFER,
        }).toString();
        const pssM = memOut.match(/TOTAL\s+PSS:\s*(\d+)/i) || memOut.match(/TOTAL\s+(\d+)/);
        if (pssM) totalPssKb += Number(pssM[1]);
      }
      checks.push({
        id: "verify.adb-meminfo",
        status: "pass",
        message: totalPssKb > 0 ? `dumpsys meminfo '${pkg}': TOTAL PSS = ${totalPssKb} KB` : `dumpsys meminfo '${pkg}': resident PSS unavailable`,
      });
    } catch {
      checks.push({ id: "verify.adb-meminfo", status: "skip", message: "Could not query dumpsys meminfo" });
    }

    // PortifyHealth heartbeat & Stub Debt Ledger (supports both native tags AND WebView `chromium` console!)
    let healthRaw = "";
    if (args["health-log"]) {
      const hlPath = path.resolve(args["health-log"]);
      if (fs.existsSync(hlPath)) healthRaw = fs.readFileSync(hlPath, "utf8");
    } else {
      try {
        healthRaw = execFileSync(
          adbBin,
          ["-s", deviceSerial, "logcat", "-d", "-s", "PortifyHealth", "PortifyStub", "PortifyFallback", "chromium"],
          { stdio: ["ignore", "pipe", "ignore"], maxBuffer: EXEC_MAX_BUFFER }
        ).toString();
      } catch {}
    }

    const matrixUpdates = {};
    const bootOk =
      checks.some((c) => c.id === "verify.adb-alive" && c.status === "pass") &&
      checks.some((c) => c.id === "verify.adb-crash-buffer" && c.status === "pass") &&
      checks.some((c) => c.id === "verify.adb-exit-info" && c.status === "pass");
    matrixUpdates.BOOT = {
      status: bootOk ? "pass" : "fail",
      reason: bootOk ? "Process alive, zero crashes, clean exit-info" : "Process missing, crashed, or abnormal exit",
      receipt: `gate-verify-${lane}.json`,
    };

    const samples = parseHealthLog(healthRaw);
    if (samples.length > 0 || args["health-log"] || args["require-health"]) {
      required.push("health.heartbeat");
      const expectsAudio = !args["no-audio"];
      const expectsVideo = Boolean(args["expects-video"]);
      if (expectsAudio) required.push("health.audio");
      if (expectsVideo) required.push("health.video");
      const hEval = evaluateHealthSamples(samples, { expectsAudio, expectsVideo });
      checks.push(...hEval.checks);
      Object.assign(matrixUpdates, hEval.gateUpdates);
    }

    const stubDebt = parseStubDebt(healthRaw);
    if (stubDebt.total_stub_calls > 0 || stubDebt.total_fallback_calls > 0) {
      checks.push({
        id: "verify.stub-debt",
        status: "warn",
        message: `Stub Debt Ledger: ${stubDebt.unique_stubs} stub(s) (${stubDebt.total_stub_calls} calls), ${stubDebt.unique_fallbacks} interpreter fallback(s) (${stubDebt.total_fallback_calls} calls)`,
      });
    }

    // Optional Automated Lifecycle Torture Suite (`--torture`)
    if (args.torture && bootOk) {
      required.push("verify.adb-torture-lifecycle");
      const tRes = runAdbLifecycleTorture(adbBin, deviceSerial, pkg, {
        lockCycles: args["lock-cycles"] ?? 3,
      });
      checks.push(...tRes.checks);
      tortureResults = { passed: tRes.passed, lock_cycles: tRes.lock_cycles };
      matrixUpdates.LIFECYCLE = {
        status: tRes.passed ? "pass" : "fail",
        reason: tRes.checks[0]?.message || "",
        receipt: `gate-verify-${lane}.json`,
      };
    }

    if (args.shot || args.capture) {
      required.push("verify.visual-sanity");
      try {
        const pngBuf = args.shot
          ? fs.readFileSync(path.resolve(args.shot))
          : execFileSync(adbBin, ["-s", deviceSerial, "exec-out", "screencap", "-p"], {
              maxBuffer: 64 * 1024 * 1024,
            });
        const img = decodePng(pngBuf);
        const stats = frameStats(img);
        const cls = classifyFrame(stats, {
          id: args.checkpoint || `${lane}-capture`,
          expects_motion: Boolean(args["expects-motion"]),
        });
        const vStatus = cls.outcome === "pass" ? "pass" : cls.outcome === "review" ? "warn" : "fail";
        checks.push({ id: "verify.visual-sanity", status: vStatus, message: cls.reason });
        matrixUpdates.VISUAL = {
          status: cls.outcome === "pass" ? "pass" : cls.outcome === "fail" ? "fail" : "not_run",
          reason: cls.reason,
          receipt: `gate-verify-${lane}.json`,
        };
      } catch (e) {
        checks.push({ id: "verify.visual-sanity", status: "fail", message: `Visual sanity check failed: ${e.message}` });
        matrixUpdates.VISUAL = { status: "fail", reason: e.message, receipt: `gate-verify-${lane}.json` };
      }
    }

    updateMatrix(projectDir, plan?.game_id || "unknown", matrixUpdates, { repoCommit: gitCommit, apkSha256: apkSha });
  } catch (err) {
    checks.push({ id: "verify.adb-device", status: "fail", message: err.message });
  }

  return { deviceSerial, tortureResults };
}

function runPcLane({ args, projectDir, plan, checks, required, gitCommit }) {
  required.push("verify.pc-binary");
  const binPath = args.bin ? path.resolve(args.bin) : null;
  if (!binPath || !fs.existsSync(binPath)) {
    checks.push({
      id: "verify.pc-binary",
      status: "skip",
      message: "Pass --bin <path/to/executable> (and optional --launch / --health-log / --shot) to run native PC verification (returns INCOMPLETE without binary)",
    });
    return;
  }

  const info = inspectNativeBinary(binPath);
  const expectedTarget = plan?.target_platform || "";
  let archOk = info.format !== "unknown";
  let mismatchReason = "";
  if (expectedTarget === "windows-x64" && (info.format !== "pe" || info.arch !== "x64")) {
    archOk = false;
    mismatchReason = `expected Windows PE x64, found ${info.format}/${info.arch}`;
  } else if (expectedTarget === "linux-x64" && (!info.format.startsWith("elf") || info.arch !== "x64")) {
    archOk = false;
    mismatchReason = `expected Linux ELF x64, found ${info.format}/${info.arch}`;
  } else if (expectedTarget === "linux-arm64" && (!info.format.startsWith("elf") || info.arch !== "arm64")) {
    archOk = false;
    mismatchReason = `expected Linux ELF arm64, found ${info.format}/${info.arch}`;
  } else if (expectedTarget === "macos-arm64" && (!info.format.startsWith("macho") || (info.arch !== "arm64" && info.arch !== "universal"))) {
    archOk = false;
    mismatchReason = `expected macOS Mach-O arm64/universal, found ${info.format}/${info.arch}`;
  }

  checks.push({
    id: "verify.pc-binary",
    status: archOk ? "pass" : "fail",
    message: archOk
      ? `Verified native PC binary '${path.basename(binPath)}' (${info.format}, arch=${info.arch})`
      : `PC binary '${path.basename(binPath)}' failed architecture check (${mismatchReason || "unrecognized executable header"})`,
  });

  let combinedLog = "";
  const matrixUpdates = {};

  if (args.launch) {
    required.push("verify.pc-smoke-run");
    const waitMs = Math.max(250, Number(args.wait ?? 2) * 1000);
    const binArgs = args["bin-args"] ? String(args["bin-args"]).split(/\s+/).filter(Boolean) : [];
    const runRes = spawnSync(binPath, binArgs, {
      encoding: "utf8",
      timeout: waitMs,
      killSignal: "SIGTERM",
      maxBuffer: EXEC_MAX_BUFFER,
    });
    // Game loop staying alive until SIGTERM timeout OR clean exit 0 counts as alive; crash signal / non-zero exit fails!
    const timedOutAlive = Boolean(runRes.error && runRes.error.code === "ETIMEDOUT");
    const cleanExit = runRes.status === 0 && !runRes.signal;
    const crashed = !timedOutAlive && !cleanExit;
    combinedLog += `${runRes.stdout || ""}\n${runRes.stderr || ""}\n`;

    checks.push({
      id: "verify.pc-smoke-run",
      status: crashed ? "fail" : "pass",
      message: crashed
        ? `PC binary exited abnormally (status=${runRes.status}, signal=${runRes.signal || "none"}${runRes.error ? `, err=${runRes.error.message}` : ""})`
        : timedOutAlive
        ? `PC game loop stayed alive cleanly for ${waitMs}ms smoke window before clean teardown`
        : `PC binary completed smoke run cleanly (exit=0)`,
    });
    matrixUpdates.BOOT = {
      status: crashed ? "fail" : "pass",
      reason: crashed ? "PC smoke launch crashed" : "PC binary smoke launch alive & clean",
      receipt: "gate-verify-pc.json",
    };
  }

  if (args["health-log"] && fs.existsSync(path.resolve(args["health-log"]))) {
    combinedLog += "\n" + fs.readFileSync(path.resolve(args["health-log"]), "utf8");
  }

  const samples = parseHealthLog(combinedLog);
  if (samples.length > 0 || args["health-log"] || args["require-health"]) {
    required.push("health.heartbeat");
    const expectsAudio = !args["no-audio"];
    const expectsVideo = Boolean(args["expects-video"]);
    if (expectsAudio) required.push("health.audio");
    if (expectsVideo) required.push("health.video");
    const hEval = evaluateHealthSamples(samples, { expectsAudio, expectsVideo });
    checks.push(...hEval.checks);
    Object.assign(matrixUpdates, hEval.gateUpdates);
  }

  if (args.shot && fs.existsSync(path.resolve(args.shot))) {
    required.push("verify.visual-sanity");
    const img = decodePng(fs.readFileSync(path.resolve(args.shot)));
    const cls = classifyFrame(frameStats(img), { id: args.checkpoint || "pc-shot", expects_motion: Boolean(args["expects-motion"]) });
    checks.push({
      id: "verify.visual-sanity",
      status: cls.outcome === "pass" ? "pass" : cls.outcome === "review" ? "warn" : "fail",
      message: cls.reason,
    });
    matrixUpdates.VISUAL = {
      status: cls.outcome === "pass" ? "pass" : cls.outcome === "fail" ? "fail" : "not_run",
      reason: cls.reason,
      receipt: "gate-verify-pc.json",
    };
  }

  if (Object.keys(matrixUpdates).length > 0) {
    updateMatrix(projectDir, plan?.game_id || "unknown", matrixUpdates, { repoCommit: gitCommit });
  }
}

function cmdVerify(args) {
  const projectDir = path.resolve(args.project || ".");
  const lane = args.lane || "headless";
  if (!VALID_LANES.includes(lane)) {
    console.error(`Unknown verification lane '${lane}'. Valid lanes: ${VALID_LANES.join(", ")}`);
    process.exit(2);
  }

  const { checks, plan } = validateProjectContracts(PORTIFY_ROOT, projectDir);
  const required = ["schema.port-plan", "schema.port-profile", "schema.controls"];
  if (args["require-verified-hooks"]) {
    required.push("controls.hook-verification");
  }
  const apkPath = args.apk ? path.resolve(args.apk) : null;
  const apkSha = apkPath && fs.existsSync(apkPath) ? sha256File(apkPath) : null;
  const gitInfo = getGitInfo(projectDir);
  let deviceSerial = null;
  let tortureResults = undefined;

  if (lane === "headless") {
    const isAndroidTarget = plan && (plan.target_platform === "android-arm64" || plan.target_platform === "android-armv7-legacy");
    const isLegacy32 = plan && plan.target_platform === "android-armv7-legacy";
    const minSdk = plan?.packaging?.min_sdk ?? 26;

    // 1. Original APK branding check
    if (isAndroidTarget) {
      required.push("verify.apk-branding");
      const appName = (plan.packaging?.app_name || "").trim();
      const iconSource = (plan.packaging?.icon_source || "").trim();
      if (!appName || GENERIC_APP_NAMES.has(appName.toLowerCase())) {
        checks.push({
          id: "verify.apk-branding",
          status: "fail",
          message: `packaging.app_name ('${appName || "missing"}') must be the original game title, not a generic placeholder`,
        });
      } else if (!iconSource) {
        checks.push({
          id: "verify.apk-branding",
          status: "warn",
          message: `packaging.app_name='${appName}' set, but packaging.icon_source is missing (APK must use original game icon)`,
        });
      } else {
        checks.push({
          id: "verify.apk-branding",
          status: "pass",
          message: `Original APK branding configured: app_name='${appName}', icon_source='${iconSource}'`,
        });
      }
    }

    if (isLegacy32) {
      checks.push({
        id: "verify.legacy-armv7-relaxation",
        status: "warn",
        message: "Target is android-armv7-legacy (32-bit, 4 KB page size). Incompatible with 64-bit-only and 16 KB-only devices.",
      });
    }

    // 2. Strict clean-shell commercial asset check
    let apkEntries = null;
    if (apkPath && fs.existsSync(apkPath)) {
      try {
        apkEntries = listZipEntries(apkPath);
      } catch (err) {
        checks.push({ id: "verify.apk-zip-parse", status: "fail", message: `Invalid APK/ZIP structure: ${err.message}` });
      }
    }

    if (plan && plan.packaging && plan.packaging.mode === "decoupled-shell") {
      required.push("verify.clean-shell-assets");
      const shellDir = args["shell-dir"]
        ? path.resolve(args["shell-dir"])
        : plan.packaging.shell_dir
        ? path.resolve(projectDir, plan.packaging.shell_dir)
        : projectDir;

      if (!fs.existsSync(shellDir) || !fs.statSync(shellDir).isDirectory()) {
        checks.push({
          id: "verify.clean-shell-assets",
          status: "fail",
          message: `Shell directory does not exist: ${shellDir}`,
          repair_hint: "Check --shell-dir or port-plan.json -> packaging.shell_dir for typos.",
        });
      } else {
        const files = walkFiles(shellDir, Infinity, 0, [], CLEAN_SHELL_IGNORED_DIRS);
        const forbidden = [];
        for (const f of files) {
          const rel = path.relative(shellDir, f).replace(/\\/g, "/");
          if (COMMERCIAL_ASSET_REGEX.test(f)) {
            forbidden.push(rel);
          } else if (GENERIC_BINARY_EXT_REGEX.test(f)) {
            const magic = detectCommercialBinaryMagic(f);
            if (magic) forbidden.push(`${rel} [${magic}]`);
          }
        }
        checks.push({
          id: "verify.clean-shell-assets",
          status: forbidden.length ? "fail" : "pass",
          message: forbidden.length
            ? `Commercial/binary game files found in shell dir (${shellDir}): ${forbidden.slice(0, 10).join(", ")}`
            : `Zero commercial/binary game archives bundled in shell dir (${path.relative(projectDir, shellDir) || "."})`,
          ...(forbidden.length ? { repair_hint: "Remove commercial ROMs/ISOs/archives from the decoupled-shell directory." } : {}),
        });

        // PortMaster ethical DRM compliance gate: block Steam emulators / DRM-bypass tools
        const drmTools = detectSteamEmulatorArtifacts(files.map((f) => path.relative(shellDir, f).replace(/\\/g, "/")));
        if (drmTools.length > 0) {
          required.push("verify.clean-drm-compliance");
          checks.push({
            id: "verify.clean-drm-compliance",
            status: "fail",
            message: `Forbidden DRM-bypass / Steam-emulator tooling detected in shell dir: ${drmTools.join(", ")}`,
            repair_hint: "Remove Steam emulator / DRM-stripping tools; use compliant offline-Steam stubs (SteamAPI_Init=false) or DRM-free SKU.",
          });
        }

        // PortMaster linux-arm64 packaging hygiene gate (LF endings, zero symlinks, <90MB, licenses)
        if (plan.target_platform === "linux-arm64") {
          const pmChecks = auditLinuxArm64PortMasterShell(shellDir);
          for (const pc of pmChecks) {
            if (pc.status === "fail" || pc.id === "verify.linux-arm64-symlinks" || pc.id === "verify.linux-arm64-lf-scripts") {
              required.push(pc.id);
            }
            checks.push(pc);
          }
        }
      }

      if (apkPath && fs.existsSync(apkPath)) {
        required.push("verify.clean-shell-apk-entries");
        if (!apkEntries) {
          checks.push({ id: "verify.clean-shell-apk-entries", status: "fail", message: "Could not inspect APK ZIP entries" });
        } else {
          const badApk = apkEntries.filter((e) => COMMERCIAL_ASSET_REGEX.test(e.name)).map((e) => e.name);
          checks.push({
            id: "verify.clean-shell-apk-entries",
            status: badApk.length ? "fail" : "pass",
            message: badApk.length
              ? `Commercial game files found inside decoupled-shell APK: ${badApk.slice(0, 8).join(", ")}`
              : `Inspected ${apkEntries.length} APK ZIP entries — zero commercial game archives leaked`,
          });
        }
      }
    }

    // 3. Pure-Node ELF64/ELF32 16 KB LOAD alignment, TEXTREL & Android 10 statx inspection (+ llvm-objdump cross-check)
    let soFiles = [];
    let tempSoDir = null;
    if (args["so-dir"]) {
      soFiles = walkFiles(path.resolve(args["so-dir"]), 4, 0, [], CLEAN_SHELL_IGNORED_DIRS).filter((f) => f.endsWith(".so"));
    } else if (apkPath && fs.existsSync(apkPath) && apkEntries) {
      try {
        tempSoDir = fs.mkdtempSync(path.join(os.tmpdir(), "portify-so-"));
        const abiPattern = isLegacy32 ? /^lib\/armeabi-v7a\/.+\.so$/i : /^lib\/arm64-v8a\/.+\.so$/i;
        soFiles = extractZipEntries(apkPath, (e) => abiPattern.test(e.name), tempSoDir);
      } catch (err) {
        checks.push({ id: "verify.16kb-elf", status: "fail", message: `Failed to auto-extract .so from APK: ${err.message}` });
      }
    }

    if (args["so-dir"] || apkPath) {
      if (!isLegacy32) required.push("verify.16kb-elf");
      if (soFiles.length === 0) {
        checks.push({
          id: "verify.16kb-elf",
          status: isLegacy32 ? "skip" : "warn",
          message: apkPath
            ? `No native .so found inside ${path.basename(apkPath)} (pure Dalvik/DEX/WebView APK or missing arm64 native libs)`
            : `No .so files found in ${args["so-dir"]}`,
        });
      } else {
        const unaligned = [];
        const textrelLibs = [];
        const statxLibs = [];
        const objdumpBin = resolveTool("llvm-objdump");

        for (const so of soFiles) {
          const elf = inspectElfFile(so);
          const base = path.basename(so);
          if (!elf.valid) {
            unaligned.push(`${base} (${elf.error})`);
            continue;
          }
          if (!elf.aligned16Kb) {
            const reason = !elf.congruent16Kb
              ? `non-16KB congruent p_vaddr/p_offset`
              : `align=0x${elf.minLoadAlign.toString(16)}`;
            unaligned.push(`${base} (${reason})`);
          }
          if (elf.hasTextrel) textrelLibs.push(base);
          if (elf.importsStatx && minSdk <= 29) statxLibs.push(base);

          // Optional secondary check with NDK llvm-objdump when installed on host
          if (objdumpBin && elf.aligned16Kb) {
            try {
              const out = execFileSync(objdumpBin, ["-p", so], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: EXEC_MAX_BUFFER }).toString();
              const loads = out.split(/\r?\n/).filter((l) => l.includes("LOAD"));
              if (loads.length === 0 || loads.some((l) => !/2\*\*(14|15|16)\b/.test(l))) {
                unaligned.push(`${base} (llvm-objdump <2**14)`);
              }
            } catch {}
          }
        }

        checks.push({
          id: "verify.16kb-elf",
          status: unaligned.length ? (isLegacy32 ? "warn" : "fail") : "pass",
          message: unaligned.length
            ? `ELF PT_LOAD alignment < 16 KB (0x4000): ${unaligned.join(", ")}`
            : `All ${soFiles.length} .so libraries aligned to >= 16 KB (pure-Node ELF${objdumpBin ? " + llvm-objdump" : ""})`,
          ...(unaligned.length ? { repair_hint: "Recompile all native .so libraries with NDK r28+ or -Wl,-z,max-page-size=16384." } : {}),
        });

        required.push("verify.elf-hardening");
        const hardenErrs = [];
        if (textrelLibs.length) hardenErrs.push(`TEXTREL relocations banned on Android API 23+: ${textrelLibs.join(", ")}`);
        if (statxLibs.length) hardenErrs.push(`imports statx() in .dynsym with min_sdk=${minSdk} (Android 10 SIGSYS): ${statxLibs.join(", ")}`);
        checks.push({
          id: "verify.elf-hardening",
          status: hardenErrs.length ? "fail" : "pass",
          message: hardenErrs.length
            ? hardenErrs.join(" | ")
            : `All ${soFiles.length} .so libraries clean of DT_TEXTREL and forbidden seccomp symbols`,
          ...(hardenErrs.length ? { repair_hint: "Compile all native libraries with -fPIC and -DBOOST_FILESYSTEM_DISABLE_STATX (when min_sdk <= 29)." } : {}),
        });

        // v2.0.0 PortMaster-inspired ELF DT_NEEDED dependency closure, versioned SONAME & host-library anti-poisoning gate
        const depAudit = auditElfDependencyClosure(soFiles, plan?.target_platform || "android-arm64");
        required.push("verify.elf-dependency-closure");
        checks.push({
          id: "verify.elf-dependency-closure",
          status: depAudit.missingDeps.length ? "fail" : "pass",
          message: depAudit.missingDeps.length
            ? `Unresolved ELF DT_NEEDED dependencies: ${depAudit.missingDeps.slice(0, 8).map((d) => `${d.file} -> ${d.needed}`).join(", ")}`
            : `All ELF DT_NEEDED dependencies resolved cleanly across ${depAudit.inspectedCount} library(ies) + target OS public ABI`,
          ...(depAudit.missingDeps.length
            ? { repair_hint: "Bundle missing arm64 .so (e.g. libc++_shared.so) or statically link non-system dependencies." }
            : {}),
        });
        if (depAudit.versionedSonames.length > 0) {
          required.push("verify.elf-versioned-soname");
          checks.push({
            id: "verify.elf-versioned-soname",
            status: "fail",
            message: `Android-incompatible versioned SONAME(s) in DT_NEEDED: ${depAudit.versionedSonames.slice(0, 6).map((d) => `${d.file} -> ${d.needed}`).join(", ")}`,
            repair_hint: "Strip version suffixes (e.g. patchelf --replace-needed libfoo.so.1 libfoo.so) because Android PackageManager drops .so.<N> files.",
          });
        }
        if (depAudit.poisonedLibs.length > 0) {
          required.push("verify.elf-host-poisoning");
          checks.push({
            id: "verify.elf-host-poisoning",
            status: "fail",
            message: `Host-managed system/GPU libraries bundled in package: ${depAudit.poisonedLibs.map((p) => `${p.file} (${p.reason})`).join("; ")}`,
            repair_hint: "Remove host-owned GPU/libc/SDL libraries from the package; link dynamically against target OS/CFW libraries.",
          });
        }
      }
    } else {
      checks.push({
        id: "verify.16kb-elf",
        status: "skip",
        message: "Pass --so-dir <dir> or --apk <file.apk> to run pure-Node ELF 16 KB / TEXTREL / statx check",
      });
    }
    if (tempSoDir) fs.rmSync(tempSoDir, { recursive: true, force: true });

    // 4. APK 16 KB ZIP offset alignment, apksigner verify & aapt2 binary branding
    if (apkPath) {
      if (!isLegacy32) required.push("verify.16kb-apk");
      const zipalignBin = resolveTool("zipalign");
      const allArm64Sos = (apkEntries || []).filter((e) => /^lib\/arm64-v8a\/.+\.so$/i.test(e.name));
      const compressedSos = allArm64Sos.filter((e) => e.method !== 0).map((e) => e.name);
      const storedSos = allArm64Sos.filter((e) => e.method === 0);
      const badZipOffsets = storedSos.filter((e) => e.dataOffset < 0 || e.dataOffset % 16384 !== 0).map((e) => e.name);

      if (compressedSos.length > 0 && !isLegacy32) {
        checks.push({
          id: "verify.16kb-apk",
          status: "fail",
          message: `arm64-v8a .so entries are DEFLATE-compressed inside APK (fails mmap/install on Android 15+ with extractNativeLibs=false): ${compressedSos.slice(0, 6).join(", ")}`,
          repair_hint: "Set jniLibs.useLegacyPackaging = false (store .so uncompressed) and run `zipalign -P 16 -f 4` before signing.",
        });
      } else if (zipalignBin) {
        try {
          execFileSync(zipalignBin, ["-v", "-c", "-P", "16", "4", apkPath], { stdio: "pipe", maxBuffer: EXEC_MAX_BUFFER });
          checks.push({
            id: "verify.16kb-apk",
            status: badZipOffsets.length ? "fail" : "pass",
            message: badZipOffsets.length
              ? `Uncompressed .so inside APK not aligned to 16 KB ZIP offset: ${badZipOffsets.join(", ")}`
              : `zipalign -P 16 & ZIP .so 16 KB page offsets verified for ${path.basename(apkPath)}`,
          });
        } catch {
          checks.push({
            id: "verify.16kb-apk",
            status: isLegacy32 ? "warn" : "fail",
            message: `zipalign -P 16 failed for ${path.basename(apkPath)}`,
            repair_hint: "Run `zipalign -P 16 -f 4 input.apk aligned.apk` before `apksigner sign`.",
          });
        }
      } else if (apkEntries) {
        if (badZipOffsets.length > 0) {
          checks.push({
            id: "verify.16kb-apk",
            status: isLegacy32 ? "warn" : "fail",
            message: `Pure-Node ZIP check found uncompressed .so misaligned to 16 KB boundary: ${badZipOffsets.join(", ")}`,
            repair_hint: "Align uncompressed native libraries to 16384-byte boundaries using `zipalign -P 16 4`.",
          });
        } else if (storedSos.length > 0) {
          checks.push({
            id: "verify.16kb-apk",
            status: "pass",
            message: `Pure-Node ZIP check verified ${storedSos.length} uncompressed arm64 .so entry/entries aligned to 16 KB boundaries`,
          });
        } else {
          checks.push({
            id: "verify.16kb-apk",
            status: "skip",
            message: "zipalign not found in PATH/SDK and APK contains 0 uncompressed arm64 .so entries to verify directly",
          });
        }
      }

      // APK Signature check when apksigner is available
      const apksignerBin = resolveTool("apksigner");
      if (apksignerBin) {
        try {
          execFileSync(apksignerBin, ["verify", "--verbose", apkPath], { stdio: "pipe", maxBuffer: EXEC_MAX_BUFFER });
          checks.push({ id: "verify.apk-signature", status: "pass", message: `APK v2/v3 signature verified (${path.basename(apksignerBin)})` });
        } catch {
          checks.push({
            id: "verify.apk-signature",
            status: "fail",
            message: `APK signature verification failed for ${path.basename(apkPath)}`,
            repair_hint: "Sign the zipaligned APK with your backed-up release keystore via `apksigner sign`.",
          });
        }
      }

      const aapt2Bin = resolveTool("aapt2");
      if (!aapt2Bin) {
        checks.push({ id: "verify.apk-binary-branding", status: "skip", message: "aapt2 not found in PATH or Android SDK build-tools" });
      } else {
        required.push("verify.apk-binary-branding");
        try {
          const badging = execFileSync(aapt2Bin, ["dump", "badging", apkPath], {
            stdio: ["ignore", "pipe", "pipe"],
            maxBuffer: EXEC_MAX_BUFFER,
          }).toString();
          const labelM = badging.match(/application-label:'([^']+)'/);
          const iconM = badging.match(/application-icon-\d+:'([^']+)'/) || badging.match(/icon='([^']+)'/);
          const apkLabel = labelM ? labelM[1] : "";
          const apkIcon = iconM ? iconM[1] : "";
          if (!apkLabel || GENERIC_APP_NAMES.has(apkLabel.toLowerCase())) {
            checks.push({
              id: "verify.apk-binary-branding",
              status: "fail",
              message: `APK embedded label ('${apkLabel || "missing"}') is generic; must match original game title`,
            });
          } else if (!apkIcon) {
            checks.push({
              id: "verify.apk-binary-branding",
              status: "warn",
              message: `APK embedded label='${apkLabel}', but no application-icon entry detected`,
            });
          } else {
            checks.push({
              id: "verify.apk-binary-branding",
              status: "pass",
              message: `APK binary branding verified via aapt2: label='${apkLabel}', icon='${apkIcon}'`,
            });
          }
        } catch (err) {
          checks.push({ id: "verify.apk-binary-branding", status: "fail", message: `aapt2 dump badging failed: ${err.message}` });
        }
      }
    } else {
      checks.push({ id: "verify.16kb-apk", status: "skip", message: "Pass --apk <file.apk> to verify 16 KB APK alignment, signature & aapt2 branding" });
    }
  } else if (lane === "adb" || lane === "avd") {
    const adbRes = runAndroidDeviceLane({
      lane,
      args,
      projectDir,
      plan,
      checks,
      required,
      apkSha,
      gitCommit: gitInfo.commit,
    });
    deviceSerial = adbRes.deviceSerial;
    tortureResults = adbRes.tortureResults;
  } else if (lane === "pc") {
    runPcLane({ args, projectDir, plan, checks, required, gitCommit: gitInfo.commit });
  } else if (lane === "parity") {
    required.push("verify.parity-block-ssim");
    const refShot = args["ref-shot"] ? path.resolve(args["ref-shot"]) : null;
    const portShot = args["port-shot"] ? path.resolve(args["port-shot"]) : null;
    if (!refShot || !portShot || !fs.existsSync(refShot) || !fs.existsSync(portShot)) {
      checks.push({
        id: "verify.parity-block-ssim",
        status: "skip",
        message: "Pass --ref-shot <ref.png> and --port-shot <port.png> to run 16x9 block-grid SSIM parity (returns INCOMPLETE without reference)",
      });
    } else {
      try {
        const refImg = decodePng(fs.readFileSync(refShot));
        const portImg = decodePng(fs.readFileSync(portShot));
        const outDiff = args["out-diff"] ? path.resolve(args["out-diff"]) : null;
        const cpRes = readJsonSafe(path.join(projectDir, "checkpoints.json"));
        const cp = cpRes.ok && args.checkpoint ? (cpRes.data.checkpoints || []).find((c) => c.id === args.checkpoint) : null;
        const pRes = blockGridParity(refImg, portImg, {
          gridCols: Number(args.cols || 16),
          gridRows: Number(args.rows || 9),
          masks: cp?.masks || [],
          refCrop: cp?.ref_crop || null,
          portCrop: cp?.port_crop || cp?.crop || cpRes.data?.default_crop || null,
          autoCropBars: Boolean(args["auto-crop-bars"] || cp?.auto_crop_bars),
          minMeanSsim: args["min-mean-ssim"] !== undefined ? Number(args["min-mean-ssim"]) : 0.85,
          minBlockSsim: args["min-block-ssim"] !== undefined ? Number(args["min-block-ssim"]) : 0.75,
          generateDiff: Boolean(outDiff),
        });
        if (outDiff && pRes.diff_png) {
          fs.mkdirSync(path.dirname(outDiff), { recursive: true });
          fs.writeFileSync(outDiff, pRes.diff_png);
        }
        checks.push({
          id: "verify.parity-block-ssim",
          status: pRes.passed ? "pass" : "fail",
          message: pRes.aspect_mismatch
            ? pRes.error
            : `Block-grid (${pRes.grid}, compared=${pRes.dimensions.compared}${pRes.resampled ? " resampled" : ""}) SSIM: mean=${pRes.mean_ssim}, worst_block=(${pRes.worst_block.row},${pRes.worst_block.col})=${pRes.worst_block.ssim}, failed_blocks=${pRes.failed_blocks_count}`,
          ...(pRes.aspect_mismatch
            ? { repair_hint: "Add port_crop in checkpoints.json to exclude status bars/letterboxes, or pass --auto-crop-bars." }
            : {}),
        });
        updateMatrix(
          projectDir,
          plan?.game_id || "unknown",
          {
            PARITY: {
              status: pRes.passed ? "pass" : "fail",
              reason: pRes.aspect_mismatch ? pRes.error : `mean_ssim=${pRes.mean_ssim}, worst_block=${pRes.worst_block.ssim}`,
              receipt: "gate-verify-parity.json",
            },
          },
          { repoCommit: gitInfo.commit, apkSha256: apkSha }
        );
      } catch (err) {
        checks.push({ id: "verify.parity-block-ssim", status: "fail", message: `Parity comparison failed: ${err.message}` });
      }
    }
  }

  const result = overall(required, checks);
  const { outPath, receipt } = writeReceipt(projectDir, `gate-verify-${lane}.json`, {
    command: "verify",
    lane,
    timestamp: new Date().toISOString(),
    apk_sha256: apkSha,
    device_serial: deviceSerial,
    ...(tortureResults ? { torture_results: tortureResults } : {}),
    result,
    passed: result === "PASSED",
    required_checks: required,
    checks,
    artifacts: apkPath ? [apkPath] : [],
  });

  printSummary(`verify (${lane})`, receipt, outPath);
  process.exitCode = exitCodeForResult(result);
}

/**
 * Strict `portify trace`:
 * - Exact matching only (`stateName` or non-TBD `hook_symbol` against observed `state` or `symbol` tokens).
 * - Multi-process safe: collects PIDs across `<pkg>` AND `<pkg>:*` (`:godot`, `:unity`), and captures BOTH
 *   native `PortifyTrace` tag AND WebView `chromium` console tag!
 */
function cmdTrace(args) {
  const projectDir = path.resolve(args.project || ".");
  let rawLog = "";
  let sourceLabel = "";
  let deviceSerial = null;
  const apkPath = args.apk ? path.resolve(args.apk) : null;
  const apkSha = apkPath && fs.existsSync(apkPath) ? sha256File(apkPath) : null;

  if (args.log) {
    const logPath = path.resolve(args.log);
    if (!fs.existsSync(logPath)) {
      console.error(`Trace log file not found: ${logPath}`);
      process.exit(1);
    }
    rawLog = fs.readFileSync(logPath, "utf8");
    sourceLabel = logPath;
  } else {
    const adbBin = resolveTool("adb");
    if (!adbBin) {
      console.error("adb not found in PATH or Android SDK platform-tools (or pass --log <trace.log>).");
      process.exit(1);
    }
    const devSel = selectAdbSerial(adbBin, args.serial);
    if (!devSel.ok) {
      console.error(devSel.error);
      process.exit(1);
    }
    deviceSerial = devSel.serial;
    const plan = readJsonSafe(path.join(projectDir, "port-plan.json")).data;
    const pkg = args.package || plan?.packaging?.package_name;

    // Multi-process PID collection (`<pkg>` AND `<pkg>:godot`, etc.): only pass `--pid` when exactly 1 PID exists,
    // or union dumps across all package subprocess PIDs so `:godot` logs are NEVER filtered out by Launcher PID!
    const procs = pkg ? findPackageProcesses(adbBin, deviceSerial, pkg) : [];
    if (procs.length > 0) {
      const chunks = [];
      for (const p of procs) {
        try {
          chunks.push(
            execFileSync(adbBin, ["-s", deviceSerial, "logcat", "-d", `--pid=${p.pid}`, "-s", "PortifyTrace", "chromium"], {
              maxBuffer: EXEC_MAX_BUFFER,
            }).toString()
          );
        } catch {}
      }
      rawLog = chunks.join("\n");
    }
    if (!rawLog.trim()) {
      rawLog = execFileSync(adbBin, ["-s", deviceSerial, "logcat", "-d", "-s", "PortifyTrace", "chromium"], {
        maxBuffer: EXEC_MAX_BUFFER,
      }).toString();
    }
    sourceLabel = `adb:${deviceSerial}`;
  }

  const { gameStates, gameSymbols, shellStates, observedRuns, transitions } = parsePortifyTraceLog(rawLog);
  const allGameTokens = new Set([...gameStates, ...gameSymbols]);

  const controlsPath = path.join(projectDir, "controls.json");
  const controlsRes = readJsonSafe(controlsPath);
  const approved = [];
  const checks = [
    {
      id: "trace.capture",
      status: allGameTokens.size > 0 ? "pass" : "warn",
      message:
        allGameTokens.size > 0
          ? `Captured ${allGameTokens.size} verified src=game token(s) from ${sourceLabel}: ${[...allGameTokens].join(", ")}`
          : shellStates.size > 0
          ? `Only non-game/shell states observed (${[...shellStates].join(", ")}); src=game structured trace required for hook approval`
          : `No structured PortifyTrace (src=game state=<name>) entries found in ${sourceLabel}`,
    },
  ];

  const required = ["trace.capture"];
  if (args.approve) {
    required.push("trace.approve-controls");
    if (controlsRes.ok && allGameTokens.size > 0) {
      const c = controlsRes.data;
      for (const [stateName, stateDef] of Object.entries(c.states || {})) {
        const hookSym = (stateDef.hook_symbol || "").trim();
        const validHookSym = hookSym && !hookSym.startsWith("TBD") ? hookSym : null;
        // Exact match ONLY — zero substring includes()!
        const matched = allGameTokens.has(stateName) || Boolean(validHookSym && allGameTokens.has(validHookSym));
        if (matched) {
          stateDef.hook_verified = true;
          if (!validHookSym) stateDef.hook_symbol = stateName;
          approved.push(stateName);
        }
      }
      fs.writeFileSync(controlsPath, JSON.stringify(c, null, 2) + "\n", "utf8");
      const allNowVerified = Object.values(c.states || {}).every((s) => s.hook_verified === true);
      if (allNowVerified) {
        const plan = readJsonSafe(path.join(projectDir, "port-plan.json")).data;
        const git = getGitInfo(projectDir);
        updateMatrix(
          projectDir,
          plan?.game_id || "unknown",
          {
            INPUT: {
              status: "pass",
              reason: `All control states runtime-verified (${Object.keys(c.states).join(", ")})`,
              receipt: "gate-trace.json",
            },
          },
          { repoCommit: git.commit, apkSha256: apkSha }
        );
      }
      checks.push({
        id: "trace.approve-controls",
        status: approved.length > 0 ? "pass" : "fail",
        message:
          approved.length > 0
            ? `Approved hook_verified=true (exact src=game match) for: ${approved.join(", ")}`
            : `No controls.json state matched observed src=game tokens (${[...allGameTokens].join(", ")}) via exact match`,
      });
    } else {
      checks.push({
        id: "trace.approve-controls",
        status: "fail",
        message: "Cannot approve controls: zero src=game trace states observed",
      });
    }
  } else if (allGameTokens.size > 0) {
    checks.push({
      id: "trace.approve-controls",
      status: "skip",
      message: "Re-run with --approve after confirming transitions to flip hook_verified=true in controls.json",
    });
  }

  const result = overall(required, checks);
  const { outPath, receipt } = writeReceipt(projectDir, "gate-trace.json", {
    command: "trace",
    lane: args.log ? "static" : "adb",
    timestamp: new Date().toISOString(),
    apk_sha256: apkSha,
    device_serial: deviceSerial,
    trace_runs: [...observedRuns],
    result,
    passed: result === "PASSED",
    required_checks: required,
    checks,
    artifacts: ["controls.json"],
  });

  printSummary("trace", receipt, outPath);
  if (transitions.length) {
    console.log("Observed PortifyTrace transitions:");
    for (const t of transitions) console.log(`  - ${t}`);
    console.log("");
  }
  process.exitCode = exitCodeForResult(result);
}

function cmdPivot(args) {
  const projectDir = path.resolve(args.project || ".");
  const target = args.to || "android-arm64";
  const profileRes = readJsonSafe(path.join(projectDir, "port-profile.json"));
  if (!profileRes.ok) {
    console.error(profileRes.error);
    process.exit(1);
  }
  const pr = profileRes.data;
  const git = getGitInfo(projectDir);
  const stale = isCommitStaleForProject(projectDir, pr.baseline?.repo_commit, git.commit);

  const piv = analyzePivot(pr, target, stale, {
    record: Boolean(args.record || args.write),
    projectDir,
  });
  if (!piv.validTarget) {
    console.error(piv.error);
    process.exit(2);
  }

  const required = ["pivot.baseline-commit", "pivot.assumptions-delta", "pivot.layer-audit"];
  const result = overall(required, piv.checks);
  const { outPath, receipt } = writeReceipt(projectDir, "gate-pivot.json", {
    command: "pivot",
    lane: "static",
    timestamp: new Date().toISOString(),
    delta_report: piv.deltaReport,
    result,
    passed: result === "PASSED",
    required_checks: required,
    checks: piv.checks,
    artifacts: ["port-profile.json"],
  });
  printSummary(`pivot -> ${target}`, receipt, outPath);
  process.exitCode = exitCodeForResult(result);
}

function cmdReport(args) {
  const projectDir = path.resolve(args.project || ".");
  const outFile = path.resolve(args.out || path.join(projectDir, "portify-dashboard.html"));
  const tplPath = path.join(PORTIFY_ROOT, "assets", "dashboard.template.html");

  if (!fs.existsSync(tplPath)) {
    console.error(`Missing HTML template: ${tplPath}`);
    process.exit(1);
  }

  const plan = readJsonSafe(path.join(projectDir, "port-plan.json")).data || null;
  const profile = readJsonSafe(path.join(projectDir, "port-profile.json")).data || null;
  const controls = readJsonSafe(path.join(projectDir, "controls.json")).data || null;
  const currentGit = getGitInfo(projectDir);

  const receipts = [];
  let invalidCount = 0;
  const rDir = path.join(projectDir, "receipts");
  if (fs.existsSync(rDir)) {
    for (const f of fs.readdirSync(rDir).filter((x) => x.endsWith(".json")).sort()) {
      const r = readJsonSafe(path.join(rDir, f));
      if (!r.ok) continue;
      const expectedDigest = computeReceiptDigest(r.data);
      const validDigest = r.data.digest_sha256 === expectedDigest;
      const isStale =
        validDigest && isCommitStaleForProject(projectDir, r.data.repo_commit, currentGit.commit);
      const integrity = !validDigest ? "INVALID" : isStale ? "STALE" : "VALID";
      if (!validDigest) invalidCount++;
      receipts.push({ file: f, integrity, ...r.data });
    }
  }

  const matrixRes = readJsonSafe(path.join(projectDir, "verification-matrix.json"));
  const rawMatrix = matrixRes.ok ? matrixRes.data : createDefaultMatrix(plan?.game_id || "unknown", currentGit.commit);
  const matrix = annotateMatrixStaleness(rawMatrix, (recCommit) =>
    isCommitStaleForProject(projectDir, recCommit, currentGit.commit)
  );
  const doctorReceipt = receipts.find((r) => r.command === "doctor");
  const matchedPatterns = doctorReceipt?.matched_patterns || [];
  const locRes = readJsonSafe(path.join(projectDir, "localization.json"));
  const localization = locRes.ok
    ? {
        source_lang: locRes.data.source_lang,
        target_lang: locRes.data.target_lang,
        pass3_mode: locRes.data.pass3_mode || "pass3_layout_lqa",
        total_entries: (locRes.data.entries || []).length,
        human_signoff: locRes.data.human_signoff || { approved: false },
      }
    : null;

  const payload = {
    generated_at: new Date().toISOString(),
    portify_version: VERSION,
    plan,
    profile,
    controls,
    matrix,
    localization,
    matched_patterns: matchedPatterns,
    receipts,
  };

  const tpl = fs.readFileSync(tplPath, "utf8");
  const safeJson = JSON.stringify(payload)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
  const html = tpl.replace("/*__PORTIFY_DATA__*/null", () => safeJson);

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, html, "utf8");
  console.log(`[portify report] Interactive dashboard generated: ${outFile}`);
  if (invalidCount > 0) {
    console.warn(`[portify report] WARNING: ${invalidCount} receipt(s) failed SHA-256 digest verification and were flagged INVALID.`);
  }
}

function cmdVisual(args) {
  const projectDir = path.resolve(args.project || ".");
  const shotPath = args.shot ? path.resolve(args.shot) : null;
  if (!shotPath || !fs.existsSync(shotPath)) {
    console.error(
      "Usage: portify visual --project <dir> --shot <screenshot.png> [--prev-shot <prev.png>] [--checkpoint <id>] [--expects-motion]"
    );
    process.exit(2);
  }
  const plan = readJsonSafe(path.join(projectDir, "port-plan.json")).data;
  const cpFile = readJsonSafe(path.join(projectDir, "checkpoints.json")).data;
  const cpDef =
    (cpFile?.checkpoints || []).find((c) => c.id === args.checkpoint) || {
      id: args.checkpoint || path.basename(shotPath, ".png"),
      expects_motion: Boolean(args["expects-motion"]),
      crop: cpFile?.default_crop || null,
    };

  const img = decodePng(fs.readFileSync(shotPath));
  const stats = frameStats(img, cpDef.crop || null);
  let motionDiff = null;
  if (args["prev-shot"] && fs.existsSync(path.resolve(args["prev-shot"]))) {
    const prevImg = decodePng(fs.readFileSync(path.resolve(args["prev-shot"])));
    motionDiff = frameDiffRatio(prevImg, img, cpDef.crop || null);
  }
  const cls = classifyFrame(stats, cpDef, motionDiff);
  const checkStatus = cls.outcome === "pass" ? "pass" : cls.outcome === "review" ? "warn" : "fail";
  const checks = [{ id: "visual.sanity", status: checkStatus, message: cls.reason }];
  const required = ["visual.sanity"];
  const result = overall(required, checks);
  const git = getGitInfo(projectDir);

  updateMatrix(
    projectDir,
    plan?.game_id || "unknown",
    {
      VISUAL: {
        status: cls.outcome === "pass" ? "pass" : cls.outcome === "fail" ? "fail" : "not_run",
        reason: cls.reason,
        receipt: "gate-visual.json",
      },
    },
    { repoCommit: git.commit }
  );

  const { outPath, receipt } = writeReceipt(projectDir, "gate-visual.json", {
    command: "visual",
    lane: "static",
    timestamp: new Date().toISOString(),
    checkpoint: cpDef.id,
    visual_outcome: cls.outcome,
    frame_stats: stats,
    motion_diff: motionDiff,
    result,
    passed: result === "PASSED",
    required_checks: required,
    checks,
    artifacts: [shotPath],
  });
  printSummary(`visual (${cpDef.id})`, receipt, outPath);
  process.exitCode = exitCodeForResult(result);
}

function cmdDiverge(args) {
  const projectDir = path.resolve(args.project || ".");
  const refDir = args["ref-dir"] ? path.resolve(args["ref-dir"]) : null;
  const portDir = args["port-dir"] ? path.resolve(args["port-dir"]) : null;
  if (!refDir || !portDir || !fs.existsSync(refDir) || !fs.existsSync(portDir)) {
    console.error("Usage: portify diverge --project <dir> --ref-dir <ref_frames/> --port-dir <port_frames/> [--auto-crop-bars]");
    process.exit(2);
  }
  const div = findFirstDivergence(refDir, portDir, {
    autoCropBars: Boolean(args["auto-crop-bars"]),
    minMeanSsim: args["min-mean-ssim"] !== undefined ? Number(args["min-mean-ssim"]) : 0.85,
    minBlockSsim: args["min-block-ssim"] !== undefined ? Number(args["min-block-ssim"]) : 0.75,
  });
  const checks = [
    {
      id: "diverge.first-divergence",
      status: div.total_checkpoints === 0 ? "skip" : div.first_divergence ? "fail" : "pass",
      message:
        div.total_checkpoints === 0
          ? `No PNG checkpoints found in ${refDir}`
          : div.first_divergence
          ? `First divergence at '${div.first_divergence.checkpoint}' (${div.first_divergence.status}, mean_ssim=${div.first_divergence.mean_ssim})`
          : `All ${div.total_checkpoints} checkpoint(s) matched reference parity`,
    },
  ];
  const required = ["diverge.first-divergence"];
  const result = overall(required, checks);
  const { outPath, receipt } = writeReceipt(projectDir, "gate-diverge.json", {
    command: "diverge",
    lane: "parity",
    timestamp: new Date().toISOString(),
    first_divergence: div.first_divergence,
    comparisons: div.comparisons,
    result,
    passed: result === "PASSED",
    required_checks: required,
    checks,
    artifacts: [],
  });
  printSummary("diverge", receipt, outPath);
  process.exitCode = exitCodeForResult(result);
}

function cmdPatchCheck(args) {
  const projectDir = path.resolve(args.project || ".");
  const planRes = readJsonSafe(path.join(projectDir, "port-plan.json"));
  const checks = [];
  const required = ["patches.upstream-pin", "patches.queue-integrity"];

  if (!planRes.ok) {
    checks.push({
      id: "patches.upstream-pin",
      status: "fail",
      message: planRes.error,
      repair_hint: "Run `portify init` or create a valid port-plan.json with a `patches` object.",
    });
  } else {
    const pCfg = planRes.data.patches;
    if (!pCfg) {
      checks.push({
        id: "patches.upstream-pin",
        status: "skip",
        message: "No `patches` section configured in port-plan.json",
        repair_hint: "Add patches: { upstream_repo, upstream_commit, patches_dir, order: [...] } to port-plan.json.",
      });
    } else {
      const commit = String(pCfg.upstream_commit || "").trim();
      const validPin = /^[0-9a-f]{7,40}$/i.test(commit);
      checks.push({
        id: "patches.upstream-pin",
        status: validPin ? "pass" : "fail",
        message: validPin
          ? `Upstream SDK pinned cleanly to commit ${commit} (${pCfg.upstream_repo || "unspecified repo"})`
          : `patches.upstream_commit ('${commit || "missing"}') must be a pinned 7-40 char git commit hash, not a floating branch`,
        ...(!validPin ? { repair_hint: "Set port-plan.json -> patches.upstream_commit to an exact git SHA." } : {}),
      });

      const pDir = path.resolve(projectDir, args["patches-dir"] || pCfg.patches_dir || "patches");
      const order = Array.isArray(pCfg.order) ? pCfg.order : [];
      const missing = [];
      const invalidDiff = [];

      for (const name of order) {
        const fp = path.join(pDir, name);
        if (!fs.existsSync(fp)) {
          missing.push(name);
          continue;
        }
        const txt = fs.readFileSync(fp, "utf8");
        if (!txt.trim() || !/^---\s+/m.test(txt) || !/^\+\+\+\s+/m.test(txt)) {
          invalidDiff.push(name);
        }
      }

      const diskPatches = fs.existsSync(pDir) ? fs.readdirSync(pDir).filter((f) => /\.patch$/i.test(f)) : [];
      const orderSet = new Set(order);
      const orphaned = diskPatches.filter((f) => !orderSet.has(f));

      const problems = [];
      if (missing.length) problems.push(`missing: ${missing.join(", ")}`);
      if (invalidDiff.length) problems.push(`invalid unified diff: ${invalidDiff.join(", ")}`);
      if (orphaned.length) problems.push(`unlisted/orphaned in ${path.basename(pDir)}/: ${orphaned.join(", ")}`);

      checks.push({
        id: "patches.queue-integrity",
        status: problems.length ? "fail" : "pass",
        message: problems.length
          ? `Ordered patch queue errors: ${problems.join(" | ")}`
          : `All ${order.length} ordered patch(es) verified as valid unified diffs with zero orphans`,
        ...(problems.length
          ? { repair_hint: "Ensure every .patch file in patches/ is listed in port-plan.json -> patches.order[] and formatted as a unified diff." }
          : {}),
      });
    }
  }

  const result = overall(required, checks);
  const { outPath, receipt } = writeReceipt(projectDir, "gate-patch-check.json", {
    command: "patch-check",
    lane: "static",
    timestamp: new Date().toISOString(),
    result,
    passed: result === "PASSED",
    required_checks: required,
    checks,
    artifacts: ["port-plan.json"],
  });
  printSummary("patch-check", receipt, outPath);
  process.exitCode = exitCodeForResult(result);
}

function cmdLoc(args) {
  const sub = args._[1];
  const projectDir = path.resolve(args.project || ".");
  const locPath = path.join(projectDir, "localization.json");
  const plan = readJsonSafe(path.join(projectDir, "port-plan.json")).data;

  if (sub === "init") {
    const fromLang = args.from || "ja";
    const toLang = args.to || "en";
    const gameId = plan?.game_id || path.basename(projectDir);
    const scaffold = createLocalizationScaffold(gameId, fromLang, toLang);
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(locPath, JSON.stringify(scaffold, null, 2) + "\n", "utf8");
    console.log(`[portify loc init] Created 3-pass localization scaffold (${fromLang} -> ${toLang}): ${locPath}`);
    return;
  }

  if (sub === "verify") {
    const locRes = readJsonSafe(locPath);
    if (!locRes.ok) {
      console.error(locRes.error);
      process.exit(1);
    }
    const v = verifyLocalization(locRes.data);
    const checks = [
      {
        id: "loc.deterministic-rules",
        status: v.errors.length === 0 ? "pass" : "fail",
        message:
          v.errors.length === 0
            ? `All ${v.total_entries} entry/entries passed 8 deterministic checks (tokens, tags, glyphs, pixel-width, encoded max_bytes, glossary, source/target hashes)`
            : `${v.errors.length} deterministic violation(s) across ${v.total_entries} entry/entries: ${v.errors
                .slice(0, 5)
                .map((e) => e.message)
                .join(" | ")}`,
      },
      {
        id: "loc.human-signoff",
        status: locRes.data.human_signoff?.approved ? "pass" : "warn",
        message: locRes.data.human_signoff?.approved
          ? `Human localization signoff approved by ${locRes.data.human_signoff.reviewer || "reviewer"}`
          : v.disclaimer,
      },
    ];
    for (const w of v.warnings.slice(0, 6)) {
      if (w.rule === "human-signoff") continue;
      checks.push({ id: `loc.warn.${w.rule}`, status: "warn", message: w.message });
    }
    const required = ["loc.deterministic-rules"];
    const result = overall(required, checks);
    const { outPath, receipt } = writeReceipt(projectDir, "gate-loc.json", {
      command: "loc",
      lane: "static",
      timestamp: new Date().toISOString(),
      source_lang: locRes.data.source_lang,
      target_lang: locRes.data.target_lang,
      pass3_mode: locRes.data.pass3_mode || "pass3_layout_lqa",
      total_entries: v.total_entries,
      error_count: v.errors.length,
      disclaimer: v.disclaimer,
      result,
      passed: result === "PASSED",
      required_checks: required,
      checks,
      artifacts: ["localization.json"],
    });
    printSummary("loc verify", receipt, outPath);
    process.exitCode = exitCodeForResult(result);
    return;
  }

  console.error("Usage:\n  portify loc init   --project <dir> [--from ja] [--to en|id]\n  portify loc verify --project <dir>");
  process.exit(2);
}

function cmdMatrix(args) {
  const projectDir = path.resolve(args.project || ".");
  const plan = readJsonSafe(path.join(projectDir, "port-plan.json")).data;
  const currentGit = getGitInfo(projectDir);
  const apkSha = args.apk && fs.existsSync(path.resolve(args.apk)) ? sha256File(path.resolve(args.apk)) : null;

  const updates = {};
  if (args.set) {
    const [g, st] = String(args.set).split("=");
    if (!MATRIX_GATES.includes(g) || !VALID_GATE_STATUSES.includes(st)) {
      console.error(`Invalid --set '${args.set}'. Valid gates: ${MATRIX_GATES.join(", ")}. Valid statuses: ${VALID_GATE_STATUSES.join(", ")}.`);
      process.exit(2);
    }
    if (st === "not_applicable" && !args.reason) {
      console.error('Setting a gate to \'not_applicable\' requires --reason "..."');
      process.exit(2);
    }
    updates[g] = { status: st, reason: args.reason || "Updated via portify matrix" };
  }
  const { matrixPath, matrix } = updateMatrix(projectDir, plan?.game_id || "unknown", updates, {
    repoCommit: currentGit.commit,
    apkSha256: apkSha,
  });
  if (args.signoff) {
    if (!args.reviewer) {
      console.error('--signoff requires --reviewer "Your Name"');
      process.exit(2);
    }
    matrix.human_signoff = {
      approved: true,
      reviewer: String(args.reviewer),
      date: new Date().toISOString(),
      notes: String(args.notes || "Human playtest verified"),
      repo_commit: currentGit.commit,
      apk_sha256: apkSha || matrix.apk_sha256 || null,
    };
    const annotated = annotateMatrixStaleness(
      matrix,
      (recCommit) => isCommitStaleForProject(projectDir, recCommit, currentGit.commit),
      apkSha
    );
    matrix.playable_ok = annotated.playable_ok;
    fs.writeFileSync(matrixPath, JSON.stringify(matrix, null, 2) + "\n", "utf8");
  }

  const liveMatrix = annotateMatrixStaleness(
    matrix,
    (recCommit) => isCommitStaleForProject(projectDir, recCommit, currentGit.commit),
    apkSha
  );
  console.log(`\n=== portify matrix (${liveMatrix.game_id}) ===`);
  for (const g of MATRIX_GATES) {
    const e = liveMatrix.gates[g];
    const label = `${e.status.toUpperCase()}${e.stale ? " (STALE)" : ""}`;
    console.log(`  ${g.padEnd(10)} : ${label.padEnd(18)} ${e.reason ? `- ${e.reason}` : ""}`);
  }
  console.log(
    `  SIGNOFF    : ${
      liveMatrix.human_signoff.approved
        ? `${liveMatrix.human_signoff.stale ? "STALE" : "APPROVED"} by ${liveMatrix.human_signoff.reviewer}`
        : "PENDING (required for PLAYABLE_OK)"
    }`
  );
  console.log(`  PLAYABLE   : ${liveMatrix.playable_ok ? "PLAYABLE_OK" : "NOT PLAYABLE YET"}`);
  console.log(`  File       : ${matrixPath}\n`);
}

/**
 * Sabotage Selftest Suite (`portify selftest`, v1.0.0 — 16 deterministic sabotage gates):
 * Deliberately constructs broken builds, frames, ELF binaries, logs, and contracts and proves every gate catches them.
 */
function cmdSelftest() {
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

  const allPassed = results.every((r) => r.pass);
  console.log(`\n=== portify selftest (Sabotage Suite v${VERSION}) ===`);
  console.log(`Result: ${allPassed ? "PASSED" : "FAILED"} (${results.filter((r) => r.pass).length}/${results.length} caught)`);
  for (const r of results) {
    console.log(`  [${r.pass ? "PASS" : "FAIL"}] ${r.id}: ${r.detail}`);
  }
  console.log("");
  process.exitCode = allPassed ? 0 : 1;
}

/**
 * v2.0.0 Subcommand: `portify runtime <list|match>` — PortMaster-inspired version-pinned runtime matcher.
 */
function cmdRuntime(args) {
  const sub = args._[1] || "list";
  const target = args.to || "android-arm64";
  if (sub === "list") {
    const reg = loadRuntimeRegistry(PORTIFY_ROOT);
    console.log(`\n=== portify runtime registry (v${VERSION}, target=${target}) ===`);
    for (const rt of reg.runtimes || []) {
      const tSpec = rt.targets?.[target];
      console.log(
        `  - ${rt.id.padEnd(20)} [${rt.scripting_abi}] -> ${
          tSpec ? `${tSpec.shell_template} (${tSpec.runtime_name})` : `no exact ${target} mapping`
        }`
      );
    }
    console.log("");
    return;
  }

  if (sub === "match") {
    const projectDir = path.resolve(args.project || ".");
    const planRes = readJsonSafe(path.join(projectDir, "port-plan.json"));
    const effTarget = args.to || planRes.data?.target_platform || "android-arm64";
    let engines = args.engine ? [String(args.engine)] : [];
    let hasGodotMono = Boolean(args.mono);
    let gmMode = args["gm-mode"] || null;

    if (args.source) {
      const scanRes = scanSourceGameDir(path.resolve(args.source));
      if (scanRes.meta) {
        engines = scanRes.meta.engines;
        hasGodotMono = scanRes.meta.hasGodotMono;
        gmMode = scanRes.meta.gmMode;
      }
    }

    const matches = matchRuntimeForDetection(PORTIFY_ROOT, {
      engines,
      targetPlatform: effTarget,
      hasGodotMono,
      gmMode,
    });
    const checks = [
      {
        id: "runtime.match",
        status: matches.length > 0 ? "pass" : "warn",
        message:
          matches.length > 0
            ? `Matched ${matches.length} runtime(s) for ${effTarget}: ${matches.map((m) => `${m.runtime_id} -> ${m.shell_template}`).join(", ")}`
            : `No exact runtime-registry match for engines=[${engines.join(", ") || "none"}] on ${effTarget}`,
      },
    ];
    const result = overall(["runtime.match"], checks);
    const { outPath, receipt } = writeReceipt(projectDir, "gate-runtime.json", {
      command: "runtime",
      lane: "static",
      timestamp: new Date().toISOString(),
      result,
      passed: result === "PASSED",
      required_checks: ["runtime.match"],
      runtime_matches: matches,
      checks,
      artifacts: [],
    });
    printSummary("runtime match", receipt, outPath);
    process.exitCode = exitCodeForResult(result);
    return;
  }

  console.error(`Unknown runtime subcommand '${sub}'. Use 'list' or 'match'.`);
  process.exit(2);
}

/**
 * v2.0.0 Subcommand: `portify shader-audit` — static & glslangValidator audit for dumped/override shaders.
 */
function cmdShaderAudit(args) {
  const projectDir = path.resolve(args.project || ".");
  const shaderDir = args.dir ? path.resolve(args.dir) : path.join(projectDir, "shader_overrides");
  const glslangBin = args["no-glslang"] ? null : resolveTool("glslangValidator");
  const audit = auditShaderDir(shaderDir, glslangBin);
  const req = audit.checks.map((c) => c.id);
  const result = overall(req, audit.checks);
  const { outPath, receipt } = writeReceipt(projectDir, "gate-shader-audit.json", {
    command: "shader-audit",
    lane: "static",
    timestamp: new Date().toISOString(),
    result,
    passed: result === "PASSED",
    required_checks: req,
    shader_findings: audit.findings,
    checks: audit.checks,
    artifacts: [shaderDir],
  });
  printSummary("shader-audit", receipt, outPath);
  process.exitCode = exitCodeForResult(result);
}

/**
 * v2.0.0 Subcommand: `portify cook` — deterministic atomic PC Asset Cooker with manifest hashing & LF normalization.
 */
function cmdCook(args) {
  const projectDir = path.resolve(args.project || ".");
  const sourceDir = args.source ? path.resolve(args.source) : null;
  const outDir = args.out ? path.resolve(args.out) : path.join(projectDir, "cooked");
  const targetProfile = args.profile || "tier-4gb-mid";
  const dryRun = Boolean(args["dry-run"]);

  if (!sourceDir) {
    console.error("portify cook requires --source <game-assets-dir> [--out <cooked-dir>] [--profile tier-4gb-mid]");
    process.exit(2);
  }
  const { manifestPath, manifest } = cookDirectory({ sourceDir, outDir, targetProfile, dryRun });
  const checks = [
    {
      id: "cook.manifest",
      status: "pass",
      message: `${dryRun ? "[DRY-RUN] " : ""}Cooked ${manifest.stats.cooked} file(s), skipped ${manifest.stats.unchanged_skipped} unchanged, normalized ${manifest.stats.crlf_normalized} CRLF table(s) -> ${manifestPath}`,
    },
  ];
  const { outPath, receipt } = writeReceipt(projectDir, "gate-cook.json", {
    command: "cook",
    lane: "static",
    timestamp: new Date().toISOString(),
    result: "PASSED",
    passed: true,
    required_checks: ["cook.manifest"],
    cook_stats: manifest.stats,
    checks,
    artifacts: dryRun ? [] : [manifestPath],
  });
  printSummary("cook", receipt, outPath);
  process.exitCode = 0;
}

/**
 * v2.0.0 Subcommand: `portify export-controls` — compile `controls.json` -> LF-only `gptokeyb2` `.ini` FSM.
 */
function cmdExportControls(args) {
  const projectDir = path.resolve(args.project || ".");
  const format = String(args.format || "gptokeyb2").toLowerCase();
  if (format !== "gptokeyb2") {
    console.error(`Unsupported --format '${format}'. Supported: gptokeyb2`);
    process.exit(2);
  }
  const controlsRes = readJsonSafe(path.join(projectDir, "controls.json"));
  if (!controlsRes.ok) {
    console.error(controlsRes.error);
    process.exit(1);
  }
  const iniContent = compileControlsToGptokeyb2(controlsRes.data);
  const outFile = args.out ? path.resolve(args.out) : path.join(projectDir, "controls.gptokeyb2.ini");
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, iniContent, "utf8");

  const checks = [
    {
      id: "controls.export-gptokeyb2",
      status: "pass",
      message: `Compiled controls.json -> LF-only gptokeyb2 INI (${Object.keys(controlsRes.data.states || {}).length} states) at ${outFile}`,
    },
  ];
  const { outPath, receipt } = writeReceipt(projectDir, "gate-export-controls.json", {
    command: "export-controls",
    lane: "static",
    timestamp: new Date().toISOString(),
    result: "PASSED",
    passed: true,
    required_checks: ["controls.export-gptokeyb2"],
    checks,
    artifacts: [outFile],
  });
  printSummary("export-controls", receipt, outPath);
  process.exitCode = 0;
}

/**
 * v2.1.0 Subcommand: `portify recipe` — generate & validate `recipegame.json` for `portify-pack` web converter.
 */
function cmdRecipe(args) {
  const projectDir = path.resolve(args.project || ".");
  const { checks, plan, profile } = validateProjectContracts(PORTIFY_ROOT, projectDir);
  if (!plan) {
    console.error("Cannot generate recipegame.json without a valid port-plan.json");
    process.exit(1);
  }
  const sourceScan = args.source ? scanSourceGameDir(path.resolve(args.source)) : null;
  const targetProfile = args.profile || "tier-4gb-mid";
  const webUrl = args["web-url"] || "https://botchan-21.github.io/portify-pack/";
  const recipe = generateRecipeGame({
    plan,
    profile,
    sourceScan,
    portifyVersion: VERSION,
    targetProfile,
    webConverterUrl: webUrl,
  });
  const outFile = args.out ? path.resolve(args.out) : path.join(projectDir, "recipegame.json");
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(recipe, null, 2) + "\n", "utf8");

  const recipeSchema = loadSchema(PORTIFY_ROOT, "recipegame.schema.json");
  const recipeErrors = validateAgainstJsonSchema(recipe, recipeSchema);
  const recipeCheck =
    recipeErrors.length === 0
      ? {
          id: "schema.recipegame",
          status: "pass",
          message: `recipegame.json valid -> ${outFile}`,
        }
      : {
          id: "schema.recipegame",
          status: "fail",
          message: `recipegame.json schema validation failed: ${recipeErrors.slice(0, 3).join("; ")}`,
        };
  const outChecks = [
    ...checks.filter((c) => c.id === "schema.port-plan"),
    recipeCheck,
  ];
  const req = ["schema.port-plan", "schema.recipegame"];
  const result = overall(req, outChecks);
  const { outPath, receipt } = writeReceipt(projectDir, "gate-recipe.json", {
    command: "recipe",
    lane: "static",
    timestamp: new Date().toISOString(),
    result,
    passed: result === "PASSED",
    required_checks: req,
    checks: outChecks,
    artifacts: [outFile],
  });
  printSummary("recipe", receipt, outPath);
  console.log(`Web Converter : ${webUrl}`);
  console.log(`Deep-Link     : ${webUrl}?recipe=<raw-url-to-recipegame.json>\n`);
  process.exitCode = exitCodeForResult(result);
}

function printSummary(label, receipt, outPath) {
  console.log(`\n=== portify ${label} ===`);
  if (receipt.feasibility) console.log(`Feasibility : ${receipt.feasibility.toUpperCase()}`);
  console.log(`Result      : ${receipt.result || (receipt.passed ? "PASSED" : "FAILED")}`);
  for (const c of receipt.checks) {
    const icon = c.status === "pass" ? "[PASS]" : c.status === "warn" ? "[WARN]" : c.status === "skip" ? "[SKIP]" : "[FAIL]";
    console.log(`  ${icon} ${c.id}: ${c.message}`);
    if (c.repair_hint && (c.status === "fail" || c.status === "warn")) {
      console.log(`         -> Fix: ${c.repair_hint}`);
    }
  }
  console.log(`Receipt     : ${outPath}`);
  console.log(`SHA-256     : ${receipt.digest_sha256.slice(0, 16)}...\n`);
}

function printHelp() {
  console.log(`portify v${VERSION} — Gated Cross-Platform Game Porting CLI

Usage:
  portify init            --dir <ports/game-id> --id <game-id> [--from windows-x64] [--to android-arm64|android-armv7-legacy|windows-x64|linux-x64|linux-arm64|macos-arm64] [--path engine-runtime-swap] [--mode decoupled-shell] [--template rpgmv|godot4|godot3|mkxpz|gamemaker|fna|love2d|renpy|portmaster]
  portify doctor          --project <dir> [--source <game-dir-or-console-image>] [--tier tier-1gb-handheld|tier-2gb-entry|tier-4gb-mid|tier-8gb-flagship]
  portify runtime         <list|match> [--project <dir>] [--source <game-dir>] [--to <target>] [--engine <name>]
  portify validate        --project <dir>
  portify verify          --project <dir> [--lane headless|adb|avd|pc|parity] [--shell-dir <dir>] [--so-dir <dir>] [--apk <file.apk>] [--bin <exe>] [--package <pkg>] [--serial <id>] [--launch] [--torture] [--wait <sec>] [--health-log <file>] [--shot <img.png>] [--ref-shot <ref.png>] [--port-shot <port.png>] [--auto-crop-bars] [--out-diff <diff.png>]
  portify shader-audit    --project <dir> [--dir <shader_dump_or_overrides>] [--no-glslang]
  portify cook            --project <dir> --source <game-assets-dir> [--out <cooked-dir>] [--profile tier-4gb-mid] [--dry-run]
  portify recipe          --project <dir> [--source <game-dir-or-image>] [--out <recipegame.json>] [--profile tier-4gb-mid] [--web-url <url>]
  portify export-controls --project <dir> --format gptokeyb2 [--out <portname.ini>]
  portify visual          --project <dir> --shot <img.png> [--prev-shot <img.png>] [--checkpoint <id>] [--expects-motion]
  portify diverge         --project <dir> --ref-dir <ref_frames/> --port-dir <port_frames/> [--auto-crop-bars]
  portify matrix          --project <dir> [--set <GATE=pass|fail|not_run|not_applicable>] [--reason "..."] [--signoff --reviewer "Name"]
  portify loc             <init|verify> --project <dir> [--from ja] [--to en|id]
  portify patch-check     --project <dir> [--patches-dir patches]
  portify selftest
  portify trace           --project <dir> [--serial <device-id> | --log <trace.log>] [--apk <file.apk>] [--approve]
  portify pivot           --project <dir> --to <target> [--record]
  portify report          --project <dir> [--out <dashboard.html>]
`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  if (args.version) {
    console.log(VERSION);
    process.exit(0);
  }
  const cmd = args._[0];
  if (args.help || !cmd) {
    printHelp();
    process.exit(0);
  }

  switch (cmd) {
    case "init":
      cmdInit(args);
      break;
    case "doctor":
      cmdDoctor(args);
      break;
    case "runtime":
      cmdRuntime(args);
      break;
    case "validate":
      cmdValidate(args);
      break;
    case "verify":
      cmdVerify(args);
      break;
    case "shader-audit":
      cmdShaderAudit(args);
      break;
    case "cook":
      cmdCook(args);
      break;
    case "recipe":
      cmdRecipe(args);
      break;
    case "export-controls":
      cmdExportControls(args);
      break;
    case "visual":
      cmdVisual(args);
      break;
    case "diverge":
      cmdDiverge(args);
      break;
    case "matrix":
      cmdMatrix(args);
      break;
    case "loc":
      cmdLoc(args);
      break;
    case "patch-check":
      cmdPatchCheck(args);
      break;
    case "selftest":
      cmdSelftest();
      break;
    case "trace":
      cmdTrace(args);
      break;
    case "pivot":
      cmdPivot(args);
      break;
    case "report":
      cmdReport(args);
      break;
    default:
      printHelp();
      process.exit(2);
  }
}
