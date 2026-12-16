#!/usr/bin/env node
/**
 * portify Companion Asset Cooker Template (v2.2.0)
 *
 * Implements the SPEC.md §2 Cooker Integrity Contract:
 *   - Content-addressed incremental manifest (`{ source_hash, cooker_version, target_profile }`)
 *   - Atomic `.tmp -> rename` writes (interrupted runs never leave corrupt caches)
 *   - CRLF -> LF normalization for Windows-authored `.tsv`/`.csv`/`.ini` data tables
 *   - Zip-slip & backslash path hygiene validation
 *
 * Usage:
 *   node cook-manifest.mjs --source <game-dir> --out <cooked-dir> [--profile tier-4gb-mid]
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const COOKER_VERSION = "2.2.0";

/**
 * Lossless byte-level CRLF -> LF normalizer: preserves Shift-JIS (CP932), Windows-1252,
 * GBK, UTF-8, and UTF-16LE/BE without ever doing a lossy UTF-8 decode/re-encode round-trip.
 */
export function normalizeCrlfBuffer(raw) {
  if (!raw || raw.length < 2) return { changed: false, buffer: raw };
  // UTF-16LE BOM
  if (raw[0] === 0xff && raw[1] === 0xfe) {
    let count = 0;
    for (let i = 2; i + 3 < raw.length; i += 2) {
      if (raw[i] === 0x0d && raw[i + 1] === 0x00 && raw[i + 2] === 0x0a && raw[i + 3] === 0x00) count++;
    }
    if (count === 0) return { changed: false, buffer: raw };
    const out = Buffer.allocUnsafe(raw.length - count * 2);
    let w = 0;
    out[w++] = raw[0];
    out[w++] = raw[1];
    for (let i = 2; i < raw.length; i += 2) {
      if (i + 3 < raw.length && raw[i] === 0x0d && raw[i + 1] === 0x00 && raw[i + 2] === 0x0a && raw[i + 3] === 0x00) {
        continue;
      }
      out[w++] = raw[i];
      if (i + 1 < raw.length) out[w++] = raw[i + 1];
    }
    return { changed: true, buffer: out };
  }
  // UTF-16BE BOM
  if (raw[0] === 0xfe && raw[1] === 0xff) {
    let count = 0;
    for (let i = 2; i + 3 < raw.length; i += 2) {
      if (raw[i] === 0x00 && raw[i + 1] === 0x0d && raw[i + 2] === 0x00 && raw[i + 3] === 0x0a) count++;
    }
    if (count === 0) return { changed: false, buffer: raw };
    const out = Buffer.allocUnsafe(raw.length - count * 2);
    let w = 0;
    out[w++] = raw[0];
    out[w++] = raw[1];
    for (let i = 2; i < raw.length; i += 2) {
      if (i + 3 < raw.length && raw[i] === 0x00 && raw[i + 1] === 0x0d && raw[i + 2] === 0x00 && raw[i + 3] === 0x0a) {
        continue;
      }
      out[w++] = raw[i];
      if (i + 1 < raw.length) out[w++] = raw[i + 1];
    }
    return { changed: true, buffer: out };
  }
  // Binary NUL guard
  const scanLen = Math.min(raw.length, 4096);
  for (let i = 0; i < scanLen; i++) {
    if (raw[i] === 0x00) return { changed: false, buffer: raw };
  }
  let crlfCount = 0;
  for (let i = 0; i + 1 < raw.length; i++) {
    if (raw[i] === 0x0d && raw[i + 1] === 0x0a) crlfCount++;
  }
  if (crlfCount === 0) return { changed: false, buffer: raw };
  const out = Buffer.allocUnsafe(raw.length - crlfCount);
  let w = 0;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === 0x0d && i + 1 < raw.length && raw[i + 1] === 0x0a) continue;
    out[w++] = raw[i];
  }
  return { changed: true, buffer: out };
}

function sha256File(filePath) {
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

function atomicWriteBuffer(destPath, buffer) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, buffer);
  fs.renameSync(tmpPath, destPath);
}

