#!/usr/bin/env node
/**
 * portify CLI (v0.7.1)
 * Deterministic, gated game porting pipeline:
 *   init | doctor | validate | verify | visual | diverge | matrix | loc | patch-check | selftest | trace | pivot | report
 *
 * Exit codes:
 *   0 = PASSED
 *   1 = FAILED
 *   2 = CLI usage / invalid lane error
 *   3 = INCOMPLETE (required checks skipped, review required, or runner not implemented)
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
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
  parseHealthLog,
  evaluateHealthSamples,
  parseStubDebt,
  matchFailurePatterns,
} from "../lib/matrix.mjs";
import { createLocalizationScaffold, verifyLocalization } from "../lib/localization.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORTIFY_ROOT = path.resolve(__dirname, "..");
const VERSION = "0.7.1";
const IS_WIN = process.platform === "win32";
const EXEC_MAX_BUFFER = 32 * 1024 * 1024;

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
const VALID_LANES = ["headless", "adb", "avd", "pc", "parity"];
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
const COMMERCIAL_ASSET_REGEX =
  /\.(iso|cue|pck|rgss3a|rpgmvp|rpgmvo|xex|z64|v64|n64|gcm|rvz|cso|chd|pbp|pmf|at3|wad|nsp|xci|3ds|cia|nds|gba|sfc|smc|nes|wbfs|ciso)$/i;
const GENERIC_BINARY_EXT_REGEX = /\.(bin|dat|pak)$/i;
const SHELL_TEMPLATE_MAP = {
  rpgmv: "rpgmv-webview",
  godot4: "godot4-decoupled",
  mkxpz: "mkxpz-rgss3",
};

/**
 * Three-state gate aggregator: skip is NEVER equal to pass.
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

function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return { ok: false, error: `Missing file: ${filePath}` };
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    return { ok: true, data: JSON.parse(raw), raw };
  } catch (err) {
    return { ok: false, error: `Invalid JSON in ${filePath}: ${err.message}` };
  }
}

function getGitInfo(dir) {
  try {
    const commit = execFileSync("git", ["-C", dir, "rev-parse", "--short", "HEAD"], {
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
    const status = execFileSync("git", ["-C", dir, "status", "--porcelain"], {
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
    return { commit, dirty: status.length > 0 };
  } catch {
    return { commit: "untracked", dirty: false };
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
 * Pure-Node zero-dependency ZIP Central Directory reader.
 * Note: Reads ZIP into memory; ZIP64 (>4 GB archives) is not supported.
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

const DEFAULT_IGNORED_DIRS = new Set([".git", "node_modules", "build", "dist", ".gradle"]);
const CLEAN_SHELL_IGNORED_DIRS = new Set([".git"]);

function walkFiles(dir, maxDepth = 4, depth = 0, out = [], ignoreDirs = DEFAULT_IGNORED_DIRS) {
  if (depth > maxDepth || !fs.existsSync(dir)) return out;
  const st = fs.statSync(dir);
  if (!st.isDirectory()) return out;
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
  const outPath = path.join(receiptsDir, filename);
  fs.writeFileSync(outPath, JSON.stringify(receipt, null, 2) + "\n", "utf8");
  return { outPath, receipt };
}

function sleepMs(ms) {
  if (ms <= 0) return;
  const end = Date.now() + ms;
  while (Date.now() < end) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(250, end - Date.now()));
  }
}

function selectAdbSerial(adbBin, explicitSerial) {
  const lines = execFileSync(adbBin, ["devices"], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: EXEC_MAX_BUFFER })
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

function readBytesAt(filePath, offset, maxBytes) {
  const fd = fs.openSync(filePath, "r");
  try {
    const stat = fs.fstatSync(fd);
    if (offset >= stat.size) return Buffer.alloc(0);
    const len = Math.min(stat.size - offset, maxBytes);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, offset);
    return buf;
  } finally {
    fs.closeSync(fd);
  }
}

function readHeadBytes(filePath, maxBytes) {
  return readBytesAt(filePath, 0, maxBytes);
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

function detectCommercialBinaryMagic(filePath) {
  try {
    const st = fs.statSync(filePath);
    const head = readHeadBytes(filePath, 16);
    const ascii = head.toString("ascii");
    if (ascii.startsWith("CISO")) return "CSO console image";
    if (ascii.startsWith("MComprHD")) return "CHD console archive";
    if (head.length >= 4 && head[0] === 0 && ascii.slice(1, 4) === "PBP") return "PSP PBP binary";
    if (ascii.startsWith("XEX2")) return "Xbox 360 XEX2 binary";
    if (head.length >= 4 && head[0] === 0x80 && head[1] === 0x37 && head[2] === 0x12 && head[3] === 0x40) return "N64 Z64 ROM";
    if (ascii.startsWith("UnityRaw") || ascii.startsWith("UnityFS")) return "Unity AssetBundle";
    if (ascii.startsWith("GDPC")) return "Godot PCK archive";
    if (ascii.startsWith("RGSSAD")) return "RPG Maker RGSS archive";
    if (st.size > 0x8006) {
      const isoMagic = readBytesAt(filePath, 0x8001, 5).toString("ascii");
      if (isoMagic === "CD001") return "ISO9660 disc image";
    }
    if (st.size > 50 * 1024 * 1024) return `large binary payload (${Math.round(st.size / (1024 * 1024))} MB)`;
    return null;
  } catch {
    return null;
  }
}

/**
 * Single-file console image probe for `portify doctor --source <file.iso|cso|chd|pbp|z64|xex>`.
 * Reads only headers via openSync/readSync — never loads multi-GB images into memory.
 */
