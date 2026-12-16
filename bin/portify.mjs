#!/usr/bin/env node
/**
 * portify CLI (v0.4.0)
 * Deterministic, gated game porting pipeline:
 *   init | doctor | validate | verify | trace | pivot | report
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORTIFY_ROOT = path.resolve(__dirname, "..");
const VERSION = "0.4.0";
const IS_WIN = process.platform === "win32";

const VALID_PATHS = [
  "static-recomp",
  "decomp-reimpl",
  "engine-runtime-swap",
  "engine-rebuild",
  "embedded-emulator",
  "pivot-delta",
];
const VALID_TARGETS = [
  "android-arm64",
  "android-armv7-legacy",
  "windows-x64",
  "linux-x64",
  "linux-arm64",
  "macos-arm64",
];
const VALID_PACKAGING_MODES = ["decoupled-shell", "bundled-standalone"];
const VALID_DISTRIBUTIONS = [
  "android-sideload-apk-arm64",
  "android-sideload-apk-armv7-legacy",
  "pc-portable",
  "pc-appimage",
  "pc-installer",
];
const VALID_PORTABILITY = ["agnostic", "adapt", "platform_specific", "unknown"];
const VALID_CONTROL_TYPES = [
  "stick",
  "dpad",
  "button",
  "drag-zone",
  "direct-touch",
  "radial",
];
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
const COMMERCIAL_ASSET_REGEX = /\.(iso|cue|pck|rgss3a|rpgmvp|rpgmvo|xex|z64|v64|n64|gcm|rvz)$/i;
const SHELL_TEMPLATE_MAP = {
  rpgmv: "rpgmv-webview",
  godot4: "godot4-decoupled",
  mkxpz: "mkxpz-rgss3",
};

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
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

function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return { ok: false, error: `Missing file: ${filePath}` };
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    return { ok: true, data: JSON.parse(raw), raw };
  } catch (err) {
    return { ok: false, error: `Invalid JSON in ${filePath}: ${err.message}` };
  }
}

function getGitHead(dir) {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "--short", "HEAD"], {
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  } catch {
    return "untracked";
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

/**
 * Cross-platform tool resolver (Windows .exe + Unix + Android SDK/NDK auto-probing).
 */
function resolveTool(toolName) {
  const exe = IS_WIN ? `${toolName}.exe` : toolName;
  // 1. Check PATH using `where` (Windows) or `which` (Unix)
  try {
    const finder = IS_WIN ? "where" : "which";
    const out = execFileSync(finder, [exe], { stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim()
      .split(/\r?\n/)[0];
    if (out && fs.existsSync(out.trim())) return out.trim();
  } catch {
    // Fallback to SDK probing below
  }

  // 2. Auto-probe Android SDK / NDK locations
  for (const sdk of getAndroidSdkRoots()) {
    if (toolName === "adb") {
      const p = path.join(sdk, "platform-tools", exe);
      if (fs.existsSync(p)) return p;
    }
    if (toolName === "zipalign" || toolName === "apksigner" || toolName === "aapt2") {
      const btDir = path.join(sdk, "build-tools");
      if (fs.existsSync(btDir)) {
        const versions = fs.readdirSync(btDir).sort(compareSemverDesc);
        for (const v of versions) {
          const p = path.join(btDir, v, exe);
          if (fs.existsSync(p)) return p;
        }
      }
    }
    if (toolName === "llvm-objdump") {
      const ndkDir = path.join(sdk, "ndk");
      if (fs.existsSync(ndkDir)) {
        const versions = fs.readdirSync(ndkDir).sort(compareSemverDesc);
        for (const v of versions) {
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

/**
 * Pure-Node zero-dependency ZIP Central Directory reader (for direct APK entry inspection).
 */
function listZipEntries(zipPath) {
  const buf = fs.readFileSync(zipPath);
  const minEocd = 22;
  if (buf.length < minEocd) throw new Error("File too small to be a valid ZIP/APK");
  const searchStart = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - minEocd; i >= searchStart; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) throw new Error("ZIP End-of-Central-Directory signature not found");

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  let cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries = [];
  for (let i = 0; i < totalEntries && cdOffset + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(cdOffset) !== 0x02014b50) break;
    const method = buf.readUInt16LE(cdOffset + 10);
    const compSize = buf.readUInt32LE(cdOffset + 20);
    const uncompSize = buf.readUInt32LE(cdOffset + 24);
    const nameLen = buf.readUInt16LE(cdOffset + 28);
    const extraLen = buf.readUInt16LE(cdOffset + 30);
    const commentLen = buf.readUInt16LE(cdOffset + 32);
    const localHeaderOffset = buf.readUInt32LE(cdOffset + 42);
    const name = buf.toString("utf8", cdOffset + 46, cdOffset + 46 + nameLen);
    entries.push({ name, method, compSize, uncompSize, localHeaderOffset });
    cdOffset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function extractZipEntries(zipPath, predicate, outDir) {
  const buf = fs.readFileSync(zipPath);
  const entries = listZipEntries(zipPath).filter(predicate);
  const extracted = [];
  fs.mkdirSync(outDir, { recursive: true });
  for (const e of entries) {
    const lh = e.localHeaderOffset;
    if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== 0x04034b50) continue;
    const nameLen = buf.readUInt16LE(lh + 26);
    const extraLen = buf.readUInt16LE(lh + 28);
    const dataStart = lh + 30 + nameLen + extraLen;
    const rawSlice = buf.subarray(dataStart, dataStart + e.compSize);
    let outBuf;
    if (e.method === 0) outBuf = rawSlice;
    else if (e.method === 8) outBuf = zlib.inflateRawSync(rawSlice);
    else continue;
    const dest = path.join(outDir, path.basename(e.name));
    fs.writeFileSync(dest, outBuf);
    extracted.push(dest);
  }
  return extracted;
}

const DEFAULT_IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "build",
  "dist",
  ".gradle",
  "games",
  "game_input",
  "roms",
  "isos",
]);

function walkFiles(dir, maxDepth = 4, depth = 0, out = [], ignoreDirs = DEFAULT_IGNORED_DIRS) {
  if (depth > maxDepth || !fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ignoreDirs.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, maxDepth, depth + 1, out, ignoreDirs);
    } else {
      out.push(full);
    }
  }
  return out;
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(s, d);
    } else if (!fs.existsSync(d)) {
      fs.copyFileSync(s, d);
    }
  }
}

function writeReceipt(projectDir, filename, payload) {
  const receiptsDir = path.join(projectDir, "receipts");
  fs.mkdirSync(receiptsDir, { recursive: true });
  const body = { ...payload };
  delete body.digest_sha256;
  const canonical = JSON.stringify(body, null, 2);
  const receipt = { ...body, digest_sha256: sha256(canonical) };
  const outPath = path.join(receiptsDir, filename);
  fs.writeFileSync(outPath, JSON.stringify(receipt, null, 2) + "\n", "utf8");
  return { outPath, receipt };
}