function atomicCopyFile(srcPath, destPath) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.${process.pid}.tmp`;
  fs.copyFileSync(srcPath, tmpPath);
  fs.renameSync(tmpPath, destPath);
}

export function cookDirectory({ sourceDir, outDir, targetProfile = "tier-4gb-mid", dryRun = false }) {
  const resolvedSrc = path.resolve(sourceDir);
  const resolvedOut = path.resolve(outDir);
  if (!fs.existsSync(resolvedSrc) || !fs.statSync(resolvedSrc).isDirectory()) {
    throw new Error(`Source directory not found: ${resolvedSrc}`);
  }

  const manifestPath = path.join(resolvedOut, "cooked-manifest.json");
  let prevEntries = {};
  if (fs.existsSync(manifestPath)) {
    try {
      const prev = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      if (prev.cooker_version === COOKER_VERSION && prev.target_profile === targetProfile && prev.entries) {
        prevEntries = prev.entries;
      }
    } catch {}
  }

  const nextEntries = {};
  let cookedCount = 0;
  let skippedCount = 0;
  let crlfNormalized = 0;

  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === ".git" || ent.name === "node_modules") continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else {
        const rel = path.relative(resolvedSrc, full).replace(/\\/g, "/");
        if (rel.split("/").some((s) => s === "..")) {
          throw new Error(`Unsafe relative path rejected: ${rel}`);
        }
        const sourceHash = sha256File(full);
        const dest = path.join(resolvedOut, rel);
        const isTextTable = /\.(tsv|csv|ini|cfg)$/i.test(rel);

        if (prevEntries[rel]?.source_hash === sourceHash && fs.existsSync(dest)) {
          nextEntries[rel] = prevEntries[rel];
          skippedCount++;
          continue;
        }

        let action = "copied";
        let outputHash = sourceHash;
        let outputBytes = fs.statSync(full).size;
        if (isTextTable) {
          const raw = fs.readFileSync(full);
          const normRes = normalizeCrlfBuffer(raw);
          if (normRes.changed) {
            if (!dryRun) atomicWriteBuffer(dest, normRes.buffer);
            outputHash = crypto.createHash("sha256").update(normRes.buffer).digest("hex");
            outputBytes = normRes.buffer.length;
            crlfNormalized++;
            action = "normalized_lf";
          } else if (!dryRun) {
            atomicCopyFile(full, dest);
          }
        } else if (!dryRun) {
          atomicCopyFile(full, dest);
        }

        nextEntries[rel] = {
          source_hash: sourceHash,
          output_hash: outputHash,
          cooker_version: COOKER_VERSION,
          target_profile: targetProfile,
          action,
          bytes: outputBytes,
        };
        cookedCount++;
      }
    }
  };

  walk(resolvedSrc);

  const manifest = {
    schema_version: "1.0",
    cooker_version: COOKER_VERSION,
    target_profile: targetProfile,
    generated_at: new Date().toISOString(),
    stats: {
      total_files: Object.keys(nextEntries).length,
      cooked: cookedCount,
      unchanged_skipped: skippedCount,
      crlf_normalized: crlfNormalized,
    },
    entries: nextEntries,
  };

  if (!dryRun) {
    atomicWriteBuffer(manifestPath, Buffer.from(JSON.stringify(manifest, null, 2) + "\n", "utf8"));
  }
  return { manifestPath, manifest };
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const argv = process.argv.slice(2);
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === "--dry-run") {
      opts.dryRun = true;
    } else if (tok === "--help" || tok === "-h") {
      console.log("Usage: node cook-manifest.mjs --source <game-dir> --out <cooked-dir> [--profile tier-4gb-mid] [--dry-run]");
      process.exit(0);
    } else if (tok.startsWith("--")) {
      const k = tok.slice(2);
      opts[k] = argv[i + 1];
      i++;
    }
  }
  if (!opts.source || !opts.out) {
    console.error("Usage: node cook-manifest.mjs --source <game-dir> --out <cooked-dir> [--profile tier-4gb-mid] [--dry-run]");
    process.exit(2);
  }
  const { manifestPath, manifest } = cookDirectory({
    sourceDir: opts.source,
    outDir: opts.out,
    targetProfile: opts.profile || "tier-4gb-mid",
    dryRun: Boolean(opts.dryRun),
  });
  console.log(
    `Cooked ${manifest.stats.total_files} file(s) (cooked=${manifest.stats.cooked}, skipped=${manifest.stats.unchanged_skipped}, crlf_normalized=${manifest.stats.crlf_normalized}) -> ${manifestPath}`
  );
}