function probeConsoleImage(imagePath) {
  const checks = [];
  const base = path.basename(imagePath);
  const st = fs.statSync(imagePath);
  const sizeMb = (st.size / (1024 * 1024)).toFixed(1);
  const head = readHeadBytes(imagePath, 64);
  const ascii = head.toString("ascii");

  if (ascii.startsWith("CISO")) {
    checks.push({
      id: "doctor.source-image",
      status: "warn",
      message: `Detected compressed PSP CSO image '${base}' (${sizeMb} MB, magic CISO). Decompress to ISO to inspect PARAM.SFO / EBOOT.BIN (retail EBOOT.BIN is usually encrypted).`,
    });
    return { checks, forceConditional: true };
  }
  if (ascii.startsWith("MComprHD")) {
    checks.push({
      id: "doctor.source-image",
      status: "warn",
      message: `Detected compressed CHD image '${base}' (${sizeMb} MB, magic MComprHD). Compressed contents cannot be inspected directly without chdman; verify disc layout (PSP/PS2) externally.`,
    });
    return { checks, forceConditional: true };
  }
  if (head.length >= 4 && head[0] === 0 && ascii.slice(1, 4) === "PBP") {
    checks.push({
      id: "doctor.source-image",
      status: "pass",
      message: `Detected PSP PBP executable/package '${base}' (${sizeMb} MB). Check whether embedded DATA.PSP is encrypted retail EBOOT.`,
    });
    return { checks, forceConditional: true };
  }
  if (head.length >= 4 && head[0] === 0x80 && head[1] === 0x37 && head[2] === 0x12 && head[3] === 0x40) {
    checks.push({
      id: "doctor.source-image",
      status: "pass",
      message: `Detected N64 Z64 ROM '${base}' (${sizeMb} MB, big-endian 80 37 12 40). Compatible with static-recomp (N64Recomp) or embedded-emulator.`,
    });
    return { checks, forceConditional: false };
  }
  if (ascii.startsWith("XEX2")) {
    checks.push({
      id: "doctor.source-image",
      status: "pass",
      message: `Detected Xbox 360 XEX2 executable '${base}' (${sizeMb} MB). Compatible with XenonRecomp static-recomp.`,
    });
    return { checks, forceConditional: true };
  }
  if (st.size > 0x8006 && readBytesAt(imagePath, 0x8001, 5).toString("ascii") === "CD001") {
    // Scan first 512 KB for PSP_GAME / PARAM.SFO / EBOOT.BIN / SYSTEM.CNF markers
    const probe = readBytesAt(imagePath, 0x8000, Math.min(512 * 1024, st.size - 0x8000)).toString("latin1");
    const isPsp = probe.includes("PSP_GAME") || probe.includes("UMD_DATA.BIN");
    const isPs2 = probe.includes("SYSTEM.CNF") && !isPsp;
    const platform = isPsp ? "PSP UMD ISO9660" : isPs2 ? "PS2/PS1 ISO9660" : "ISO9660 disc image";
    checks.push({
      id: "doctor.source-image",
      status: "pass",
      message: `Detected ${platform} '${base}' (${sizeMb} MB, CD001 at 0x8001).`,
    });
    if (isPsp) {
      checks.push({
        id: "doctor.psp-eboot-encryption",
        status: "warn",
        message: "PSP retail EBOOT.BIN is typically encrypted (~PSP); verify decryption workflow (e.g. pspdecrypt) and static-recomp/PPSSPP parity plan.",
      });
    }
    return { checks, forceConditional: isPsp };
  }

  checks.push({
    id: "doctor.source-image",
    status: "warn",
    message: `Single-file source '${base}' (${sizeMb} MB) has unrecognized magic header — inspect manually before choosing porting path.`,
  });
  return { checks, forceConditional: true };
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
 * Deterministic source-root scanner for `portify doctor --source <game-dir-or-image>`.
 */
function scanSourceGameDir(sourcePath) {
  if (!fs.existsSync(sourcePath)) {
    return {
      checks: [{ id: "doctor.source-scan", status: "fail", message: `Source path not found: ${sourcePath}` }],
      forceConditional: false,
    };
  }
  const st = fs.statSync(sourcePath);
  if (st.isFile()) {
    return probeConsoleImage(sourcePath);
  }

  const checks = [];
  const files = walkFiles(sourcePath, 6, 0, [], new Set([".git", "node_modules"]));
  const rels = files.map((f) => path.relative(sourcePath, f).replace(/\\/g, "/"));
  const lowerRels = rels.map((r) => r.toLowerCase());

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

  // Deep Unity Binary Probe
  if (isUnity) {
    const metaIdx = lowerRels.findIndex(
      (r) => r.endsWith("/globalgamemanagers") || r === "globalgamemanagers" || r.endsWith("/maindata") || r === "maindata"
    );
    if (metaIdx !== -1) {
      const head = readHeadBytes(files[metaIdx], 4096).toString("latin1");
      const vm = head.match(/\b(\d+\.\d+\.\d+[abfp]\d+)\b/);
      if (vm) {
        const verStr = vm[1];
        const tup = parseUnityVerTuple(verStr);
        checks.push({ id: "doctor.unity-version", status: "pass", message: `Detected Unity version ${verStr} from ${rels[metaIdx]}` });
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
        message: "PC-only Unity shaders detected (d3d9/d3d11/DXBC, 0 GLES subprograms). Evaluate Unity Shader Fallback & Runtime Remapping in references/asset-shader-pipeline.md.",
      });
    } else if (sawGlesShader) {
      checks.push({ id: "doctor.unity-shaders", status: "pass", message: "Detected mobile GLES/GLES3/Vulkan shader SubPrograms in Unity assets." });
    }

    const ogvCount = lowerRels.filter((r) => r.endsWith(".ogv")).length;
    if (ogvCount > 0) {
      checks.push({
        id: "doctor.unity-movietexture-ogv",
        status: "warn",
        message: `Detected ${ogvCount} .ogv MovieTexture video(s) — Unity Android does not support desktop MovieTexture; convert to H.264 .mp4.`,
      });
    }
    let unityRawCount = 0;
    for (let i = 0; i < files.length; i++) {
      if (/\.(unity3d|assetbundle|bundle)$/i.test(lowerRels[i])) {
        if (readHeadBytes(files[i], 16).toString("ascii").startsWith("UnityRaw")) unityRawCount++;
      }
    }
    if (unityRawCount > 0) {
      checks.push({
        id: "doctor.unity-raw-bundles",
        status: "warn",
        message: `Detected ${unityRawCount} UnityRaw AssetBundle(s) — verify compression/memory budget on Android.`,
      });
    }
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
      message: `Detected ${encryptedMv} encrypted RPG Maker MV assets (.rpgmvp/.rpgmvo).`,
    });
  }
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

  return { checks, forceConditional: checks.some((c) => c.status === "warn") };
}