function selectAdbSerial(adbBin, explicitSerial) {
  const lines = execFileSync(adbBin, ["devices"], { stdio: ["ignore", "pipe", "pipe"] })
    .toString()
    .trim()
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.trim())
    .filter((l) => l.includes("\tdevice"));

  const serials = lines.map((l) => l.split("\t")[0]);
  if (serials.length === 0) return { ok: false, error: "No authorized Android device connected via adb" };
  if (explicitSerial) {
    if (!serials.includes(explicitSerial)) {
      return { ok: false, error: `Requested --serial '${explicitSerial}' not found. Connected: ${serials.join(", ")}` };
    }
    return { ok: true, serial: explicitSerial };
  }
  if (serials.length === 1) return { ok: true, serial: serials[0] };
  const physical = serials.filter((s) => !s.startsWith("emulator-"));
  if (physical.length === 1) {
    return { ok: true, serial: physical[0], note: `Auto-selected physical device ${physical[0]} (multiple devices attached: ${serials.join(", ")})` };
  }
  return {
    ok: false,
    error: `Multiple Android devices connected (${serials.join(", ")}). Re-run with --serial <device-id>.`,
  };
}

function validateContracts(projectDir) {
  const checks = [];
  const planRes = readJsonSafe(path.join(projectDir, "port-plan.json"));
  const profileRes = readJsonSafe(path.join(projectDir, "port-profile.json"));
  const controlsRes = readJsonSafe(path.join(projectDir, "controls.json"));

  // 1. port-plan.json
  if (!planRes.ok) {
    checks.push({ id: "schema.port-plan", status: "fail", message: planRes.error });
  } else {
    const p = planRes.data;
    const errs = [];
    if (p.schema_version !== "1.0") errs.push("schema_version must be '1.0'");
    if (!p.game_id) errs.push("missing game_id");
    if (!VALID_PATHS.includes(p.selected_path)) errs.push(`invalid selected_path: ${p.selected_path}`);
    if (!VALID_TARGETS.includes(p.target_platform)) errs.push(`invalid target_platform: ${p.target_platform}`);
    if (!p.packaging || !VALID_PACKAGING_MODES.includes(p.packaging.mode)) {
      errs.push("packaging.mode must be 'decoupled-shell' or 'bundled-standalone'");
    }
    if (!p.packaging || !VALID_DISTRIBUTIONS.includes(p.packaging.distribution)) {
      errs.push("packaging.distribution must be sideload APK or PC target (no Play Store AAB/PAD)");
    }
    if (!Array.isArray(p.milestones) || p.milestones.length === 0) {
      errs.push("milestones must be a non-empty array");
    }
    checks.push({
      id: "schema.port-plan",
      status: errs.length ? "fail" : "pass",
      message: errs.length ? errs.join("; ") : "port-plan.json valid",
    });
  }

  // 2. port-profile.json
  if (!profileRes.ok) {
    checks.push({ id: "schema.port-profile", status: "fail", message: profileRes.error });
  } else {
    const pr = profileRes.data;
    const errs = [];
    if (pr.schema_version !== "1.0") errs.push("schema_version must be '1.0'");
    if (!pr.game || !pr.game.id || !pr.game.code_origin || !pr.game.license) {
      errs.push("game.{id, code_origin, license} are required");
    }
    if (!pr.baseline || !pr.baseline.repo_commit) errs.push("baseline.repo_commit is required");
    if (!Array.isArray(pr.layers) || pr.layers.length === 0) {
      errs.push("layers must be a non-empty array");
    } else {
      for (const l of pr.layers) {
        if (!VALID_PORTABILITY.includes(l.portability)) {
          errs.push(`invalid layer portability '${l.portability}' on ${l.name}`);
        }
      }
    }
    checks.push({
      id: "schema.port-profile",
      status: errs.length ? "fail" : "pass",
      message: errs.length ? errs.join("; ") : "port-profile.json valid",
    });
  }

  // 3. controls.json
  if (!controlsRes.ok) {
    checks.push({ id: "schema.controls", status: "fail", message: controlsRes.error });
  } else {
    const c = controlsRes.data;
    const errs = [];
    const warns = [];
    if (c.schema_version !== "1.0") errs.push("schema_version must be '1.0'");
    if (!Array.isArray(c.actions) || c.actions.length === 0) errs.push("actions must be non-empty");
    const actionSet = new Set(c.actions || []);
    if (!c.states || typeof c.states !== "object" || Object.keys(c.states).length === 0) {
      errs.push("states must define at least one state");
    } else {
      for (const [stateName, stateDef] of Object.entries(c.states)) {
        const seenIds = new Set();
        const ctrls = stateDef.controls || [];
        if (stateDef.hook_verified === false) {
          warns.push(`state '${stateName}' is not yet runtime-hook verified`);
        }
        for (const ctrl of ctrls) {
          if (seenIds.has(ctrl.id)) errs.push(`duplicate control id '${ctrl.id}' in state '${stateName}'`);
          seenIds.add(ctrl.id);
          if (!VALID_CONTROL_TYPES.includes(ctrl.type)) {
            errs.push(`invalid control type '${ctrl.type}' on '${ctrl.id}'`);
          }
          if (!actionSet.has(ctrl.action)) {
            errs.push(`control '${ctrl.id}' references undeclared action '${ctrl.action}'`);
          }
          if (ctrl.type !== "drag-zone" && ctrl.type !== "direct-touch") {
            const dim = Math.min(ctrl.size || ctrl.width || 64, ctrl.size || ctrl.height || 64);
            if (dim < 48) {
              errs.push(`control '${ctrl.id}' in '${stateName}' is ${dim}dp (< 48dp minimum touch target)`);
            }
          }
        }
      }
    }
    checks.push({
      id: "schema.controls",
      status: errs.length ? "fail" : warns.length ? "warn" : "pass",
      message: errs.length
        ? errs.join("; ")
        : warns.length
        ? `controls.json valid with warnings: ${warns.join("; ")}`
        : "controls.json valid (all targets >= 48dp, all actions declared)",
    });
  }

  return { checks, plan: planRes.data, profile: profileRes.data, controls: controlsRes.data };
}

function readHeadBytes(filePath, maxBytes) {
  const fd = fs.openSync(filePath, "r");
  try {
    const stat = fs.fstatSync(fd);
    const len = Math.min(stat.size, maxBytes);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, 0);
    return buf;
  } finally {
    fs.closeSync(fd);
  }
}

function parseUnityVerTuple(verStr) {
  const m = verStr.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [parseInt(m[1], 10), parseInt(m[2], 10), parseInt(m[3], 10)];
}

function verLt(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i];
  }
  return false;
}

