#!/usr/bin/env node
/**
 * portify Companion Asset Cooker Template (v2.0.0)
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

const COOKER_VERSION = "2.0.0";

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
        if (!dryRun) {
          if (isTextTable) {
            const raw = fs.readFileSync(full);
            if (raw.includes(Buffer.from("\r\n"))) {
              const norm = Buffer.from(raw.toString("utf8").replace(/\r\n/g, "\n"), "utf8");
              atomicWriteBuffer(dest, norm);
              crlfNormalized++;
              action = "normalized_lf";
            } else {
              atomicCopyFile(full, dest);
            }
          } else {
            atomicCopyFile(full, dest);
          }
        }

        nextEntries[rel] = {
          source_hash: sourceHash,
          cooker_version: COOKER_VERSION,
          target_profile: targetProfile,
          action,
          bytes: fs.statSync(full).size,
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
