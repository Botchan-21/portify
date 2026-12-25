/** Helpers shared by all portify commands. */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { validateReceiptObject } from "../lib/schema.mjs";

export const __filename = fileURLToPath(import.meta.url);
export const __dirname = path.dirname(__filename);
export const PORTIFY_ROOT = path.resolve(__dirname, "..");
export const VERSION = "3.12.1";
export const IS_WIN = process.platform === "win32";
export const EXEC_MAX_BUFFER = 32 * 1024 * 1024;
export const VALID_LANES = ["headless", "adb", "avd", "pc", "parity"];
export const GENERIC_APP_NAMES = new Set([
  "android app",
  "unity player",
  "godot",
  "my application",
  "app",
  "game",
  "port",
  "shell",
]);
export const COMMERCIAL_ASSET_REGEX =
  /\.(iso|cue|pck|rgss3a|rgss2a|rgssad|rpgmvp|rpgmvo|xex|z64|v64|n64|gcm|rvz|wia|cso|chd|pbp|pmf|at3|wad|nsp|xci|3ds|cia|nds|gba|sfc|smc|nes|wbfs|ciso|cpk|usm)$/i;
export const GENERIC_BINARY_EXT_REGEX = /\.(bin|dat|pak|utoc|ucas)$/i;
export const CLEAN_SHELL_IGNORED_DIRS = new Set([".git"]);
export const SHELL_TEMPLATE_MAP = {
  rpgmv: "rpgmv-webview",
  godot4: "godot4-decoupled",
  godot3: "godot3-decoupled",
  mkxpz: "mkxpz-rgss3",
  gamemaker: "gamemaker-runner",
  fna: "fna-monogame-sdl3",
  love2d: "love2d-decoupled",
  renpy: "renpy-decoupled",
  portmaster: "linux-arm64-portmaster",
  "recomp-byor": "android-recomp-byor",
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

export function exitCodeForResult(result) {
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

export function sha256(content) {
  return crypto.createHash("sha256").update(content).digest("hex");
}

export function sha256File(filePath) {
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

export const NON_SOURCE_GIT_EXCLUDES = [
  ":(exclude)receipts",
  ":(exclude)receipts/**",
  ":(exclude)verification-matrix.json",
  ":(exclude)*dashboard*.html",
];

export function getGitInfo(dir) {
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
export function isCommitStaleForProject(projectDir, recordedCommit, currentCommit) {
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

export function compareSemverDesc(a, b) {
  const pa = a.split(/[^0-9]+/).map((n) => parseInt(n, 10) || 0);
  const pb = b.split(/[^0-9]+/).map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    if ((pb[i] || 0) !== (pa[i] || 0)) return (pb[i] || 0) - (pa[i] || 0);
  }
  return b.localeCompare(a);
}

export function getAndroidSdkRoots() {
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

export function resolveTool(toolName) {
  const exe = IS_WIN ? `${toolName}.exe` : toolName;
  try {
    const finder = IS_WIN ? "where" : "which";
    // `where <name>` honors PATHEXT, so .exe/.cmd/.bat shims all resolve.
    const lines = execFileSync(finder, [IS_WIN ? toolName : exe], { stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    // Windows cannot execute an extensionless file even when `where`
    // lists one (e.g. a POSIX mock beside its .cmd shim); prefer a
    // PATHEXT-executable candidate.
    const candidates = IS_WIN
      ? lines.filter((line) => /\.(exe|cmd|bat)$/i.test(line))
      : lines;
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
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

export function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else if (!fs.existsSync(d)) fs.copyFileSync(s, d);
  }
}

export function computeReceiptDigest(receiptObj) {
  const body = { ...receiptObj };
  delete body.digest_sha256;
  delete body.file;
  delete body.integrity;
  return sha256(JSON.stringify(body, null, 2));
}

export function writeReceipt(projectDir, filename, payload) {
  const receiptsDir = path.join(projectDir, "receipts");
  fs.mkdirSync(receiptsDir, { recursive: true });
  // Tool-version drift (v3.10.0): warn when the previous receipt for
  // this gate came from a different Portify version. Warning only;
  // it never fails the gate, but mixed-version evidence is visible.
  try {
    const prevFile = path.join(receiptsDir, filename);
    if (fs.existsSync(prevFile) && Array.isArray(payload.checks)) {
      const prev = JSON.parse(fs.readFileSync(prevFile, "utf8"));
      if (prev.portify_version && prev.portify_version !== VERSION) {
        payload = {
          ...payload,
          checks: [
            ...payload.checks,
            {
              id: "tool.version-drift",
              status: "warn",
              message: `Previous ${filename} was written by portify v${prev.portify_version}; this receipt is v${VERSION}. Re-run earlier gates with one version before trusting the set.`,
            },
          ],
        };
      }
    }
  } catch {}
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

export function tokenizeName(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !["game", "port", "android", "data", "demo", "the"].includes(t));
}

export function printSummary(label, receipt, outPath) {
  console.log(`\n=== portify ${label} (v${receipt.portify_version || VERSION}) ===`);
  if (receipt.feasibility) console.log(`Feasibility : ${receipt.feasibility.toUpperCase()}`);
  const resultLabel = receipt.result_label
    || (receipt.result === "PASSED" && receipt.boot === "untested"
      ? "PASSED (headless; boot untested)"
      : receipt.result || (receipt.passed ? "PASSED" : "FAILED"));
  console.log(`Result      : ${resultLabel}`);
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

/**
 * Print a list of errors and exit 1. Shared by the verbs split out of the
 * old commands/oracle.mjs (v3.11.1 Phase C); the "Oracle error" prefix is
 * historical and preserved so CLI output does not change in a refactor.
 */
export function failWithErrors(errors) {
  console.error(`Oracle error:\n  - ${errors.join("\n  - ")}`);
  process.exit(1);
}