function cmdInit(args) {
  const dir = path.resolve(args.dir || "./ports/new-port");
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
      process.exit(2);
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
      message: `android:largeHeap=\"true\" detected in ${largeHeapHits.join(", ")} (masks leaks and causes GC spikes)`,
      repair_hint: "Remove android:largeHeap=\"true\" from AndroidManifest.xml and enforce fixed native/GPU memory budgets.",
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

  // Match known Failure Patterns from patterns/failure-patterns.json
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

  const required = ["schema.port-plan", "schema.port-profile", "doctor.vfs-case-collisions"];
  const result = feasibility === "infeasible" ? "FAILED" : overall(required, checks);
  const { outPath, receipt } = writeReceipt(projectDir, "gate-doctor.json", {
    command: "doctor",
    lane: "static",
    timestamp: new Date().toISOString(),
    feasibility,
    result,
    passed: result === "PASSED",
    required_checks: required,
    matched_patterns: matchedPatterns.map((p) => ({ id: p.id, title: p.title, symptom: p.symptom, fix_guidance: p.fix_guidance })),
    checks,
    artifacts: [],
  });

  printSummary("doctor", receipt, outPath);
  process.exitCode = exitCodeForResult(result);
}

function cmdValidate(args) {
  const projectDir = path.resolve(args.project || ".");
  const { checks } = validateContracts(projectDir);
  const required = ["schema.port-plan", "schema.port-profile"];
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

/**
 * Inspect Android 11+ `dumpsys activity exit-info <pkg>` output.
 * Matches Android numeric reason codes:
 *   3 = REASON_LOW_MEMORY
 *   4 = REASON_CRASH (Java)
 *   5 = REASON_CRASH_NATIVE (Native)
 *   6 = REASON_ANR
 * as well as text labels (APP CRASH, CRASH, CRASH_NATIVE, ANR, LOW_MEMORY).
 * When sinceMs > 0, ignores historical exit records whose timestamp is older than sinceMs.
 */
export function inspectExitInfo(exitOut, sinceMs = 0) {
  const text = String(exitOut || "");
  if (!text.trim()) return [];
  // Split into individual exit records if multiple exist
  const records = text.split(/(?=ApplicationExitInfo|timestamp=)/i).filter((r) => r.trim().length > 0);
  const hits = [];

  for (const rec of records) {
    // Parse optional timestamp for launch-time filtering
    if (sinceMs > 0) {
      const tsNum = rec.match(/timestamp=(\d{10,13})\b/i);
      const tsIso = rec.match(/timestamp=(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?)/i);
      let tsMs = null;
      if (tsNum) {
        const raw = Number(tsNum[1]);
        tsMs = tsNum[1].length <= 10 ? raw * 1000 : raw;
      } else if (tsIso) {
        const parsed = Date.parse(tsIso[1].replace(" ", "T"));
        if (!Number.isNaN(parsed)) tsMs = parsed;
      }
      if (tsMs !== null && tsMs < sinceMs) continue;
    }

    const m = rec.match(/reason=(?:(3|4|5|6)\b(?:\s*\([^)]*\))?|(CRASH_NATIVE|CRASH|ANR|LOW_MEMORY|APP\s+CRASH(?:\([^)]*\))?))/i);
    if (m) {
      hits.push(m[0].trim());
    }
  }
  return hits;
}

function inspectCrashBuffer(crashLog, pkg) {
  const lines = crashLog.split(/\r?\n/);
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/FATAL EXCEPTION/i.test(l)) {
      const windowText = lines.slice(i, Math.min(lines.length, i + 6)).join(" ");
      if (!pkg || windowText.includes(pkg)) {
        hits.push(windowText.slice(0, 160));
      }
    } else if (/(SIGSEGV|SIGABRT|SIGBUS|SIGILL|JNI DETECTED ERROR|Fatal signal)/i.test(l)) {
      const windowText = lines.slice(Math.max(0, i - 2), Math.min(lines.length, i + 5)).join(" ");
      if (!pkg || windowText.includes(pkg)) {
        hits.push(l.slice(0, 160));
      }
    }
  }
  return hits;
}

