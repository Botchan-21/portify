/**
 * Asset-risk checklist (v3.10.1 phase 6).
 *
 * Doctor already estimates texture footprint per SoC tier; the field
 * report asked for the risk to reach the VIDEO/PERF gates as a named
 * test checklist instead of a generic CONDITIONAL. This module reads
 * texture dimensions and video container codec markers (headers only)
 * and emits checklist items bound to matrix gates.
 */
import fs from "node:fs";
import path from "node:path";
import { readBytesAt, } from "./archive-elf.mjs";
import { walkFiles } from "./probes.mjs";

export function detectVideoCodec(filePath) {
  try {
    const head = readBytesAt(filePath, 0, 256 * 1024);
    const text = head.toString("latin1");
    if (text.includes("V_VP9") || text.includes("vp09")) return "VP9";
    if (text.includes("V_VP8") || text.includes("vp08")) return "VP8";
    if (/theora/i.test(text)) return "Theora";
    if (text.includes("hvc1") || text.includes("hev1")) return "HEVC";
    if (text.includes("avc1")) return "H.264";
    if (text.includes("av01")) return "AV1";
  } catch {}
  return null;
}

export function analyzeAssetRisk(sourceDir, tier) {
  const maxDim = tier?.max_texture_dim || 2048;
  const files = walkFiles(sourceDir, 6);
  const oversized = [];
  const videos = [];
  for (const file of files) {
    const rel = path.relative(sourceDir, file).replace(/\\/g, "/");
    const low = rel.toLowerCase();
    try {
      if (low.endsWith(".png")) {
        const hdr = readBytesAt(file, 0, 24);
        if (hdr.length >= 24 && hdr[0] === 0x89 && hdr[1] === 0x50) {
          const w = hdr.readUInt32BE(16);
          const h = hdr.readUInt32BE(20);
          if (Math.max(w, h) > maxDim) oversized.push({ path: rel, width: w, height: h });
        }
      } else if (/\.(webm|ogv|mp4|mkv|mov)$/.test(low)) {
        const codec = detectVideoCodec(file);
        if (codec) videos.push({ path: rel, codec });
      }
    } catch {}
  }
  const checklist = [];
  for (const t of oversized.slice(0, 10)) {
    checklist.push({
      gate: "PERF",
      item: `texture ${t.path} is ${t.width}x${t.height}, above ${tier?.id || "target tier"} limit ${maxDim}px: downscale/transcode in cooker and re-measure frame p99 on device`,
    });
  }
  for (const v of videos) {
    const weak = ["VP9", "Theora", "AV1"].includes(v.codec);
    checklist.push({
      gate: "VIDEO",
      item: weak
        ? `video ${v.path} uses ${v.codec}: software decode risk on weak SoC; test VIDEO gate on target device or transcode to H.264`
        : `video ${v.path} uses ${v.codec}: confirm hardware decode on target device for the VIDEO gate`,
    });
  }
  return { oversized, videos, checklist };
}
