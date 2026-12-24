/** Source probes: engine-archives (split from lib/probes.mjs in v3.11.1 Phase C; behavior unchanged). */
import fs from "node:fs";
import { readBytesAt } from "../archive-elf.mjs";

export function parseUnityVerTuple(verStr) {
  const m = verStr.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [parseInt(m[1], 10), parseInt(m[2], 10), parseInt(m[3], 10)];
}

export function verLt(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i];
  }
  return false;
}

/**
 * Detect ISO9660 Volume Descriptor (`CD001`) across all three optical disc sector geometries:
 *   - 2048-byte Mode 1 ISO (`16 * 2048 + 1 = 0x8001`)
 *   - 2352-byte Raw Mode 1 `.bin` (`16 * 2352 + 16 + 1 = 0x9311`)
 *   - 2352-byte Raw Mode 2 Form 1 `.bin` (`16 * 2352 + 24 + 1 = 0x9319`, standard PS1 / Saturn / PCE-CD)
 */

export function inspectPckHeader(filePath) {
  try {
    const st = fs.statSync(filePath);
    const head = readBytesAt(filePath, 0, 32);
    if (head.length >= 4 && head.toString("ascii", 0, 4) === "AKPK") {
      return { kind: "wwise" };
    }
    let gdpcBuf = null;
    if (head.length >= 20 && head.toString("ascii", 0, 4) === "GDPC") {
      gdpcBuf = head;
    } else if (st.size > 32) {
      // Embedded Godot PCK inside .exe places 'GDPC' at the last 4 bytes of the file
      const tail = readBytesAt(filePath, st.size - 12, 12);
      if (tail.length === 12 && tail.toString("ascii", 8, 12) === "GDPC") {
        const pckSize = Number(tail.readBigUInt64LE(0));
        const pckStart = st.size - 12 - pckSize;
        if (pckStart >= 0 && pckStart + 20 <= st.size) {
          const emb = readBytesAt(filePath, pckStart, 20);
          if (emb.toString("ascii", 0, 4) === "GDPC") gdpcBuf = emb;
        }
      }
    }
    if (gdpcBuf && gdpcBuf.length >= 20) {
      const packFormat = gdpcBuf.readUInt32LE(4);
      const major = gdpcBuf.readUInt32LE(8);
      const minor = gdpcBuf.readUInt32LE(12);
      const patch = gdpcBuf.readUInt32LE(16);
      const packFlags = packFormat >= 2 && gdpcBuf.length >= 24 ? gdpcBuf.readUInt32LE(20) : 0;
      const encrypted = (packFlags & 1) !== 0;
      return {
        kind: "godot",
        packFormat,
        engineVersion: `${major}.${minor}.${patch}`,
        major,
        minor,
        patch,
        encrypted,
      };
    }
  } catch {}
  return { kind: "unknown" };
}

/**
 * Inspect GameMaker FORM IFF archive (`data.win`, `game.unx`, `game.ios`, `game.droid`)
 * to distinguish VM bytecode (`CODE` chunk populated -> portable via gmloader-next / runner)
 * vs YYC native C++ AOT (`CODE` chunk absent/empty -> incompatible with VM runtime swap).
 */