function inspectPeArch(dllPath) {
  try {
    const buf = readHeadBytes(dllPath, 1024);
    if (buf.length < 64 || buf.readUInt16LE(0) !== 0x5a4d) return null;
    const peOff = buf.readUInt32LE(60);
    if (peOff + 6 > buf.length || buf.toString("ascii", peOff, peOff + 4) !== "PE\0\0") return null;
    const machine = buf.readUInt16LE(peOff + 4);
    if (machine === 0x014c) return "x86";
    if (machine === 0x8664) return "x64";
    if (machine === 0xaa64) return "arm64";
    return `0x${machine.toString(16)}`;
  } catch {
    return null;
  }
}

function tokenizeName(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !["game", "port", "android", "data", "demo", "the"].includes(t));
}

/**
 * Deterministic source-root scanner for `portify doctor --source <game-dir>`.
 * Supports RPG Maker MV/MZ/VX Ace, Godot, Native C/C++, and deep Unity binary probing.
 */
function scanSourceGameDir(sourceDir) {
  const checks = [];
  if (!fs.existsSync(sourceDir)) {
    checks.push({ id: "doctor.source-scan", status: "fail", message: `Source directory not found: ${sourceDir}` });
    return checks;
  }
  const files = walkFiles(sourceDir, 6, 0, [], new Set([".git", "node_modules"]));
  const rels = files.map((f) => path.relative(sourceDir, f).replace(/\\/g, "/"));
  const lowerRels = rels.map((r) => r.toLowerCase());

  // Engine detection (RPG Maker, Godot, Unity, Visual Novels, Native C/C++)
  const engines = [];
  if (lowerRels.some((r) => r.endsWith("js/rpg_core.js"))) engines.push("RPG Maker MV");
  if (lowerRels.some((r) => r.endsWith("js/rmmz_core.js"))) engines.push("RPG Maker MZ");
  if (lowerRels.some((r) => r.endsWith("game.rgss3a"))) engines.push("RPG Maker VX Ace (RGSS3)");
  if (lowerRels.some((r) => r.endsWith(".pck") && !r.endsWith("scene.pck"))) engines.push("Godot (.pck)");
  const isEntis = lowerRels.some((r) => /\.(noa|csx|eri|mio|mei)$/.test(r));
  const isKiriKiri = lowerRels.some((r) => r.endsWith(".xp3"));
  const isRenPy = lowerRels.some((r) => r.endsWith(".rpa"));
  const isNScripter = lowerRels.some((r) => r.endsWith(".nsa") || r.endsWith("nscript.dat"));
  const isSiglus = lowerRels.some((r) => r.endsWith("scene.pck") || r.endsWith("seen.txt"));
  if (isEntis) engines.push("Entis GLS / Cotopha (VN)");
  if (isKiriKiri) engines.push("KiriKiri / KirikiriZ (VN)");
  if (isRenPy) engines.push("Ren'Py (VN)");
  if (isNScripter) engines.push("NScripter / ONScripter (VN)");
  if (isSiglus) engines.push("Siglus / RealLive (VN)");
  const isUnity = lowerRels.some(
    (r) =>
      r.includes("managed/assembly-csharp.dll") ||
      r.endsWith("/maindata") ||
      r === "maindata" ||
      r.endsWith("/globalgamemanagers") ||
      r === "globalgamemanagers"
  );
  if (isUnity) engines.push("Unity Mono");
  if (lowerRels.some((r) => r.endsWith("cmakelists.txt"))) engines.push("Native C/C++ (CMake)");

  checks.push({
    id: "doctor.source-engine",
    status: "pass",
    message: engines.length ? `Detected engine(s) in source: ${engines.join(", ")} (${files.length} files scanned)` : `Scanned ${files.length} files (custom/unknown engine)`,
  });

  // Root .exe PE architecture probe
  const exeArchs = [];
  for (let i = 0; i < files.length; i++) {
    if (!rels[i].includes("/") && lowerRels[i].endsWith(".exe")) {
      const arch = inspectPeArch(files[i]);
      if (arch) exeArchs.push(`${rels[i]} (${arch})`);
    }
  }
  if (exeArchs.length > 0) {
    checks.push({
      id: "doctor.pe-executables",
      status: "pass",
      message: `Detected Windows PE executable(s): ${exeArchs.slice(0, 5).join(", ")}`,
    });
  }

  // Japanese VN / Shift-JIS (CP932) encoding warning
  const hasNonAsciiNames = rels.some((r) => /[^\x00-\x7f]/.test(r));
  if (isEntis || isKiriKiri || isNScripter || isSiglus || hasNonAsciiNames) {
    checks.push({
      id: "doctor.encoding-shift-jis",
      status: "warn",
      message: "Japanese VN engine or non-ASCII filenames detected — verify Shift-JIS / CP932 -> UTF-8 conversion in VFS, archive reader, and text renderer.",
    });
  }

  // --- Deep Unity Binary Probe ---
  if (isUnity) {
    // 1. Unity version from mainData / globalgamemanagers
    const metaIdx = lowerRels.findIndex(
      (r) => r.endsWith("/globalgamemanagers") || r === "globalgamemanagers" || r.endsWith("/maindata") || r === "maindata"
    );
    if (metaIdx !== -1) {
      const head = readHeadBytes(files[metaIdx], 4096).toString("latin1");
      const vm = head.match(/\b(\d+\.\d+\.\d+[abfp]\d+)\b/);
      if (vm) {
        const verStr = vm[1];
        const tup = parseUnityVerTuple(verStr);
        checks.push({
          id: "doctor.unity-version",
          status: "pass",
          message: `Detected Unity version ${verStr} from ${rels[metaIdx]}`,
        });
        if (tup && verLt(tup, [2017, 4, 0])) {
          checks.push({
            id: "doctor.unity-arm64-gap",
            status: "warn",
            message: `Unity ${verStr} (< 2017.4) has NO arm64-v8a Android runtime. Gate 1 Constraint Relaxation: Option A = keep arm64-v8a + 16 KB (embedded-emulator); Option B = explicitly relax to android-armv7-legacy (32-bit, 4 KB, legacy devices only) to unlock engine-runtime-swap.`,
          });
        } else if (tup && verLt(tup, [2022, 3, 56])) {
          checks.push({
            id: "doctor.unity-16kb-gap",
            status: "warn",
            message: `Unity ${verStr} (< 2022.3.56f1) lacks native 16 KB page alignment in stock Android player binaries.`,
          });
        }
      }
    }

    // 2. Shader SubProgram probe in sharedassets0.assets / resources.assets / mainData (bounded to 2 MB per file)
    const shaderCandidates = files.filter((f, idx) =>
      /(sharedassets0\.assets|resources\.assets|maindata)$/i.test(lowerRels[idx])
    );
    let sawPcShader = false;
    let sawGlesShader = false;
    for (const sf of shaderCandidates) {
      const chunk = readHeadBytes(sf, 2 * 1024 * 1024).toString("latin1");
      if (/SubProgram\s+"(d3d9|d3d11|d3d11_9x)/i.test(chunk) || /\bDXBC\b/.test(chunk)) sawPcShader = true;
      if (/SubProgram\s+"(gles|gles3|vulkan)/i.test(chunk)) sawGlesShader = true;
    }
    if (sawPcShader && !sawGlesShader) {
      checks.push({
        id: "doctor.unity-dxbc-only",
        status: "warn",
        message: "PC-only Unity shaders detected (d3d9/d3d11/DXBC, 0 GLES subprograms). Evaluate Unity Shader Fallback & Runtime Remapping (unity_builtin_extra + selective GLES injection + dnlib shim) in references/asset-shader-pipeline.md.",
      });
    } else if (sawGlesShader) {
      checks.push({
        id: "doctor.unity-shaders",
        status: "pass",
        message: "Detected mobile GLES/GLES3/Vulkan shader SubPrograms in Unity assets.",
      });
    }

    // 3. MovieTexture (.ogv) & UnityRaw bundles
    const ogvCount = lowerRels.filter((r) => r.endsWith(".ogv")).length;
    if (ogvCount > 0) {
      checks.push({
        id: "doctor.unity-movietexture-ogv",
        status: "warn",
        message: `Detected ${ogvCount} .ogv MovieTexture video(s) — Unity Android does not support desktop MovieTexture; convert to H.264 .mp4 + Handheld/VideoPlayer shim.`,
      });
    }
    let unityRawCount = 0;
    for (let i = 0; i < files.length; i++) {
      if (/\.(unity3d|assetbundle|bundle)$/i.test(lowerRels[i])) {
        const hdr = readHeadBytes(files[i], 16).toString("ascii");
        if (hdr.startsWith("UnityRaw")) unityRawCount++;
      }
    }
    if (unityRawCount > 0) {
      checks.push({
        id: "doctor.unity-raw-bundles",
        status: "warn",
        message: `Detected ${unityRawCount} UnityRaw AssetBundle(s) — verify compression/memory budget and streaming loader on Android.`,
      });
    }

    // 4. Native desktop Plugins/*.dll PE architecture inspection
    const pluginDlls = [];
    for (let i = 0; i < files.length; i++) {
      if (lowerRels[i].includes("plugins/") && lowerRels[i].endsWith(".dll")) {
        const arch = inspectPeArch(files[i]);
        if (arch) pluginDlls.push(`${path.basename(files[i])} (${arch})`);
      }
    }
    if (pluginDlls.length > 0) {
      checks.push({
        id: "doctor.unity-native-plugins",
        status: "warn",
        message: `Native desktop DLLs in Plugins/: ${pluginDlls.slice(0, 8).join(", ")} — require ARM replacement or clean stubbing.`,
      });
    }
  }

  // RPG Maker MV/MZ traps
  const oggCount = lowerRels.filter((r) => r.endsWith(".ogg") || r.endsWith(".rpgmvo")).length;
  const m4aCount = lowerRels.filter((r) => r.endsWith(".m4a") || r.endsWith(".rpgmvm")).length;
  if ((engines.includes("RPG Maker MV") || engines.includes("RPG Maker MZ")) && oggCount > 0 && m4aCount === 0) {
    checks.push({
      id: "doctor.rpgmv-ogg-trap",
      status: "warn",
      message: `Found ${oggCount} .ogg audio files and 0 .m4a files! Override AudioManager.audioFileExt() on mobile to prevent 100% audio 404s.`,
    });
  }
  const plusPlugins = rels.filter((r) => /plugins\/.*\+.*\.js$/i.test(r));
  if (plusPlugins.length > 0) {
    checks.push({
      id: "doctor.rfc3986-plus-filenames",
      status: "warn",
      message: `Found ${plusPlugins.length} plugin(s) with '+' in filename (e.g. ${path.basename(plusPlugins[0])}). Use RFC 3986 Uri.decode, NOT URLDecoder.decode!`,
    });
  }
  if (lowerRels.some((r) => r.endsWith("disablemouse.js"))) {
    checks.push({
      id: "doctor.disable-mouse-plugin",
      status: "warn",
      message: "Detected DisableMouse.js — canvas taps will be ignored; overlay must inject keyboard/gamepad events.",
    });
  }
  if (lowerRels.some((r) => r.endsWith("srd_translationengine.js"))) {
    checks.push({
      id: "doctor.srd-process-shim",
      status: "warn",
      message: "Detected SRD_TranslationEngine.js — inject window.process = { versions: { 'node-webkit': '0.0.0' } } before js/plugins.js.",
    });
  }
  const encryptedMv = lowerRels.filter((r) => r.endsWith(".rpgmvp") || r.endsWith(".rpgmvo")).length;
  if (encryptedMv > 0) {
    checks.push({
      id: "doctor.rpgmv-encrypted",
      status: "pass",
      message: `Detected ${encryptedMv} encrypted RPG Maker MV assets (.rpgmvp/.rpgmvo) — handled natively by Decrypter if System.json key is preserved.`,
    });
  }

  // PC SDK & S3TC texture traps
  if (lowerRels.some((r) => r.includes("steam_api"))) {
    checks.push({
      id: "doctor.steamworks-detected",
      status: "warn",
      message: "Detected Steamworks DLL in source — requires clean stubbing (see references/stubbing-kit.md).",
    });
  }
  const ddsCount = lowerRels.filter((r) => r.endsWith(".dds")).length;
  if (ddsCount > 0) {
    checks.push({
      id: "doctor.s3tc-dds-textures",
      status: "warn",
      message: `Detected ${ddsCount} .dds (likely S3TC/BCn) textures — schedule PC Asset Cooker transcoding to ASTC/ETC2/KTX2.`,
    });
  }

  return checks;
}

function cmdInit(args) {
  const dir = path.resolve(args.dir || "./new-port");
  const id = args.id || path.basename(dir);
  const from = args.from || "ps2";
  const to = args.to || "android-arm64";
  const selectedPath = VALID_PATHS.includes(args.path) ? args.path : "decomp-reimpl";
  const mode = VALID_PACKAGING_MODES.includes(args.mode) ? args.mode : "decoupled-shell";
  const templateKey = args.template ? String(args.template).toLowerCase() : null;

  fs.mkdirSync(path.join(dir, "receipts"), { recursive: true });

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
      package_name: `id.portify.${id.replace(/[^a-z0-9]/gi, "").toLowerCase()}`,
      app_name: id,
      icon_source: "Extract original game icon from game executable/assets at build time",
      shell_dir: templateKey ? "shell" : ".",
      min_sdk: to === "android-armv7-legacy" ? 21 : 26,
      target_sdk: to === "android-armv7-legacy" ? 28 : 35,
      page_size_16kb: to === "android-arm64",
      offline_by_design: true,
      cooker_location: mode === "decoupled-shell" ? "pc-companion-pack" : "pc-build-time",
    },
    graphics: {
      backend: "vulkan",
      texture_target: "ktx2-uastc",
      shader_pipeline: "source -> glslang/DXC -> SPIR-V -> Vulkan",
      pipeline_cache: true,
    },
    pal_vfs: {
      pal_base: templateKey === "rpgmv" ? "capacitor" : templateKey === "godot4" ? "godot" : templateKey === "mkxpz" ? "mkxp-z" : "sdl3",
      case_insensitive_vfs: true,
      atomic_saves: true,
      thermal_scaling: true,
    },
    milestones: [
      { id: "M0", title: "Doctor & PC Baseline Build", gate: "portify doctor feasible + PC build passes", status: "pending" },
      { id: "M1", title: "PAL & VFS Boot", gate: "Main menu boots on Android arm64-v8a", status: "pending" },
      { id: "M2", title: "Renderer & Shaders", gate: "One level renders cleanly on Adreno & Mali", status: "pending" },
      { id: "M3", title: "Lifecycle, Saves & Cooker", gate: "8-point torture tests + reproducible import SHA-256", status: "pending" },
      { id: "M4", title: "Verified Controls & Pivot", gate: "Game completable via touch + port-profile.json extracted", status: "pending" },
    ],
  };

  const profile = {
    schema_version: "1.0",
    game: { id, title: id, code_origin: "source", license: "UNKNOWN" },
    baseline: { repo_commit: getGitHead(dir), toolchain: { ndk: "r28", sdl: "3" } },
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

  for (const [tpl, dest] of [
    ["HANDOFF.template.md", "HANDOFF.md"],
    ["MEMORY.template.md", "MEMORY.md"],
  ]) {
    const src = path.join(PORTIFY_ROOT, "templates", tpl);
    if (fs.existsSync(src) && !fs.existsSync(path.join(dir, dest))) {
      fs.copyFileSync(src, path.join(dir, dest));
    }
  }

  if (templateKey) {
    const tplFolder = SHELL_TEMPLATE_MAP[templateKey];
    if (!tplFolder) {
      console.error(`Unknown --template '${templateKey}'. Supported: ${Object.keys(SHELL_TEMPLATE_MAP).join(", ")}`);
      process.exit(1);
    }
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
  const { checks, plan, profile } = validateContracts(projectDir);
  let feasibility = "feasible";

  if (profile && plan) {
    if (profile.game.code_origin === "binary_only" && plan.selected_path === "decomp-reimpl") {
      if (feasibility === "feasible") feasibility = "conditional";
      checks.push({
        id: "doctor.code-origin",
        status: "warn",
        message: "code_origin is 'binary_only' with path 'decomp-reimpl' — valid for clean-room engine reimplementation (consider setting code_origin: 'clean_room_reimpl' once engine scaffold exists).",
      });
    } else if (profile.game.code_origin === "binary_only" && plan.selected_path !== "embedded-emulator") {
      feasibility = "infeasible";
      checks.push({
        id: "doctor.code-origin",
        status: "fail",
        message: "code_origin is 'binary_only' without decomp/recomp; switch selected_path to 'embedded-emulator' or 'decomp-reimpl' (clean-room) or abort.",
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

  // Optional --source deterministic game scanner + Stale-Contract Guard
  if (args.source) {
    const resolvedSrc = path.resolve(args.source);
    if (plan) {
      const planTokens = new Set([...tokenizeName(plan.game_id), ...tokenizeName(plan.game_title)]);
      const srcTokens = tokenizeName(path.basename(resolvedSrc));
      if (planTokens.size > 0 && srcTokens.length > 0 && !srcTokens.some((t) => planTokens.has(t))) {
        if (feasibility === "feasible") feasibility = "conditional";
        checks.push({
          id: "doctor.stale-contract",
          status: "warn",
          message: `Possible stale workspace contracts: port-plan.json ('${plan.game_id}') does not match --source folder ('${path.basename(resolvedSrc)}'). Run 'portify init' in a fresh folder for a new game.`,
        });
      }
    }
    const srcChecks = scanSourceGameDir(resolvedSrc);
    checks.push(...srcChecks);
    if (srcChecks.some((c) => c.status === "warn") && feasibility === "feasible") {
      feasibility = "conditional";
    }
  }

  // Project scan: case collisions, hardcoded 4096, DXBC
  const files = walkFiles(projectDir, 4);
  const lowerMap = new Map();
  const collisions = [];
  const hardcoded4096 = [];
  const dxbcHits = [];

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
      if (/\b4096\b/.test(txt) && /(page|mmap|align|alloc)/i.test(txt)) {
        hardcoded4096.push(rel);
      }
      if (/DXBC/i.test(txt) && /shader/i.test(txt)) {
        dxbcHits.push(rel);
      }
    }
  }

  checks.push({
    id: "doctor.vfs-case-collisions",
    status: collisions.length ? "fail" : "pass",
    message: collisions.length ? `Case collisions found: ${collisions.join(", ")}` : "No case-sensitivity path collisions detected",
  });
  checks.push({
    id: "doctor.page-size-4096",
    status: hardcoded4096.length ? "warn" : "pass",
    message: hardcoded4096.length
      ? `Potential hardcoded 4096 page-size assumptions in: ${hardcoded4096.join(", ")}`
      : "No hardcoded 4096 page-size assumptions detected in scanned source",
  });
  if (dxbcHits.length) {
    if (feasibility === "feasible") feasibility = "conditional";
    checks.push({
      id: "doctor.dxbc-shader-trap",
      status: "warn",
      message: `DXBC shader references found in ${dxbcHits.join(", ")} — confirm GLSL/SPIR-V/source availability`,
    });
  }

  const passed = feasibility !== "infeasible" && !checks.some((c) => c.status === "fail");
  const { outPath, receipt } = writeReceipt(projectDir, "gate-doctor.json", {
    schema_version: "1.0",
    command: "doctor",
    lane: "static",
    timestamp: new Date().toISOString(),
    repo_commit: getGitHead(projectDir),
    feasibility,
    passed,
    checks,
    artifacts: [],
  });

  printSummary("doctor", receipt, outPath);
  if (!passed) process.exitCode = 1;
}

function cmdValidate(args) {
  const projectDir = path.resolve(args.project || ".");
  const { checks } = validateContracts(projectDir);
  const passed = !checks.some((c) => c.status === "fail");
  const { outPath, receipt } = writeReceipt(projectDir, "gate-validate.json", {
    schema_version: "1.0",
    command: "validate",
    lane: "static",
    timestamp: new Date().toISOString(),
    repo_commit: getGitHead(projectDir),
    passed,
    checks,
    artifacts: ["port-plan.json", "port-profile.json", "controls.json"],
  });
  printSummary("validate", receipt, outPath);
  if (!passed) process.exitCode = 1;
}

function cmdVerify(args) {
  const projectDir = path.resolve(args.project || ".");
  const lane = args.lane || "headless";
  const { checks, plan } = validateContracts(projectDir);

  if (lane === "headless") {
    const isAndroidTarget = plan && (plan.target_platform === "android-arm64" || plan.target_platform === "android-armv7-legacy");
    const isLegacy32 = plan && plan.target_platform === "android-armv7-legacy";

    // 1. Original APK branding check (app_name + icon_source)
    if (isAndroidTarget) {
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

    // 2. Scoped clean-shell commercial asset check (--shell-dir or packaging.shell_dir)
    if (plan && plan.packaging && plan.packaging.mode === "decoupled-shell") {
      const shellDir = args["shell-dir"]
        ? path.resolve(args["shell-dir"])
        : plan.packaging.shell_dir
        ? path.resolve(projectDir, plan.packaging.shell_dir)
        : projectDir;

      const files = walkFiles(shellDir, 5);
      const forbidden = files
        .filter((f) => COMMERCIAL_ASSET_REGEX.test(f))
        .map((f) => path.relative(shellDir, f));
      checks.push({
        id: "verify.clean-shell-assets",
        status: forbidden.length ? "fail" : "pass",
        message: forbidden.length
          ? `Commercial/binary game files found in shell dir (${shellDir}): ${forbidden.join(", ")}`
          : `Zero commercial/binary game archives bundled in scoped shell dir (${path.relative(projectDir, shellDir) || "."})`,
      });

      // Also inspect actual --apk ZIP entries if provided
      if (args.apk && fs.existsSync(path.resolve(args.apk))) {
        try {
          const entries = listZipEntries(path.resolve(args.apk));
          const badApk = entries.filter((e) => COMMERCIAL_ASSET_REGEX.test(e.name)).map((e) => e.name);
          checks.push({
            id: "verify.clean-shell-apk-entries",
            status: badApk.length ? "fail" : "pass",
            message: badApk.length
              ? `Commercial game files found inside decoupled-shell APK: ${badApk.slice(0, 8).join(", ")}`
              : `Inspected ${entries.length} APK ZIP entries — zero commercial game archives leaked`,
          });
        } catch (err) {
          checks.push({ id: "verify.clean-shell-apk-entries", status: "warn", message: `Could not inspect APK ZIP entries: ${err.message}` });
        }
      }
    }

    // 3. 16 KB .so alignment check (supports --so-dir OR auto-extract from --apk)
    let soFiles = [];
    let tempSoDir = null;
    if (args["so-dir"]) {
      soFiles = walkFiles(path.resolve(args["so-dir"]), 3).filter((f) => f.endsWith(".so"));
    } else if (args.apk && fs.existsSync(path.resolve(args.apk))) {
      try {
        tempSoDir = fs.mkdtempSync(path.join(os.tmpdir(), "portify-so-"));
        soFiles = extractZipEntries(
          path.resolve(args.apk),
          (e) => /^lib\/arm64-v8a\/.+\.so$/i.test(e.name),
          tempSoDir
        );
      } catch (err) {
        checks.push({ id: "verify.16kb-elf", status: "warn", message: `Failed to auto-extract .so from APK: ${err.message}` });
      }
    }

    if (args["so-dir"] || (args.apk && soFiles.length > 0)) {
      const objdumpBin = resolveTool("llvm-objdump");
      if (!objdumpBin) {
        checks.push({
          id: "verify.16kb-elf",
          status: "skip",
          message: `Found ${soFiles.length} .so lib(s)${tempSoDir ? " (auto-extracted from APK)" : ""}, but llvm-objdump not found in PATH or Android NDK`,
        });
      } else if (soFiles.length === 0) {
        checks.push({ id: "verify.16kb-elf", status: "warn", message: "No .so files found to inspect" });
      } else {
        const bad = [];
        for (const so of soFiles) {
          try {
            const out = execFileSync(objdumpBin, ["-p", so], { stdio: ["ignore", "pipe", "pipe"] }).toString();
            const loads = out.split(/\r?\n/).filter((l) => l.includes("LOAD"));
            if (loads.length === 0 || loads.some((l) => !l.includes("2**14") && !l.includes("2**15") && !l.includes("2**16"))) {
              bad.push(path.basename(so));
            }
          } catch {
            bad.push(`${path.basename(so)} (invalid ELF)`);
          }
        }
        checks.push({
          id: "verify.16kb-elf",
          status: bad.length ? (isLegacy32 ? "warn" : "fail") : "pass",
          message: bad.length
            ? `ELF LOAD alignment < 16 KB (2**14): ${bad.join(", ")}`
            : `All ${soFiles.length} .so libraries${tempSoDir ? " (auto-extracted from APK)" : ""} aligned to >= 16 KB (${path.basename(objdumpBin)})`,
        });
      }
    } else if (!args.apk) {
      checks.push({ id: "verify.16kb-elf", status: "skip", message: "Pass --so-dir <dir> or --apk <file.apk> to run llvm-objdump 16 KB LOAD alignment check" });
    }
    if (tempSoDir) fs.rmSync(tempSoDir, { recursive: true, force: true });

    // 4. Optional zipalign -P 16 & aapt2 binary branding check
    if (args.apk) {
      const apkPath = path.resolve(args.apk);
      const zipalignBin = resolveTool("zipalign");
      if (!zipalignBin) {
        checks.push({ id: "verify.16kb-apk", status: "skip", message: "zipalign not found in PATH or Android SDK build-tools" });
      } else {
        try {
          execFileSync(zipalignBin, ["-v", "-c", "-P", "16", "4", apkPath], { stdio: "pipe" });
          checks.push({ id: "verify.16kb-apk", status: "pass", message: `zipalign -P 16 verified for ${path.basename(apkPath)} (${zipalignBin})` });
        } catch {
          checks.push({ id: "verify.16kb-apk", status: isLegacy32 ? "warn" : "fail", message: `zipalign -P 16 failed for ${path.basename(apkPath)}` });
        }
      }

      const aapt2Bin = resolveTool("aapt2");
      if (!aapt2Bin) {
        checks.push({ id: "verify.apk-binary-branding", status: "skip", message: "aapt2 not found in PATH or Android SDK build-tools (cannot inspect APK label/icon)" });
      } else {
        try {
          const badging = execFileSync(aapt2Bin, ["dump", "badging", apkPath], { stdio: ["ignore", "pipe", "pipe"] }).toString();
          const labelM = badging.match(/application-label:'([^']+)'/);
          const iconM = badging.match(/application-icon-\d+:'([^']+)'/) || badging.match(/icon='([^']+)'/);
          const apkLabel = labelM ? labelM[1] : "";
          const apkIcon = iconM ? iconM[1] : "";
          if (!apkLabel || GENERIC_APP_NAMES.has(apkLabel.toLowerCase())) {
            checks.push({ id: "verify.apk-binary-branding", status: "fail", message: `APK embedded label ('${apkLabel || "missing"}') is generic; must match original game title` });
          } else if (!apkIcon) {
            checks.push({ id: "verify.apk-binary-branding", status: "warn", message: `APK embedded label='${apkLabel}', but no application-icon entry detected` });
          } else {
            checks.push({ id: "verify.apk-binary-branding", status: "pass", message: `APK binary branding verified via aapt2: label='${apkLabel}', icon='${apkIcon}'` });
          }
        } catch (err) {
          checks.push({ id: "verify.apk-binary-branding", status: "warn", message: `aapt2 dump badging failed: ${err.message}` });
        }
      }
    } else {
      checks.push({ id: "verify.16kb-apk", status: "skip", message: "Pass --apk <file.apk> to verify zipalign -P 16 & aapt2 branding" });
    }
  } else if (lane === "adb") {
    const adbBin = resolveTool("adb");
    if (!adbBin) {
      checks.push({ id: "verify.adb", status: "fail", message: "adb not found in PATH or Android SDK platform-tools" });
    } else {
      try {
        const devSel = selectAdbSerial(adbBin, args.serial);
        if (!devSel.ok) {
          checks.push({ id: "verify.adb-device", status: "fail", message: devSel.error });
        } else {
          const serial = devSel.serial;
          const pageSize = execFileSync(adbBin, ["-s", serial, "shell", "getconf", "PAGE_SIZE"]).toString().trim();
          const note = devSel.note ? ` (${devSel.note})` : "";
          checks.push({
            id: "verify.adb-device",
            status: "pass",
            message: `Connected device ${serial}, PAGE_SIZE=${pageSize}${note}`,
          });

          const pkg = args.package || plan?.packaging?.package_name;
          if (pkg) {
            const pmOut = execFileSync(adbBin, ["-s", serial, "shell", "pm", "path", pkg], { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
            if (!pmOut.includes("package:")) {
              checks.push({ id: "verify.adb-package", status: "fail", message: `Package '${pkg}' is not installed on ${serial}` });
            } else {
              checks.push({ id: "verify.adb-package", status: "pass", message: `Package '${pkg}' installed (${pmOut.split(/\r?\n/)[0]})` });
              if (args.launch) {
                try {
                  execFileSync(adbBin, ["-s", serial, "shell", "monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1"], { stdio: "ignore" });
                  checks.push({ id: "verify.adb-launch", status: "pass", message: `Launched '${pkg}' via monkey LAUNCHER intent` });
                } catch (e) {
                  checks.push({ id: "verify.adb-launch", status: "warn", message: `Launch command failed for '${pkg}': ${e.message}` });
                }
              }
              try {
                const logOut = execFileSync(adbBin, ["-s", serial, "logcat", "-d", "-t", "300"], { stdio: ["ignore", "pipe", "ignore"] }).toString();
                const crashes = logOut
                  .split(/\r?\n/)
                  .filter((l) => l.includes(pkg) && /(FATAL EXCEPTION|SIGSEGV|SIGABRT|ANR in|JNI DETECTED ERROR)/i.test(l));
                checks.push({
                  id: "verify.adb-logcat-crashes",
                  status: crashes.length ? "fail" : "pass",
                  message: crashes.length
                    ? `Detected ${crashes.length} crash/ANR line(s) for '${pkg}' in recent logcat: ${crashes[0].slice(0, 120)}`
                    : `Zero FATAL/SIGSEGV/ANR lines for '${pkg}' in recent logcat`,
                });
              } catch {
                checks.push({ id: "verify.adb-logcat-crashes", status: "skip", message: "Could not read logcat buffer" });
              }
              try {
                const memOut = execFileSync(adbBin, ["-s", serial, "shell", "dumpsys", "meminfo", pkg], { stdio: ["ignore", "pipe", "ignore"] }).toString();
                const pssM = memOut.match(/TOTAL\s+PSS:\s*(\d+)/i) || memOut.match(/TOTAL\s+(\d+)/);
                checks.push({
                  id: "verify.adb-meminfo",
                  status: "pass",
                  message: pssM ? `dumpsys meminfo '${pkg}': TOTAL PSS = ${pssM[1]} KB` : `dumpsys meminfo '${pkg}': process not currently resident`,
                });
              } catch {
                checks.push({ id: "verify.adb-meminfo", status: "skip", message: "Could not query dumpsys meminfo" });
              }
            }
          }
        }
      } catch (err) {
        checks.push({ id: "verify.adb-device", status: "fail", message: err.message });
      }
    }
  } else {
    checks.push({ id: `verify.${lane}`, status: "skip", message: `Lane '${lane}' runner configured via project CI / reference scripts` });
  }

  const passed = !checks.some((c) => c.status === "fail");
  const { outPath, receipt } = writeReceipt(projectDir, `gate-verify-${lane}.json`, {
    schema_version: "1.0",
    command: "verify",
    lane,
    timestamp: new Date().toISOString(),
    repo_commit: getGitHead(projectDir),
    passed,
    checks,
    artifacts: args.apk ? [args.apk] : [],
  });

  printSummary(`verify (${lane})`, receipt, outPath);
  if (!passed) process.exitCode = 1;
}

/**
 * `portify trace`: parses PortifyTrace state transitions from ADB logcat or a log file,
 * deduplicates observed transitions, and with --approve flips matching states in controls.json
 * to `hook_verified: true`.
 */
function cmdTrace(args) {
  const projectDir = path.resolve(args.project || ".");
  let rawLog = "";
  let sourceLabel = "";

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
    rawLog = execFileSync(adbBin, ["-s", devSel.serial, "logcat", "-d", "-s", "PortifyTrace"]).toString();
    sourceLabel = `adb:${devSel.serial}`;
  }

  const observedStates = new Set();
  const transitions = [];
  const seenTrans = new Set();

  for (const line of rawLog.split(/\r?\n/)) {
    if (!/PortifyTrace/i.test(line)) continue;
    const m = line.match(/PortifyTrace[^:]*:\s*(.+)$/i);
    if (!m) continue;
    const body = m[1].trim();
    if (!body) continue;

    if (body.includes("->")) {
      if (!seenTrans.has(body)) {
        seenTrans.add(body);
        transitions.push(body);
      }
      for (const seg of body.split("->").map((s) => s.trim()).filter(Boolean)) {
        observedStates.add(seg);
      }
    } else {
      const kvMatch = body.match(/^(?:state_push|state_pop|state)\s*=\s*([A-Za-z0-9_.-]+)/i);
      const stateMatch = body.match(/^(?:STATE|PUSH|POP)\s+([A-Za-z0-9_.-]+)/i);
      const token = kvMatch ? kvMatch[1] : stateMatch ? stateMatch[1] : body.split(/\s+/)[0];
      if (token) {
        observedStates.add(token);
        if (!seenTrans.has(body)) {
          seenTrans.add(body);
          transitions.push(body);
        }
      }
    }
  }

  const controlsPath = path.join(projectDir, "controls.json");
  const controlsRes = readJsonSafe(controlsPath);
  const approved = [];
  const checks = [
    {
      id: "trace.capture",
      status: observedStates.size > 0 ? "pass" : "warn",
      message: observedStates.size > 0
        ? `Captured ${observedStates.size} unique state(s) & ${transitions.length} unique transition(s) from ${sourceLabel}: ${[...observedStates].join(", ")}`
        : `No PortifyTrace entries found in ${sourceLabel}`,
    },
  ];

  if (args.approve && controlsRes.ok && observedStates.size > 0) {
    const c = controlsRes.data;
    const lowerObserved = new Map([...observedStates].map((s) => [s.toLowerCase(), s]));
    for (const [stateName, stateDef] of Object.entries(c.states || {})) {
      const directMatch = lowerObserved.get(stateName.toLowerCase());
      const symbolMatch = [...observedStates].find((obs) =>
        (stateDef.hook_symbol || "").toLowerCase().includes(obs.toLowerCase()) ||
        obs.toLowerCase().includes(stateName.toLowerCase())
      );
      if (directMatch || symbolMatch) {
        stateDef.hook_verified = true;
        if (!stateDef.hook_symbol || stateDef.hook_symbol.startsWith("TBD")) {
          stateDef.hook_symbol = `PortifyTrace verified: ${directMatch || symbolMatch}`;
        }
        approved.push(stateName);
      }
    }
    fs.writeFileSync(controlsPath, JSON.stringify(c, null, 2) + "\n", "utf8");
    checks.push({
      id: "trace.approve-controls",
      status: approved.length > 0 ? "pass" : "warn",
      message: approved.length > 0
        ? `Flipped hook_verified=true in controls.json for: ${approved.join(", ")}`
        : "No state names in controls.json matched observed PortifyTrace tokens",
    });
  } else if (observedStates.size > 0) {
    checks.push({
      id: "trace.approve-controls",
      status: "skip",
      message: "Re-run with --approve after confirming transitions to flip hook_verified=true in controls.json",
    });
  }

  const passed = !checks.some((c) => c.status === "fail") && observedStates.size > 0;
  const { outPath, receipt } = writeReceipt(projectDir, "gate-trace.json", {
    schema_version: "1.0",
    command: "trace",
    lane: args.log ? "static" : "adb",
    timestamp: new Date().toISOString(),
    repo_commit: getGitHead(projectDir),
    passed,
    checks,
    artifacts: ["controls.json"],
  });

  printSummary("trace", receipt, outPath);
  if (transitions.length) {
    console.log("Observed PortifyTrace transitions:");
    for (const t of transitions) console.log(`  - ${t}`);
    console.log("");
  }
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
  const head = getGitHead(projectDir);
  const stale = pr.baseline.repo_commit !== "untracked" && head !== "untracked" && pr.baseline.repo_commit !== head;

  const counts = { agnostic: 0, adapt: 0, platform_specific: 0, unknown: 0 };
  for (const l of pr.layers || []) counts[l.portability] = (counts[l.portability] || 0) + 1;
  const total = (pr.layers || []).length || 1;
  const auditedReusePct = counts.unknown > 0 ? null : Math.round((counts.agnostic / total) * 100);

  const checks = [
    {
      id: "pivot.baseline-commit",
      status: stale ? "warn" : "pass",
      message: stale
        ? `Evidence stale: profile commit (${pr.baseline.repo_commit}) != HEAD (${head})`
        : `Baseline commit verified (${pr.baseline.repo_commit})`,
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

  const { outPath, receipt } = writeReceipt(projectDir, "gate-pivot.json", {
    schema_version: "1.0",
    command: "pivot",
    lane: "static",
    timestamp: new Date().toISOString(),
    repo_commit: head,
    passed: true,
    checks,
    artifacts: ["port-profile.json"],
  });
  printSummary(`pivot -> ${target}`, receipt, outPath);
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

  const receipts = [];
  const rDir = path.join(projectDir, "receipts");
  if (fs.existsSync(rDir)) {
    for (const f of fs.readdirSync(rDir).filter((x) => x.endsWith(".json")).sort()) {
      const r = readJsonSafe(path.join(rDir, f));
      if (r.ok) receipts.push({ file: f, ...r.data });
    }
  }

  const payload = {
    generated_at: new Date().toISOString(),
    portify_version: VERSION,
    plan,
    profile,
    controls,
    receipts,
  };

  const tpl = fs.readFileSync(tplPath, "utf8");
  const safeJson = JSON.stringify(payload).replace(/<\/script>/gi, "<\\/script>");
  const html = tpl.replace("/*__PORTIFY_DATA__*/null", safeJson);

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, html, "utf8");
  console.log(`[portify report] Interactive dashboard generated: ${outFile}`);
}

function printSummary(label, receipt, outPath) {
  console.log(`\n=== portify ${label} ===`);
  if (receipt.feasibility) console.log(`Feasibility : ${receipt.feasibility.toUpperCase()}`);
  console.log(`Status      : ${receipt.passed ? "PASSED" : "FAILED"}`);
  for (const c of receipt.checks) {
    const icon = c.status === "pass" ? "[PASS]" : c.status === "warn" ? "[WARN]" : c.status === "skip" ? "[SKIP]" : "[FAIL]";
    console.log(`  ${icon} ${c.id}: ${c.message}`);
  }
  console.log(`Receipt     : ${outPath}`);
  console.log(`SHA-256     : ${receipt.digest_sha256.slice(0, 16)}...\n`);
}

function printHelp() {
  console.log(`portify v${VERSION} — Gated Cross-Platform Game Porting CLI

Usage:
  portify init     --dir <dir> --id <game-id> [--from windows-x64] [--to android-arm64] [--path engine-runtime-swap] [--mode decoupled-shell] [--template rpgmv|godot4|mkxpz]
  portify doctor   --project <dir> [--source <game-dir>]
  portify validate --project <dir>
  portify verify   --project <dir> [--lane headless|adb|avd|pc|parity] [--shell-dir <dir>] [--so-dir <dir>] [--apk <file.apk>] [--package <pkg>] [--serial <device-id>] [--launch]
  portify trace    --project <dir> [--serial <device-id> | --log <trace.log>] [--approve]
  portify pivot    --project <dir> --to <android-arm64|windows-x64|linux-x64>
  portify report   --project <dir> [--out <dashboard.html>]
`);
}

const args = parseArgs(process.argv.slice(2));
const cmd = args._[0];

switch (cmd) {
  case "init":
    cmdInit(args);
    break;
  case "doctor":
    cmdDoctor(args);
    break;
  case "validate":
    cmdValidate(args);
    break;
  case "verify":
    cmdVerify(args);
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
    break;
}