function cmdVerify(args) {
  const projectDir = path.resolve(args.project || ".");
  const lane = args.lane || "headless";
  if (!VALID_LANES.includes(lane)) {
    console.error(`Unknown verification lane '${lane}'. Valid lanes: ${VALID_LANES.join(", ")}`);
    process.exit(2);
  }

  const { checks, plan } = validateContracts(projectDir);
  const required = ["schema.port-plan", "schema.port-profile"];
  const apkPath = args.apk ? path.resolve(args.apk) : null;
  const apkSha = apkPath && fs.existsSync(apkPath) ? sha256File(apkPath) : null;
  let deviceSerial = null;

  if (lane === "headless") {
    const isAndroidTarget = plan && (plan.target_platform === "android-arm64" || plan.target_platform === "android-armv7-legacy");
    const isLegacy32 = plan && plan.target_platform === "android-armv7-legacy";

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

    // 2. Strict clean-shell commercial asset check (ONLY ignores .git! Unlimited depth; fails if dir missing)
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
      }

      if (apkPath && fs.existsSync(apkPath)) {
        required.push("verify.clean-shell-apk-entries");
        try {
          const entries = listZipEntries(apkPath);
          const badApk = entries.filter((e) => COMMERCIAL_ASSET_REGEX.test(e.name)).map((e) => e.name);
          checks.push({
            id: "verify.clean-shell-apk-entries",
            status: badApk.length ? "fail" : "pass",
            message: badApk.length
              ? `Commercial game files found inside decoupled-shell APK: ${badApk.slice(0, 8).join(", ")}`
              : `Inspected ${entries.length} APK ZIP entries — zero commercial game archives leaked`,
          });
        } catch (err) {
          checks.push({ id: "verify.clean-shell-apk-entries", status: "fail", message: `Could not inspect APK ZIP entries: ${err.message}` });
        }
      }
    }

    // 3. 16 KB .so alignment check (required when --so-dir or --apk is provided on arm64)
    let soFiles = [];
    let tempSoDir = null;
    if (args["so-dir"]) {
      soFiles = walkFiles(path.resolve(args["so-dir"]), 3, 0, [], CLEAN_SHELL_IGNORED_DIRS).filter((f) => f.endsWith(".so"));
    } else if (apkPath && fs.existsSync(apkPath)) {
      try {
        tempSoDir = fs.mkdtempSync(path.join(os.tmpdir(), "portify-so-"));
        soFiles = extractZipEntries(apkPath, (e) => /^lib\/arm64-v8a\/.+\.so$/i.test(e.name), tempSoDir);
      } catch (err) {
        checks.push({ id: "verify.16kb-elf", status: "fail", message: `Failed to auto-extract .so from APK: ${err.message}` });
      }
    }

    if (args["so-dir"] || apkPath) {
      if (!isLegacy32) required.push("verify.16kb-elf");
      const objdumpBin = resolveTool("llvm-objdump");
      if (soFiles.length === 0) {
        checks.push({
          id: "verify.16kb-elf",
          status: isLegacy32 ? "skip" : "warn",
          message: apkPath
            ? `No lib/arm64-v8a/*.so found inside ${path.basename(apkPath)} (pure Dalvik/DEX APK or missing arm64 native libs)`
            : `No .so files found in ${args["so-dir"]}`,
        });
      } else if (!objdumpBin) {
        checks.push({
          id: "verify.16kb-elf",
          status: "skip",
          message: `Found ${soFiles.length} .so lib(s)${tempSoDir ? " (auto-extracted from APK)" : ""}, but llvm-objdump not found in PATH or Android NDK`,
        });
      } else {
        const bad = [];
        for (const so of soFiles) {
          try {
            const out = execFileSync(objdumpBin, ["-p", so], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: EXEC_MAX_BUFFER }).toString();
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
    } else {
      checks.push({ id: "verify.16kb-elf", status: "skip", message: "Pass --so-dir <dir> or --apk <file.apk> to run llvm-objdump 16 KB LOAD alignment check" });
    }
    if (tempSoDir) fs.rmSync(tempSoDir, { recursive: true, force: true });

    // 4. zipalign -P 16 & aapt2 binary branding check (required when --apk is provided)
    if (apkPath) {
      if (!isLegacy32) required.push("verify.16kb-apk");
      const zipalignBin = resolveTool("zipalign");
      if (!zipalignBin) {
        checks.push({ id: "verify.16kb-apk", status: "skip", message: "zipalign not found in PATH or Android SDK build-tools" });
      } else {
        try {
          execFileSync(zipalignBin, ["-v", "-c", "-P", "16", "4", apkPath], { stdio: "pipe", maxBuffer: EXEC_MAX_BUFFER });
          checks.push({ id: "verify.16kb-apk", status: "pass", message: `zipalign -P 16 verified for ${path.basename(apkPath)} (${zipalignBin})` });
        } catch {
          checks.push({ id: "verify.16kb-apk", status: isLegacy32 ? "warn" : "fail", message: `zipalign -P 16 failed for ${path.basename(apkPath)}` });
        }
      }

      const aapt2Bin = resolveTool("aapt2");
      if (!aapt2Bin) {
        checks.push({ id: "verify.apk-binary-branding", status: "skip", message: "aapt2 not found in PATH or Android SDK build-tools" });
      } else {
        required.push("verify.apk-binary-branding");
        try {
          const badging = execFileSync(aapt2Bin, ["dump", "badging", apkPath], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: EXEC_MAX_BUFFER }).toString();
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
          checks.push({ id: "verify.apk-binary-branding", status: "fail", message: `aapt2 dump badging failed: ${err.message}` });
        }
      }
    } else {
      checks.push({ id: "verify.16kb-apk", status: "skip", message: "Pass --apk <file.apk> to verify zipalign -P 16 & aapt2 branding" });
    }
  } else if (lane === "adb") {
    required.push("verify.adb-device", "verify.adb-package", "verify.adb-alive", "verify.adb-crash-buffer", "verify.adb-exit-info");
    const adbBin = resolveTool("adb");
    if (!adbBin) {
      checks.push({ id: "verify.adb-device", status: "fail", message: "adb not found in PATH or Android SDK platform-tools" });
    } else {
      try {
        const devSel = selectAdbSerial(adbBin, args.serial);
        if (!devSel.ok) {
          checks.push({ id: "verify.adb-device", status: "fail", message: devSel.error });
        } else {
          deviceSerial = devSel.serial;
          const pageSize = execFileSync(adbBin, ["-s", deviceSerial, "shell", "getconf", "PAGE_SIZE"], { maxBuffer: EXEC_MAX_BUFFER }).toString().trim();
          const note = devSel.note ? ` (${devSel.note})` : "";
          checks.push({
            id: "verify.adb-device",
            status: "pass",
            message: `Connected device ${deviceSerial}, PAGE_SIZE=${pageSize}${note}`,
          });

          const pkg = args.package || plan?.packaging?.package_name;
          if (!pkg) {
            checks.push({ id: "verify.adb-package", status: "fail", message: "Missing --package <pkg> and packaging.package_name in port-plan.json" });
          } else {
            const pmOut = execFileSync(adbBin, ["-s", deviceSerial, "shell", "pm", "path", pkg], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: EXEC_MAX_BUFFER })
              .toString()
              .trim();
            if (!pmOut.includes("package:")) {
              checks.push({ id: "verify.adb-package", status: "fail", message: `Package '${pkg}' is not installed on ${deviceSerial}` });
            } else {
              checks.push({ id: "verify.adb-package", status: "pass", message: `Package '${pkg}' installed (${pmOut.split(/\r?\n/)[0]})` });

              // Deterministic crash check sequence: logcat -c -> force-stop -> launch -> wait -> pidof -> crash buffer -> exit-info
              const waitSec = args.wait !== undefined ? Number(args.wait) : 3;
              let launchTimestampMs = 0;
              try { execFileSync(adbBin, ["-s", deviceSerial, "logcat", "-c"], { stdio: "ignore" }); } catch {}
              if (args.launch) {
                // Capture device epoch (fallback to host epoch) minus 2s skew buffer for exit-info filtering
                try {
                  const devSec = Number(execFileSync(adbBin, ["-s", deviceSerial, "shell", "date", "+%s"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim());
                  launchTimestampMs = Number.isFinite(devSec) && devSec > 1e9 ? devSec * 1000 - 2000 : Date.now() - 2000;
                } catch {
                  launchTimestampMs = Date.now() - 2000;
                }
                try { execFileSync(adbBin, ["-s", deviceSerial, "shell", "am", "force-stop", pkg], { stdio: "ignore" }); } catch {}
                try {
                  execFileSync(adbBin, ["-s", deviceSerial, "shell", "monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1"], { stdio: "ignore" });
                  checks.push({ id: "verify.adb-launch", status: "pass", message: `Force-stopped and launched '${pkg}'` });
                } catch (e) {
                  checks.push({ id: "verify.adb-launch", status: "fail", message: `Launch command failed for '${pkg}': ${e.message}` });
                }
                sleepMs(Math.max(0, waitSec) * 1000);
              }

              // Check process alive via pidof
              try {
                const pidOut = execFileSync(adbBin, ["-s", deviceSerial, "shell", "pidof", pkg], { stdio: ["ignore", "pipe", "ignore"], maxBuffer: EXEC_MAX_BUFFER })
                  .toString()
                  .trim();
                if (!pidOut) {
                  checks.push({ id: "verify.adb-alive", status: "fail", message: `Process '${pkg}' is NOT running (pidof returned empty)` });
                } else {
                  checks.push({ id: "verify.adb-alive", status: "pass", message: `Process '${pkg}' alive (PID=${pidOut})` });
                }
              } catch {
                checks.push({ id: "verify.adb-alive", status: "fail", message: `Process '${pkg}' is NOT running (pidof failed)` });
              }

              // Multi-line crash buffer inspection (fixes Java FATAL EXCEPTION + Process:<pkg> on separate lines)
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

              // Android 11+ exit-info inspection (matches numeric codes 3/4/5/6 + named reasons, filtered by launch time)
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

              // Memory snapshot
              try {
                const memOut = execFileSync(adbBin, ["-s", deviceSerial, "shell", "dumpsys", "meminfo", pkg], {
                  stdio: ["ignore", "pipe", "ignore"],
                  maxBuffer: EXEC_MAX_BUFFER,
                }).toString();
                const pssM = memOut.match(/TOTAL\s+PSS:\s*(\d+)/i) || memOut.match(/TOTAL\s+(\d+)/);
                checks.push({
                  id: "verify.adb-meminfo",
                  status: "pass",
                  message: pssM ? `dumpsys meminfo '${pkg}': TOTAL PSS = ${pssM[1]} KB` : `dumpsys meminfo '${pkg}': process not currently resident`,
                });
              } catch {
                checks.push({ id: "verify.adb-meminfo", status: "skip", message: "Could not query dumpsys meminfo" });
              }

              // PortifyHealth heartbeat & Stub Debt Ledger (either from --health-log or adb logcat)
              let healthRaw = "";
              if (args["health-log"]) {
                const hlPath = path.resolve(args["health-log"]);
                if (fs.existsSync(hlPath)) healthRaw = fs.readFileSync(hlPath, "utf8");
              } else {
                try {
                  healthRaw = execFileSync(
                    adbBin,
                    ["-s", deviceSerial, "logcat", "-d", "-s", "PortifyHealth", "PortifyStub", "PortifyFallback"],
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
                receipt: "gate-verify-adb.json",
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

              // Optional visual sanity check on --shot or --capture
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
                  const cls = classifyFrame(stats, { id: args.checkpoint || "adb-capture", expects_motion: Boolean(args["expects-motion"]) });
                  const vStatus = cls.outcome === "pass" ? "pass" : cls.outcome === "review" ? "warn" : "fail";
                  checks.push({ id: "verify.visual-sanity", status: vStatus, message: cls.reason });
                  matrixUpdates.VISUAL = {
                    status: cls.outcome === "pass" ? "pass" : cls.outcome === "fail" ? "fail" : "not_run",
                    reason: cls.reason,
                    receipt: "gate-verify-adb.json",
                  };
                } catch (e) {
                  checks.push({ id: "verify.visual-sanity", status: "fail", message: `Visual sanity check failed: ${e.message}` });
                  matrixUpdates.VISUAL = { status: "fail", reason: e.message, receipt: "gate-verify-adb.json" };
                }
              }

              updateMatrix(projectDir, plan?.game_id || "unknown", matrixUpdates);
            }
          }
        }
      } catch (err) {
        checks.push({ id: "verify.adb-device", status: "fail", message: err.message });
      }
    }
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
          message: `Block-grid (${pRes.grid}) SSIM: mean=${pRes.mean_ssim}, worst_block=(${pRes.worst_block.row},${pRes.worst_block.col})=${pRes.worst_block.ssim}, failed_blocks=${pRes.failed_blocks_count}`,
        });
        updateMatrix(projectDir, plan?.game_id || "unknown", {
          PARITY: {
            status: pRes.passed ? "pass" : "fail",
            reason: `mean_ssim=${pRes.mean_ssim}, worst_block=${pRes.worst_block.ssim}`,
            receipt: "gate-verify-parity.json",
          },
        });
      } catch (err) {
        checks.push({ id: "verify.parity-block-ssim", status: "fail", message: `Parity comparison failed: ${err.message}` });
      }
    }
  } else {
    // avd, pc: explicitly require their runner check so they NEVER return false PASSED
    const laneReq = `verify.${lane}-runner`;
    required.push(laneReq);
    checks.push({
      id: laneReq,
      status: "skip",
      message: `Lane '${lane}' automated verifier is not yet implemented (returns INCOMPLETE, never PASSED)`,
    });
  }

  const result = overall(required, checks);
  const { outPath, receipt } = writeReceipt(projectDir, `gate-verify-${lane}.json`, {
    command: "verify",
    lane,
    timestamp: new Date().toISOString(),
    apk_sha256: apkSha,
    device_serial: deviceSerial,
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
 * - Exact matching only (`observed === stateName || observed === hook_symbol`), zero `includes()`.
 * - Ignores `TBD*` hook symbols.
 * - Requires structured `src=game` (rejects `src=shell` or untagged Activity logs for approval).
 * - Uses 32 MB maxBuffer to prevent ENOBUFS on large logcat dumps.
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
    let pidArgs = [];
    if (pkg) {
      try {
        const pid = execFileSync(adbBin, ["-s", deviceSerial, "shell", "pidof", pkg], { stdio: ["ignore", "pipe", "ignore"] })
          .toString()
          .trim()
          .split(/\s+/)[0];
        if (pid) pidArgs = [`--pid=${pid}`];
      } catch {}
    }
    rawLog = execFileSync(adbBin, ["-s", deviceSerial, "logcat", "-d", ...pidArgs, "-s", "PortifyTrace"], {
      maxBuffer: EXEC_MAX_BUFFER,
    }).toString();
    sourceLabel = `adb:${deviceSerial}`;
  }

  const gameStates = new Set();
  const shellStates = new Set();
  const observedRuns = new Set();
  const transitions = [];
  const seenTrans = new Set();

  for (const line of rawLog.split(/\r?\n/)) {
    if (!/PortifyTrace/i.test(line)) continue;
    const m = line.match(/PortifyTrace[^:]*:\s*(.+)$/i);
    if (!m) continue;
    const body = m[1].trim();
    if (!body) continue;

    // Structured format: v=1 src=game run=<nonce> seq=12 op=push state=battle
    const kv = {};
    for (const part of body.split(/\s+/)) {
      const eq = part.indexOf("=");
      if (eq > 0) kv[part.slice(0, eq).toLowerCase()] = part.slice(eq + 1);
    }
    if (kv.run) observedRuns.add(kv.run);

    const src = (kv.src || "").toLowerCase();
    const stateVal = kv.state || kv.state_push || kv.state_pop;
    if (stateVal) {
      if (src === "game") {
        gameStates.add(stateVal);
      } else {
        shellStates.add(stateVal);
      }
      if (!seenTrans.has(body)) {
        seenTrans.add(body);
        transitions.push(body);
      }
    }
  }

  const controlsPath = path.join(projectDir, "controls.json");
  const controlsRes = readJsonSafe(controlsPath);
  const approved = [];
  const checks = [
    {
      id: "trace.capture",
      status: gameStates.size > 0 ? "pass" : "warn",
      message:
        gameStates.size > 0
          ? `Captured ${gameStates.size} verified src=game state(s) from ${sourceLabel}: ${[...gameStates].join(", ")}`
          : shellStates.size > 0
          ? `Only non-game/shell states observed (${[...shellStates].join(", ")}); src=game structured trace required for hook approval`
          : `No structured PortifyTrace (src=game state=<name>) entries found in ${sourceLabel}`,
    },
  ];

  const required = ["trace.capture"];
  if (args.approve) {
    required.push("trace.approve-controls");
    if (controlsRes.ok && gameStates.size > 0) {
      const c = controlsRes.data;
      for (const [stateName, stateDef] of Object.entries(c.states || {})) {
        const hookSym = (stateDef.hook_symbol || "").trim();
        const validHookSym = hookSym && !hookSym.startsWith("TBD") ? hookSym : null;
        // Exact match ONLY — zero includes()!
        const matched = gameStates.has(stateName) || (validHookSym && gameStates.has(validHookSym));
        if (matched) {
          stateDef.hook_verified = true;
          if (!validHookSym) stateDef.hook_symbol = stateName;
          approved.push(stateName);
        }
      }
      fs.writeFileSync(controlsPath, JSON.stringify(c, null, 2) + "\n", "utf8");
      checks.push({
        id: "trace.approve-controls",
        status: approved.length > 0 ? "pass" : "fail",
        message:
          approved.length > 0
            ? `Approved hook_verified=true (exact src=game match) for: ${approved.join(", ")}`
            : `No controls.json state matched observed src=game tokens (${[...gameStates].join(", ")}) via exact match`,
      });
    } else {
      checks.push({
        id: "trace.approve-controls",
        status: "fail",
        message: "Cannot approve controls: zero src=game trace states observed",
      });
    }
  } else if (gameStates.size > 0) {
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
  const stale = pr.baseline.repo_commit !== "untracked" && git.commit !== "untracked" && pr.baseline.repo_commit !== git.commit;

  const counts = { agnostic: 0, adapt: 0, platform_specific: 0, unknown: 0 };
  for (const l of pr.layers || []) counts[l.portability] = (counts[l.portability] || 0) + 1;
  const total = (pr.layers || []).length || 1;
  const auditedReusePct = counts.unknown > 0 ? null : Math.round((counts.agnostic / total) * 100);

  const checks = [
    {
      id: "pivot.baseline-commit",
      status: stale ? "warn" : "pass",
      message: stale
        ? `Evidence stale: profile commit (${pr.baseline.repo_commit}) != HEAD (${git.commit})`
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

  const required = ["pivot.baseline-commit", "pivot.layer-audit"];
  const result = overall(required, checks);
  const { outPath, receipt } = writeReceipt(projectDir, "gate-pivot.json", {
    command: "pivot",
    lane: "static",
    timestamp: new Date().toISOString(),
    result,
    passed: result === "PASSED",
    required_checks: required,
    checks,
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
        validDigest &&
        r.data.repo_commit &&
        r.data.repo_commit !== "untracked" &&
        currentGit.commit !== "untracked" &&
        r.data.repo_commit !== currentGit.commit;
      const integrity = !validDigest ? "INVALID" : isStale ? "STALE" : "VALID";
      if (!validDigest) invalidCount++;
      receipts.push({ file: f, integrity, ...r.data });
    }
  }

  const matrixRes = readJsonSafe(path.join(projectDir, "verification-matrix.json"));
  const matrix = matrixRes.ok ? matrixRes.data : createDefaultMatrix(plan?.game_id || "unknown");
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
    console.error("Usage: portify visual --project <dir> --shot <screenshot.png> [--prev-shot <prev.png>] [--checkpoint <id>] [--expects-motion]");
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

  updateMatrix(projectDir, plan?.game_id || "unknown", {
    VISUAL: {
      status: cls.outcome === "pass" ? "pass" : cls.outcome === "fail" ? "fail" : "not_run",
      reason: cls.reason,
      receipt: "gate-visual.json",
    },
  });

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
    console.error("Usage: portify diverge --project <dir> --ref-dir <ref_frames/> --port-dir <port_frames/>");
    process.exit(2);
  }
  const div = findFirstDivergence(refDir, portDir, {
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

      const diskPatches = fs.existsSync(pDir)
        ? fs.readdirSync(pDir).filter((f) => /\.patch$/i.test(f))
        : [];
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
        ...(problems.length ? { repair_hint: "Ensure every .patch file in patches/ is listed in port-plan.json -> patches.order[] and formatted as a unified diff." } : {}),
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
            ? `All ${v.total_entries} entry/entries passed 8 deterministic checks (tokens, tags, glyphs, pixel-width, max_bytes, glossary, source/target hashes)`
            : `${v.errors.length} deterministic violation(s) across ${v.total_entries} entry/entries: ${v.errors.slice(0, 5).map((e) => e.message).join(" | ")}`,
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
  const updates = {};
  if (args.set) {
    const [g, st] = String(args.set).split("=");
    if (!MATRIX_GATES.includes(g) || !VALID_GATE_STATUSES.includes(st)) {
      console.error(`Invalid --set '${args.set}'. Valid gates: ${MATRIX_GATES.join(", ")}. Valid statuses: ${VALID_GATE_STATUSES.join(", ")}.`);
      process.exit(2);
    }
    if (st === "not_applicable" && !args.reason) {
      console.error("Setting a gate to 'not_applicable' requires --reason \"...\"");
      process.exit(2);
    }
    updates[g] = { status: st, reason: args.reason || "Updated via portify matrix" };
  }
  const { matrixPath, matrix } = updateMatrix(projectDir, plan?.game_id || "unknown", updates);
  if (args.signoff) {
    if (!args.reviewer) {
      console.error("--signoff requires --reviewer \"Your Name\"");
      process.exit(2);
    }
    matrix.human_signoff = {
      approved: true,
      reviewer: String(args.reviewer),
      date: new Date().toISOString(),
      notes: String(args.notes || "Human playtest verified"),
    };
    matrix.playable_ok = recomputePlayableOk(matrix);
    fs.writeFileSync(matrixPath, JSON.stringify(matrix, null, 2) + "\n", "utf8");
  }
  console.log(`\n=== portify matrix (${matrix.game_id}) ===`);
  for (const g of MATRIX_GATES) {
    const e = matrix.gates[g];
    console.log(`  ${g.padEnd(10)} : ${e.status.toUpperCase().padEnd(14)} ${e.reason ? `- ${e.reason}` : ""}`);
  }
  console.log(`  SIGNOFF    : ${matrix.human_signoff.approved ? `APPROVED by ${matrix.human_signoff.reviewer}` : "PENDING (required for PLAYABLE_OK)"}`);
  console.log(`  PLAYABLE   : ${matrix.playable_ok ? "PLAYABLE_OK" : "NOT PLAYABLE YET"}`);
  console.log(`  File       : ${matrixPath}\n`);
}

/**
 * Sabotage Selftest Suite (`portify selftest`):
 * Deliberately constructs broken builds/frames/logs and proves every gate catches them.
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
        buf[i] = ((x * 5 + shift) & 255);
        buf[i + 1] = ((y * 7 + shift) & 255);
        buf[i + 2] = (((x ^ y) * 3) & 255);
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

  // 6. Sabotage: skipped video (video_frames=0 when expectsVideo=true) -> MUST FAIL VIDEO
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

  // 7. Sabotage: single white corrupted block in 16x9 parity -> MUST FAIL PARITY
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

  // 8. Sabotage: Stub Debt Ledger captures silent HLE stubs
  const debt = parseStubDebt("PortifyStub: fn=__sceSasConcatenateATRAC3 count=14\nPortifyFallback: addr=0x08F30010 count=420\n");
  results.push({
    id: "sabotage.stub-debt-captured",
    pass: debt.total_stub_calls === 14 && debt.total_fallback_calls === 420,
    detail: `stubs=${debt.total_stub_calls}, fallbacks=${debt.total_fallback_calls}`,
  });

  // 9. Sabotage: CLI cannot grant PLAYABLE_OK without human_signoff
  const m = createDefaultMatrix("sabotage-game");
  for (const g of MATRIX_GATES) m.gates[g] = { status: "pass", reason: "ok" };
  results.push({
    id: "sabotage.no-auto-playable-ok",
    pass: recomputePlayableOk(m) === false,
    detail: "PLAYABLE_OK remains false without human_signoff.approved=true",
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
  portify init     --dir <ports/game-id> --id <game-id> [--from windows-x64] [--to android-arm64|android-armv7-legacy] [--path engine-runtime-swap] [--mode decoupled-shell] [--template rpgmv|godot4|mkxpz]
  portify doctor   --project <dir> [--source <game-dir-or-image>]
  portify validate --project <dir>
  portify verify   --project <dir> [--lane headless|adb|avd|pc|parity] [--shell-dir <dir>] [--so-dir <dir>] [--apk <file.apk>] [--package <pkg>] [--serial <id>] [--launch] [--wait <sec>] [--health-log <file>] [--shot <img.png>] [--ref-shot <ref.png>] [--port-shot <port.png>] [--out-diff <diff.png>]
  portify visual   --project <dir> --shot <img.png> [--prev-shot <img.png>] [--checkpoint <id>] [--expects-motion]
  portify diverge  --project <dir> --ref-dir <ref_frames/> --port-dir <port_frames/>
  portify matrix      --project <dir> [--set <GATE=pass|fail|not_run|not_applicable>] [--reason "..."] [--signoff --reviewer "Name"]
  portify loc         <init|verify> --project <dir> [--from ja] [--to en|id]
  portify patch-check --project <dir> [--patches-dir patches]
  portify selftest
  portify trace    --project <dir> [--serial <device-id> | --log <trace.log>] [--apk <file.apk>] [--approve]
  portify pivot    --project <dir> --to <android-arm64|windows-x64|linux-x64>
  portify report   --project <dir> [--out <dashboard.html>]
`);
}

// Run CLI only when invoked directly (not when imported by unit tests)
const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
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
      break;
  }
}