export function inspectGameMakerArchive(filePath) {
  try {
    const fd = fs.openSync(filePath, "r");
    try {
      const st = fs.fstatSync(fd);
      if (st.size < 16) return null;
      const hdr = Buffer.alloc(8);
      fs.readSync(fd, hdr, 0, 8, 0);
      if (hdr.toString("ascii", 0, 4) !== "FORM") return null;

      let pos = 8;
      let bytecodeVersion = null;
      let hasGen8 = false;
      let codeChunkSize = 0;
      let codeEntryCount = 0;
      let texturePages = 0;
      let audioEntries = 0;
      let chunksSeen = 0;

      while (pos + 8 <= st.size && chunksSeen < 64) {
        const ch = Buffer.alloc(8);
        if (fs.readSync(fd, ch, 0, 8, pos) < 8) break;
        const tag = ch.toString("ascii", 0, 4);
        const size = ch.readUInt32LE(4);
        const dataPos = pos + 8;
        chunksSeen++;

        if (tag === "GEN8" && size >= 4 && dataPos + 4 <= st.size) {
          hasGen8 = true;
          const gBuf = Buffer.alloc(4);
          fs.readSync(fd, gBuf, 0, 4, dataPos);
          bytecodeVersion = gBuf[1]; // GEN8 byte[1] = bytecode version (14, 15, 16, 17...)
        } else if (tag === "CODE") {
          codeChunkSize = size;
          if (size >= 4 && dataPos + 4 <= st.size) {
            const cBuf = Buffer.alloc(4);
            fs.readSync(fd, cBuf, 0, 4, dataPos);
            codeEntryCount = cBuf.readUInt32LE(0);
          }
        } else if (tag === "TXTR" && size >= 4 && dataPos + 4 <= st.size) {
          const tBuf = Buffer.alloc(4);
          fs.readSync(fd, tBuf, 0, 4, dataPos);
          texturePages = tBuf.readUInt32LE(0);
        } else if (tag === "AUDO" && size >= 4 && dataPos + 4 <= st.size) {
          const aBuf = Buffer.alloc(4);
          fs.readSync(fd, aBuf, 0, 4, dataPos);
          audioEntries = aBuf.readUInt32LE(0);
        }

        if (size === 0 && pos + 8 >= st.size) break;
        pos = dataPos + size;
      }

      if (!hasGen8) return null;
      const isYyc = codeChunkSize < 4 || codeEntryCount === 0;
      return {
        bytecodeVersion,
        mode: isYyc ? "yyc" : "vm",
        codeChunkSize,
        codeEntryCount,
        texturePages,
        audioEntries,
      };
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

/**
 * FD-windowed source asset memory footprint estimator (zero full-file reads).
 * Measures PNG/DDS dimensions and uncompressed WAV bank sizes for SoC tier budgeting.
 */
export function estimateSourceFootprint(files, lowerRels) {
  let textureCount = 0;
  let oversizedTextures = 0;
  let maxTextureDim = 0;
  let estimatedVramBytes = 0;
  let wavBytes = 0;

  for (let i = 0; i < files.length; i++) {
    const low = lowerRels[i];
    try {
      if (low.endsWith(".png")) {
        const hdr = readBytesAt(files[i], 0, 24);
        if (hdr.length >= 24 && hdr[0] === 0x89 && hdr[1] === 0x50 && hdr[2] === 0x4e && hdr[3] === 0x47) {
          const w = hdr.readUInt32BE(16);
          const h = hdr.readUInt32BE(20);
          if (w > 0 && h > 0 && w <= 32768 && h <= 32768) {
            textureCount++;
            const dim = Math.max(w, h);
            if (dim > maxTextureDim) maxTextureDim = dim;
            if (dim > 2048) oversizedTextures++;
            estimatedVramBytes += w * h * 4;
          }
        }
      } else if (low.endsWith(".dds")) {
        const hdr = readBytesAt(files[i], 0, 20);
        if (hdr.length >= 20 && hdr.toString("ascii", 0, 4) === "DDS ") {
          const h = hdr.readUInt32LE(12);
          const w = hdr.readUInt32LE(16);
          if (w > 0 && h > 0 && w <= 32768 && h <= 32768) {
            textureCount++;
            const dim = Math.max(w, h);
            if (dim > maxTextureDim) maxTextureDim = dim;
            if (dim > 2048) oversizedTextures++;
            estimatedVramBytes += w * h * 4; // Uncompressed RGBA8 worst-case on non-BC mobile GPUs
          }
        }
      } else if (low.endsWith(".wav")) {
        wavBytes += fs.statSync(files[i]).size;
      }
    } catch {}
  }

  return {
    textureCount,
    oversizedTextures,
    maxTextureDim,
    estimatedVramMb: Math.round((estimatedVramBytes / (1024 * 1024)) * 10) / 10,
    uncompressedAudioMb: Math.round((wavBytes / (1024 * 1024)) * 10) / 10,
  };
}
