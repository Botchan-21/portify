/**
 * portify Generational Console-to-Modern Binary, Disc, ROM, Engine & Middleware Probes (v1.0.0)
 *
 * Covers old-school cartridge & raw 2352-byte CD-ROM console eras through modern Unity IL2CPP,
 * Godot 3/4, Unreal IoStore, GameMaker, XNA/FNA, and commercial audio/video middleware.
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { readBytesAt, inspectPeArch, inspectPeDetails, listZipEntries } from "./archive-elf.mjs";

const DEFAULT_IGNORED_DIRS = new Set([".git", "node_modules", "build", "dist", ".gradle"]);

export function walkFiles(dir, maxDepth = 4, depth = 0, out = [], ignoreDirs = DEFAULT_IGNORED_DIRS) {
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

/**
 * Detect ISO9660 Volume Descriptor (`CD001`) across all three optical disc sector geometries:
 *   - 2048-byte Mode 1 ISO (`16 * 2048 + 1 = 0x8001`)
 *   - 2352-byte Raw Mode 1 `.bin` (`16 * 2352 + 16 + 1 = 0x9311`)
 *   - 2352-byte Raw Mode 2 Form 1 `.bin` (`16 * 2352 + 24 + 1 = 0x9319`, standard PS1 / Saturn / PCE-CD)
 */
export function detectIsoSectorGeometry(filePath, fileSize) {
  const candidates = [
    { offset: 0x8001, baseOffset: 0x8000, geometry: "2048-byte ISO9660" },
    { offset: 0x9319, baseOffset: 0x9300, geometry: "2352-byte Raw Mode 2 Form 1 CD-ROM" },
    { offset: 0x9311, baseOffset: 0x9300, geometry: "2352-byte Raw Mode 1 CD-ROM" },
  ];
  for (const c of candidates) {
    if (fileSize > c.offset + 5) {
      const sig = readBytesAt(filePath, c.offset, 5).toString("ascii");
      if (sig === "CD001") return c;
    }
  }
  return null;
}

/**
 * Inspect `.pck` file (or `.exe` tail) to disambiguate Godot 3.x vs Godot 4.x (`GDPC`) vs Audiokinetic Wwise (`AKPK`).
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

export function detectCommercialBinaryMagic(filePath) {
  try {
    const st = fs.statSync(filePath);
    const head = readBytesAt(filePath, 0, 0x120);
    if (head.length < 4) return null;
    const ascii = head.subarray(0, 16).toString("ascii");

    if (ascii.startsWith("CISO")) return "PSP CSO console image";
    if (ascii.startsWith("MComprHD")) return "CHD console disc archive";
    if (head[0] === 0 && ascii.slice(1, 4) === "PBP") return "PSP PBP binary";
    if (ascii.startsWith("XEX2")) return "Xbox 360 XEX2 binary";
    if (ascii.startsWith("SCE\0")) return "PlayStation SCE signed binary";
    const dol = detectDolRel(filePath, head, st);
    if (dol) return `${dol.label} (${dol.sections} sections, entry 0x${dol.entry.toString(16)})`;
    const rpx = detectRpxRpl(filePath, head, st);
    if (rpx) return rpx.label;
    const nso = detectNsoNroNsp(filePath, head, st);
    if (nso) return nso.label;
    const ctr = detectCia3dsNds(filePath, head, st);
    if (ctr) return ctr.label + (ctr.title ? ` (title: ${ctr.title})` : "");
    const xbe = detectXbe(filePath, head, st);
    if (xbe) return xbe.label;
    const xex = detectXex(head);
    if (xex) return xex.label;
    const self = detectEbootSelf(head, st);
    if (self) return self.label;
    const psPkg = detectPsPkg(head);
    if (psPkg) return psPkg.label + (psPkg.titleId ? ` (${psPkg.titleId})` : "");
    const vpk = detectVpk(filePath, head, st);
    if (vpk) return vpk.label;
    const ipa = detectIpaMachO(filePath, head, st);
    if (ipa) return ipa.label;
    if (ascii.startsWith("WBFS")) return "Wii WBFS disc image";
    if (ascii.startsWith("RVZ\x01") || ascii.startsWith("WIA\x01")) return "GameCube/Wii RVZ/WIA image";
    if (ascii.startsWith("NES\x1a")) return "NES iNES ROM";
    if (head[0] === 0x80 && head[1] === 0x37 && head[2] === 0x12 && head[3] === 0x40) return "N64 Z64 (big-endian) ROM";
    if (head[0] === 0x37 && head[1] === 0x80 && head[2] === 0x40 && head[3] === 0x12) return "N64 V64 (byte-swapped) ROM";
    if (head[0] === 0x40 && head[1] === 0x12 && head[2] === 0x37 && head[3] === 0x80) return "N64 N64 (little-endian) ROM";
    if (head.length >= 0x20 && head.readUInt32BE(0x1c) === 0xc2339f3d) return "GameCube GCM/ISO image";
    if (head.length >= 0x1c && head.readUInt32BE(0x18) === 0x5d1c9ea3) return "Wii ISO image";
    if (head.length >= 0x104) {
      const m100 = head.toString("ascii", 0x100, 0x104);
      if (m100 === "NCSD" || m100 === "NCCH") return "Nintendo 3DS NCSD/NCCH image";
      const segaHdr = head.toString("ascii", 0x100, 0x110);
      if (segaHdr.includes("SEGA MEGA DRIVE") || segaHdr.includes("SEGA GENESIS")) return "Sega Mega Drive / Genesis ROM";
    }
    if (ascii.startsWith("UnityRaw") || ascii.startsWith("UnityFS")) return "Unity AssetBundle";
    if (ascii.startsWith("GDPC")) return "Godot PCK archive";
    if (ascii.startsWith("AKPK")) return "Wwise SoundBank PCK";
    if (ascii.startsWith("RGSSAD")) return "RPG Maker RGSS archive";
    if (ascii.startsWith("CPK ")) return "CRIWARE CPK archive";

    // Unreal Engine .pak stores magic 0x5A6F12E1 in its footer (last 221 bytes)
    if (st.size > 256) {
      const tail = readBytesAt(filePath, Math.max(0, st.size - 256), 256);
      for (let i = 0; i + 4 <= tail.length; i++) {
        if (tail.readUInt32LE(i) === 0x5a6f12e1) return "Unreal Engine PAK archive";
      }
    }

    const isoGeo = detectIsoSectorGeometry(filePath, st.size);
    if (isoGeo) return `${isoGeo.geometry} disc image`;

    if (st.size > 50 * 1024 * 1024) return `large binary payload (${Math.round(st.size / (1024 * 1024))} MB)`;
    return null;
  } catch {
    return null;
  }
}

/**
 * Detect GameCube / Wii DOL (main.dol / boot.dol) and REL (module.rel) executables.
 * DOL header: 0x100-byte section table (section offsets + sizes), then bss section info at 0x188, entry at 0x190.
 * REL header: 0x140-byte, section count at 0x10, section info table follows.
 */
export function detectDolRel(filePath, head, st) {
  if (st.size < 0x1a0) return null;
  const sectionOff = readBytesAt(filePath, 0, 0x100);
  if (sectionOff.length < 0x100) return null;
  let sectionCount = 0;
  let totalSecSize = 0;
  for (let i = 0; i < 18; i++) {
    const off = sectionOff.readUInt32BE(i * 4);
    const sz = sectionOff.readUInt32BE(0x48 + i * 4);
    if (sz > 0) {
      sectionCount++;
      totalSecSize += sz;
    }
  }
  const entry = sectionOff.readUInt32BE(0x190);
  const bssAddress = sectionOff.readUInt32BE(0x188);
  const bssSize = sectionOff.readUInt32BE(0x18c);
  if (sectionCount > 0 && totalSecSize > 0 && st.size >= totalSecSize + 0x100) {
    return {
      kind: "DOL",
      label: "GameCube/Wii DOL executable",
      sections: sectionCount,
      entry,
      bss_address: bssAddress,
      bss_size: bssSize,
    };
  }
  return null;
}

/**
 * Detect Wii U RPX (executable) and RPL (module). Magic 'RDXE'/'RDXL' at offset 0.
 */
export function detectRpxRpl(filePath, head, st) {
  const magic = head.toString("ascii", 0, 4);
  if (magic === "RDXE") return { kind: "RPX", label: "Wii U RPX executable" };
  if (magic === "RDXL") return { kind: "RPL", label: "Wii U RPL module" };
  return null;
}

/**
 * Detect Switch NSO / NRO / NSP. NSO magic 'NSO0' at offset 0; NRO starts with a NRO header (NRO magic at 0x100 'NRO0');
 * NSP is a container ('NSP0' magic at offset 0 of the XML/nca partition header).
 */
export function detectNsoNroNsp(filePath, head, st) {
  const magic = head.toString("ascii", 0, 4);
  if (magic === "NSO0") return { kind: "NSO", label: "Switch NSO executable" };
  if (st.size > 0x104) {
    const nroMagic = head.toString("ascii", 0x100, 0x104);
    if (nroMagic === "NRO0") return { kind: "NRO", label: "Switch NRO executable" };
  }
  if (magic === "NSP0") return { kind: "NSP", label: "Switch NSP container" };
  return null;
}

/**
 * Detect Nintendo 3DS CIA (.cia) and CTR (.3ds / NCSD/NCCH at 0x100), NDS (.nds).
 * CIA: little-endian, certificate chain at start, title ID at 0x168.
 * NDS: header magic at 0x0C ("PONY"? no) — NDS header has 'NDS' logo at 0x00, title at 0xA0.
 */
export function detectCia3dsNds(filePath, head, st) {
  // NDS header: at 0x0C there's a Nintendo logo region; title at 0xA0; magic at 0x15C? Simpler: check 0xA0 for readable title & 0x0C for logo bytes.
  const ndsTitle = head.toString("ascii", 0xa0, 0xac).replace(/\0/g, " ").trim();
  if (st.size >= 0x160 && /[\x20-\x7e]{3,}/.test(ndsTitle)) {
    return { kind: "NDS", label: "Nintendo DS NDS ROM", title: ndsTitle.slice(0, 12) };
  }
  if (head.length >= 0x104 && (head.toString("ascii", 0x100, 0x104) === "NCSD" || head.toString("ascii", 0x100, 0x104) === "NCCH")) {
    return { kind: "3DS", label: "Nintendo 3DS CTR image (NCSD/NCCH)" };
  }
  // CIA: first 4 bytes little-endian cert size; check plausible size + title ID region
  const certSize = head.readUInt32LE(0);
  if (certSize > 0x100 && certSize < 0x100000 && st.size > certSize + 0x200) {
    return { kind: "CIA", label: "Nintendo 3DS CIA title archive" };
  }
  return null;
}

/**
 * Detect original Xbox XBE executable. Magic 'XBEh' at offset 0x100.
 */
export function detectXbe(filePath, head, st) {
  if (head.length >= 0x104 && head.toString("ascii", 0x100, 0x104) === "XBEh") {
    return { kind: "XBE", label: "Xbox XBE executable" };
  }
  return null;
}

/**
 * Detect Xbox 360 XEX2. Magic 'XEX2' at offset 0 (already partially covered); keep dedicated entry.
 */
export function detectXex(head) {
  if (head.toString("ascii", 0, 4) === "XEX2") return { kind: "XEX", label: "Xbox 360 XEX2 executable" };
  return null;
}

/**
 * Detect PS3/PS4 EBOOT.BIN and SELF/SPRX. SELF magic: 0x7f 'ELF' with SCE header; 'SCE\0' at offset 0.
 * EBOOT.BIN is often a SELF for PS3/PS4.
 */
export function detectEbootSelf(head, st) {
  const ascii = head.subarray(0, 16).toString("ascii");
  if (ascii.startsWith("SCE\0")) return { kind: "SELF", label: "PS3/PS4 SELF / EBOOT.BIN" };
  if (head.length >= 4 && head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) {
    return { kind: "ELF", label: "Generic ELF (SELF candidate)" };
  }
  return null;
}

/**
 * Detect Vita VPK. ZIP container with 'sce_sys' entry; magic 'PK' at 0.
 * Vita SELF is SCE-signed (covered by detectEbootSelf).
 */
export function detectVpk(filePath, head, st) {
  if (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) {
    // Peek for sce_sys / SCE_PACKAGE_FOLDER signature inside ZIP central directory tail
    const tailStart = Math.max(0, st.size - 64 * 1024);
    const tail = readBytesAt(filePath, tailStart, Math.min(64 * 1024, st.size - tailStart)).toString("latin1");
    if (/sce_sys/.test(tail) || /SCE_PACKAGE_FOLDER/.test(tail)) {
      return { kind: "VPK", label: "PS Vita VPK package" };
    }
    return { kind: "ZIP", label: "ZIP archive (possible VPK)" };
  }
  return null;
}

/**
 * Detect iOS IPA Mach-O. IPA is a ZIP containing Payload/<app>.app/<app> Mach-O binary.
 * Mach-O magic: 0xfeedface (32-bit), 0xfeedfacf (64-bit), 0xcafebabe / 0xcbfebabe (fat).
 */
export function detectIpaMachO(filePath, head, st) {
  if (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) {
    const tailStart = Math.max(0, st.size - 64 * 1024);
    const tail = readBytesAt(filePath, tailStart, Math.min(64 * 1024, st.size - tailStart)).toString("latin1");
    if (/Payload\/.*\.app\//.test(tail) || /\.app\//.test(tail)) {
      return { kind: "IPA", label: "iOS IPA package" };
    }
    return { kind: "ZIP", label: "ZIP archive (possible IPA)" };
  }
  if (head.length >= 4) {
    const m = head.readUInt32BE(0);
    if (m === 0xfeedface || m === 0xfeedfacf || m === 0xcafebabe || m === 0xcbfebabe) {
      return { kind: "MACH-O", label: "Mach-O binary (iOS/macOS)" };
    }
  }
  return null;
}

/**
 * Detect APK ARM32-only: ZIP with AndroidManifest.xml and native libs only under armeabi-v7a (no arm64-v8a).
 * Returns { kind: "APK", arm32Only: boolean, abis: string[] }.
 */
export function detectApkArm32Only(filePath) {
  // v3.10.1: read the real central directory (FD-windowed). The old 64 KB
  // tail heuristic crashed on a type bug (size number passed where a stat
  // was read) and silently missed ABIs in multi-GB APKs whose central
  // directory is far larger than 64 KB.
  if (headBytesMagic(filePath) !== "PK") return null;
  let entries;
  try {
    entries = listZipEntries(filePath);
  } catch {
    return null;
  }
  const names = entries.map((e) => e.name);
  if (!names.includes("AndroidManifest.xml")) return null;
  const abis = [];
  for (const abi of ["armeabi-v7a", "arm64-v8a", "x86_64", "x86"]) {
    if (names.some((n) => n.startsWith(`lib/${abi}/`))) abis.push(abi === "x86_64" ? "x86-64" : abi);
  }
  return { kind: "APK", label: "Android APK package", abis, arm32Only: abis.length === 1 && abis[0] === "armeabi-v7a" };
}

function headBytesMagic(filePath) {
  try {
    const h = readBytesAt(filePath, 0, 4);
    return h.length === 4 && h[0] === 0x50 && h[1] === 0x4b && h[2] === 0x03 && h[3] === 0x04 ? "PK" : null;
  } catch {
    return null;
  }
}

/**
 * Detect a PlayStation PKG package (PS Vita / PS3 / PSP / PS4 store format).
 * Magic is 0x7F 'PKG'; the content ID sits at offset 0x30 as ASCII
 * (e.g. "JP0507-PCSG00406_00-NDFFXXXXXXXXXXXX"). A retail PKG payload is
 * encrypted: without the matching license (work.bin / RIF / zRIF from the
 * user's own console) or a decrypted dump, the contents cannot be inspected
 * or ported. Title IDs starting PCS[A-Z] are PS Vita; anything else stays a
 * generic PlayStation PKG rather than an overclaimed platform.
 */
export function detectPsPkg(head) {
  if (!head || head.length < 4) return null;
  if (!(head[0] === 0x7f && head[1] === 0x50 && head[2] === 0x4b && head[3] === 0x47)) return null;
  let contentId = null;
  let titleId = null;
  if (head.length >= 0x30 + 36) {
    const raw = head.toString("ascii", 0x30, 0x30 + 48).replace(/\0.*$/, "").trim();
    if (/^[A-Za-z0-9_-]{8,}$/.test(raw)) {
      contentId = raw;
      const m = raw.match(/([A-Z]{4}\d{5})/);
      if (m) titleId = m[1];
    }
  }
  const isVita = Boolean(titleId && /^PCS[A-Z]\d{5}$/.test(titleId));
  return {
    kind: "PS-PKG",
    label: isVita ? "PS Vita PKG package" : "PlayStation PKG package",
    platform: isVita ? "ps-vita" : "playstation",
    contentId,
    titleId,
    encrypted: true,
  };
}

/** License material that makes a PKG lawfully decryptable by its owner. */
export function isPsLicenseName(name) {
  const base = String(name || "").replace(/\\/g, "/").split("/").pop().toLowerCase();
  return base === "work.bin" || base.endsWith(".rif") || base.includes("zrif");
}

/**
 * Peek at the first bytes of a ZIP entry without extracting it. Stored
 * entries read directly; deflated entries get a bounded partial inflate
 * (small compressed windows, hard output cap) so a multi-hundred-MB PKG
 * header is visible without decompressing the payload or trusting it.
 */
export function peekZipEntryHead(zipPath, entry, wantBytes = 512) {
  if (!entry || entry.dataOffset < 0) return null;
  try {
    if (entry.method === 0) {
      return readBytesAt(zipPath, entry.dataOffset, Math.min(wantBytes, entry.compSize));
    }
    if (entry.method === 8) {
      for (const windowBytes of [8192, 2048, 512]) {
        const chunk = readBytesAt(zipPath, entry.dataOffset, Math.min(windowBytes, entry.compSize));
        if (chunk.length === 0) return null;
        try {
          const out = zlib.inflateRawSync(chunk, {
            finishFlush: zlib.constants.Z_SYNC_FLUSH,
            maxOutputLength: 65536,
          });
          if (out.length > 0) return out.subarray(0, Math.max(wantBytes, 0x30 + 48));
        } catch {
          // Output cap or truncated stream: retry with a smaller window.
        }
      }
    }
  } catch {}
  return null;
}

function psPkgChecks({ base, sizeMb, pkg, entryName = null, licensePresent = false }) {
  const where = entryName ? `entry '${entryName}' in '${base}'` : `'${base}'`;
  const identity = pkg?.contentId
    ? `content ID ${pkg.contentId}${pkg.titleId ? ` (title ${pkg.titleId})` : ""}`
    : "content ID unreadable from header window";
  const label = pkg?.label || "PlayStation PKG package";
  const checks = [
    {
      id: "doctor.source-image",
      status: "warn",
      message: `Detected encrypted ${label} ${where} (${sizeMb} MB, ${identity}). Retail PKG payloads are encrypted; the game files inside cannot be inspected from this input alone.`,
    },
  ];
  if (licensePresent) {
    checks.push({
      id: "doctor.ps-pkg-license",
      status: "warn",
      message:
        "License material (work.bin/RIF/zRIF) is present alongside the PKG. Presence only was checked, not validity: decrypt with the owner's own license/dump workflow, then re-run doctor on the decrypted dump before choosing a path.",
      repair_hint: "Produce a decrypted dump from your own console/license, then `portify doctor --source <dump-dir>`.",
    });
  } else {
    checks.push({
      id: "doctor.ps-pkg-encrypted",
      status: "fail",
      message: `Encrypted ${label} with no license (work.bin/RIF/zRIF) or decrypted dump supplied — BLOCKED_PROVEN (missing_input): the lawful key/dump from the user's own console is the missing input, and no porting path can start from the encrypted payload.`,
      repair_hint:
        "Supply a decrypted dump (e.g. NoNpDrm folder/VPK) or the license from your own console. Do not fetch licenses/zRIF from third-party databases or attempt encryption bypass.",
    });
  }
  return checks;
}

/**
 * Single-file console image probe for `portify doctor --source <image-or-rom>`.
 * Reads only small header windows via file descriptors — zero multi-GB buffering.
 */
export function probeConsoleImage(imagePath) {
  const checks = [];
  const base = path.basename(imagePath);
  const st = fs.statSync(imagePath);
  const sizeMb = (st.size / (1024 * 1024)).toFixed(1);
  const head = readBytesAt(imagePath, 0, 0x200);
  const ascii = head.subarray(0, 32).toString("ascii");

  if (ascii.startsWith("CISO")) {
    checks.push({
      id: "doctor.source-image",
      status: "warn",
      message: `Detected compressed PSP CSO image '${base}' (${sizeMb} MB, magic CISO). Decompress to ISO to inspect PARAM.SFO / EBOOT.BIN (retail EBOOT.BIN is usually ~PSP encrypted).`,
      repair_hint: "Decompress .cso -> .iso via maxcso/ciso and decrypt retail EBOOT.BIN before static-recomp.",
    });
    return { checks, forceConditional: true };
  }
  if (ascii.startsWith("MComprHD")) {
    checks.push({
      id: "doctor.source-image",
      status: "warn",
      message: `Detected compressed CHD image '${base}' (${sizeMb} MB, magic MComprHD). Extract with chdman to inspect underlying console sector layout (PS1/PS2/PSP/Dreamcast/Saturn).`,
      repair_hint: "Run `chdman extractcd` or `chdman extractdvd` to inspect the raw disc filesystem.",
    });
    return { checks, forceConditional: true };
  }
  if (head.length >= 4 && head[0] === 0 && ascii.slice(1, 4) === "PBP") {
    checks.push({
      id: "doctor.source-image",
      status: "pass",
      message: `Detected PSP PBP package '${base}' (${sizeMb} MB). Verify whether embedded DATA.PSP is encrypted retail EBOOT or PS1 EBOOT.`,
    });
    return { checks, forceConditional: true };
  }

  // N64 Big-Endian (.z64), Byte-Swapped (.v64), and Little-Endian (.n64)
  if (head.length >= 4 && head[0] === 0x80 && head[1] === 0x37 && head[2] === 0x12 && head[3] === 0x40) {
    checks.push({
      id: "doctor.source-image",
      status: "pass",
      message: `Detected N64 Z64 ROM '${base}' (${sizeMb} MB, native big-endian 80 37 12 40). Directly compatible with N64Recomp static-recomp or embedded-emulator.`,
    });
    return { checks, forceConditional: false };
  }
  if (head.length >= 4 && head[0] === 0x37 && head[1] === 0x80 && head[2] === 0x40 && head[3] === 0x12) {
    checks.push({
      id: "doctor.source-image",
      status: "warn",
      message: `Detected N64 V64 byte-swapped ROM '${base}' (${sizeMb} MB, magic 37 80 40 12). Must be byte-swapped to big-endian .z64 before running N64Recomp.`,
      repair_hint: "Byte-swap 16-bit pairs (`dd conv=swab`) to normalize .v64 -> big-endian .z64.",
    });
    return { checks, forceConditional: true };
  }
  if (head.length >= 4 && head[0] === 0x40 && head[1] === 0x12 && head[2] === 0x37 && head[3] === 0x80) {
    checks.push({
      id: "doctor.source-image",
      status: "warn",
      message: `Detected N64 little-endian ROM '${base}' (${sizeMb} MB, magic 40 12 37 80). Must be 32-bit word-swapped to big-endian .z64 before running N64Recomp.`,
      repair_hint: "Convert 32-bit little-endian words to big-endian .z64 before static recompilation.",
    });
    return { checks, forceConditional: true };
  }

  // GameCube & Wii
  if (head.length >= 0x20 && head.readUInt32BE(0x1c) === 0xc2339f3d) {
    const gameCode = head.toString("ascii", 0, 6);
    checks.push({
      id: "doctor.source-image",
      status: "pass",
      message: `Detected Nintendo GameCube disc image '${base}' (${sizeMb} MB, ID=${gameCode}, Gekko PowerPC DOL). Suitable for static-recomp/decomp or Dolphin embedded-emulator.`,
    });
    return { checks, forceConditional: true };
  }
  if ((head.length >= 0x1c && head.readUInt32BE(0x18) === 0x5d1c9ea3) || ascii.startsWith("WBFS") || ascii.startsWith("RVZ\x01")) {
    checks.push({
      id: "doctor.source-image",
      status: "warn",
      message: `Detected Wii / Dolphin compressed disc image '${base}' (${sizeMb} MB). Extract DOL/REL executables via Dolphin/wit for static analysis or use embedded-emulator.`,
    });
    return { checks, forceConditional: true };
  }

  // Xbox 360, 3DS, NES, Genesis
  if (ascii.startsWith("XEX2")) {
    checks.push({
      id: "doctor.source-image",
      status: "pass",
      message: `Detected Xbox 360 XEX2 executable '${base}' (${sizeMb} MB). Compatible with XenonRecomp static-recomp.`,
    });
    return { checks, forceConditional: true };
  }
  if (head.length >= 0x104 && (head.toString("ascii", 0x100, 0x104) === "NCSD" || head.toString("ascii", 0x100, 0x104) === "NCCH")) {
    checks.push({
      id: "doctor.source-image",
      status: "warn",
      message: `Detected Nintendo 3DS CTR image '${base}' (${sizeMb} MB, ARM11 NCSD/NCCH). Verify decryption and dual-screen layout strategy in controls.json.`,
    });
    return { checks, forceConditional: true };
  }
  if (ascii.startsWith("NES\x1a")) {
    checks.push({
      id: "doctor.source-image",
      status: "pass",
      message: `Detected 8-bit NES iNES ROM '${base}' (${sizeMb} MB, 6502 mapper=${(head[6] >> 4) | (head[7] & 0xf0)}). Compatible with static-recomp or embedded-emulator.`,
    });
    return { checks, forceConditional: false };
  }
  if (head.length >= 0x110 && /SEGA (MEGA DRIVE|GENESIS)/.test(head.toString("ascii", 0x100, 0x110))) {
    checks.push({
      id: "doctor.source-image",
      status: "pass",
      message: `Detected 16-bit Sega Mega Drive / Genesis 68000 ROM '${base}' (${sizeMb} MB).`,
    });
    return { checks, forceConditional: false };
  }

  // Optical Discs: 2048-byte ISO9660 AND Raw 2352-byte Mode 1 / Mode 2 Form 1 (PS1, Saturn, Sega CD, Dreamcast, PS2, PSP)
  const isoGeo = detectIsoSectorGeometry(imagePath, st.size);
  if (isoGeo) {
    const sector0 = head.toString("latin1");
    const probeWindow = readBytesAt(imagePath, isoGeo.baseOffset, Math.min(512 * 1024, st.size - isoGeo.baseOffset)).toString("latin1");
    const isPsp = probeWindow.includes("PSP_GAME") || probeWindow.includes("UMD_DATA.BIN");
    const isPs2 = probeWindow.includes("BOOT2") && probeWindow.includes("SYSTEM.CNF") && !isPsp;
    const isPs1 =
      !isPsp &&
      !isPs2 &&
      (probeWindow.includes("PLAYSTATION") || (probeWindow.includes("SYSTEM.CNF") && /BOOT\s*=/.test(probeWindow)));
    const isSaturn = sector0.includes("SEGA SEGASATURN") || probeWindow.includes("SEGA SEGASATURN");
    const isDreamcast = sector0.includes("SEGA SEGAKATANA") || probeWindow.includes("SEGA SEGAKATANA");
    const isSegaCd = sector0.includes("SEGADISCSYSTEM");

    const platform = isPsp
      ? "PSP UMD"
      : isPs2
      ? "PlayStation 2"
      : isPs1
      ? "PlayStation 1"
      : isSaturn
      ? "Sega Saturn"
      : isDreamcast
      ? "Sega Dreamcast"
      : isSegaCd
      ? "Sega CD / Mega-CD"
      : "Console/PC Optical";

    checks.push({
      id: "doctor.source-image",
      status: "pass",
      message: `Detected ${platform} disc '${base}' (${sizeMb} MB, ${isoGeo.geometry}, CD001 at 0x${isoGeo.offset.toString(16)}).`,
    });
    if (isPsp) {
      checks.push({
        id: "doctor.psp-eboot-encryption",
        status: "warn",
        message: "PSP retail EBOOT.BIN is typically encrypted (~PSP); verify decryption workflow (e.g. pspdecrypt) and static-recomp/PPSSPP parity plan.",
      });
    }
    if (isoGeo.offset !== 0x8001) {
      checks.push({
        id: "doctor.raw-cd-sector-mode2",
        status: "warn",
        message: `Disc uses raw 2352-byte sectors (CD-XA / Mode 2 Form 1/2). VFS/Cooker must account for 24-byte sector headers & 2324-byte Form 2 XA audio/STR video sectors.`,
        repair_hint: "Parse 2352-byte raw sectors explicitly in the Asset Cooker when extracting XA/STR streams.",
      });
    }
    return { checks, forceConditional: isPsp || isoGeo.offset !== 0x8001 };
  }

  // Bare PlayStation PKG (encrypted store package).
  const barePkg = detectPsPkg(head);
  if (barePkg) {
    const siblingLicense = (() => {
      try {
        return fs
          .readdirSync(path.dirname(path.resolve(imagePath)))
          .some((n) => isPsLicenseName(n));
      } catch {
        return false;
      }
    })();
    return {
      checks: psPkgChecks({ base, sizeMb, pkg: barePkg, licensePresent: siblingLicense }),
      forceConditional: true,
      forceInfeasible: !siblingLicense,
      meta: { psPkg: barePkg, licensePresent: siblingLicense },
    };
  }

  // ZIP container: a PKG inside a ZIP is the common store-package wrapping
  // and was previously invisible to doctor ("unrecognized magic header").
  if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) {
    let entries = null;
    try {
      entries = listZipEntries(imagePath);
    } catch {}
    if (entries) {
      const pkgEntry = entries.find((e) => e.name.toLowerCase().endsWith(".pkg"));
      if (pkgEntry) {
        const entryHead = peekZipEntryHead(imagePath, pkgEntry);
        const pkg = entryHead ? detectPsPkg(entryHead) : null;
        if (entryHead && !pkg) {
          // Named .pkg but the header magic disagrees: misnamed or corrupt
          // input. Never claim encryption/blocked on a name alone when the
          // bytes were readable and said otherwise.
          checks.push({
            id: "doctor.ps-pkg-invalid",
            status: "warn",
            message: `Entry '${pkgEntry.name}' in '${base}' is named .pkg but lacks the PlayStation PKG magic (7F 50 4B 47) — misnamed or corrupt input; inspect manually before choosing a path.`,
          });
          return { checks, forceConditional: true };
        }
        const licensePresent = entries.some((e) => isPsLicenseName(e.name));
        return {
          checks: psPkgChecks({
            base,
            sizeMb,
            pkg: pkg || { label: "PlayStation PKG package", contentId: null, titleId: null },
            entryName: pkgEntry.name,
            licensePresent,
          }),
          forceConditional: true,
          forceInfeasible: !licensePresent,
          meta: { psPkg: pkg, licensePresent },
        };
      }
      if (entries.some((e) => /(^|\/)sce_sys\//i.test(e.name))) {
        checks.push({
          id: "doctor.source-image",
          status: "warn",
          message: `Detected PS Vita VPK package '${base}' (${sizeMb} MB, sce_sys present). Verify it is a decrypted dump (eboot.bin + sce_sys/param.sfo) before choosing a path.`,
        });
        return { checks, forceConditional: true };
      }
    }
  }

  checks.push({
    id: "doctor.source-image",
    status: "warn",
    message: `Single-file source '${base}' (${sizeMb} MB) has unrecognized magic header — inspect manually before choosing porting path.`,
  });
  return { checks, forceConditional: true };
}

/**
 * Deterministic multi-era source directory scanner (`portify doctor --source <game-dir-or-image>`).
 */
export function scanSourceGameDir(sourcePath) {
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
  const files = walkFiles(sourcePath, 6) // v3.10.1: default ignores own build artifacts (build/dist/.gradle);
  const rels = files.map((f) => path.relative(sourcePath, f).replace(/\\/g, "/"));
  const lowerRels = rels.map((r) => r.toLowerCase());

  const engines = [];
  const middlewares = [];

  // RPG Maker MV / MZ / XP / VX / VX Ace
  if (lowerRels.some((r) => r.endsWith("js/rpg_core.js"))) engines.push("RPG Maker MV");
  if (lowerRels.some((r) => r.endsWith("js/rmmz_core.js"))) engines.push("RPG Maker MZ");
  if (lowerRels.some((r) => r.endsWith("game.rgss3a"))) engines.push("RPG Maker VX Ace (RGSS3)");
  if (lowerRels.some((r) => r.endsWith("game.rgss2a"))) engines.push("RPG Maker VX (RGSS2)");
  if (lowerRels.some((r) => r.endsWith("game.rgssad"))) engines.push("RPG Maker XP (RGSS1)");

  // Godot 3 vs Godot 4 vs Wwise (.pck magic header inspection — never trust extension alone!)
  let godotMajorDetected = null;
  let godotMinorDetected = null;
  let godotEncrypted = false;
  const hasGodotMono = lowerRels.some((r) => r.includes("/data_") && r.endsWith(".dll")) ||
    lowerRels.some((r) => r.endsWith("godotsharp.dll") || r.includes(".godot/mono/"));
  for (let i = 0; i < files.length; i++) {
    if ((lowerRels[i].endsWith(".pck") && !lowerRels[i].endsWith("scene.pck")) || (!rels[i].includes("/") && lowerRels[i].endsWith(".exe"))) {
      const pck = inspectPckHeader(files[i]);
      if (pck.kind === "godot") {
        godotMajorDetected = pck.major;
        godotMinorDetected = pck.minor;
        if (pck.encrypted) godotEncrypted = true;
        const label = `Godot ${pck.engineVersion}${hasGodotMono ? " (.NET/Mono)" : ""} (PCK v${pck.packFormat})`;
        if (!engines.includes(label)) engines.push(label);
      } else if (pck.kind === "wwise" && !middlewares.includes("Audiokinetic Wwise")) {
        middlewares.push("Audiokinetic Wwise");
      }
    }
  }
  if (godotMajorDetected === 3) {
    checks.push({
      id: "doctor.godot3-runtime-mismatch",
      status: "warn",
      message: "Detected Godot 3.x PCK archive — do NOT use the Godot 4 starter shell (`godot4-decoupled`); pair with `godot3-decoupled` (16 KB-aligned Godot 3.6 Android template) or PortMaster `frt_3.x`.",
      repair_hint: "Initialize with `--template godot3` and build a 16 KB-aligned Godot 3.6 arm64-v8a template (NDK r28+).",
    });
  } else if (godotMajorDetected === 4 && hasGodotMono) {
    checks.push({
      id: "doctor.godot4-mono-abi",
      status: "warn",
      message: `Detected Godot 4.${godotMinorDetected ?? "x"} .NET/Mono C# assemblies — standard GDScript-only Godot template will fail to boot.`,
      repair_hint: "Match exact Godot 4.x .NET/Mono export template (`portify runtime match`) and ship arm64 .NET runtime.",
    });
  }
  let hasEncryptedArchive = false;
  if (godotEncrypted) {
    hasEncryptedArchive = true;
    checks.push({
      id: "doctor.encrypted-archive",
      status: "fail",
      message: "Godot GDPC archive has encryption flag set (pack_flags & 1) — encrypted commercial packs cannot be legally unpacked or runtime-swapped without developer permission.",
      repair_hint: "BLOCKED_PROVEN (legal): stop unless the user holds official unencrypted source/assets; do not attempt encryption bypass.",
    });
  }

  // Visual Novel Engines
  const isEntis = lowerRels.some((r) => /\.(noa|csx|eri|mio|mei)$/.test(r));
  const isKiriKiri = lowerRels.some((r) => r.endsWith(".xp3"));
  const isRenPy = lowerRels.some((r) => r.endsWith(".rpa") || r.endsWith("renpy/common"));
  const isNScripter = lowerRels.some((r) => r.endsWith(".nsa") || r.endsWith("nscript.dat") || r.endsWith("0.txt"));
  const isSiglus = lowerRels.some((r) => r.endsWith("scene.pck") || r.endsWith("seen.txt"));
  if (isEntis) engines.push("Entis GLS / Cotopha (VN)");
  if (isKiriKiri) engines.push("KiriKiri / KirikiriZ (VN)");
  if (isRenPy) engines.push("Ren'Py (VN)");
  if (isNScripter) engines.push("NScripter / ONScripter (VN)");
  if (isSiglus) engines.push("Siglus / RealLive (VN)");

  // Unity Mono vs Unity IL2CPP disambiguation
  const hasUnityData = lowerRels.some(
    (r) =>
      r.endsWith("/maindata") ||
      r === "maindata" ||
      r.endsWith("/globalgamemanagers") ||
      r === "globalgamemanagers" ||
      r.endsWith("/data.unity3d") ||
      r === "data.unity3d"
  );
  const isUnityIl2Cpp = lowerRels.some(
    (r) =>
      r.endsWith("gameassembly.dll") ||
      r.endsWith("libil2cpp.so") ||
      r.endsWith("il2cpp_data/metadata/global-metadata.dat")
  );
  const isUnityMono = !isUnityIl2Cpp && (lowerRels.some((r) => r.includes("managed/assembly-csharp.dll")) || hasUnityData);
  const isUnity = isUnityIl2Cpp || isUnityMono;

  if (isUnityIl2Cpp) {
    engines.push("Unity IL2CPP");
    checks.push({
      id: "doctor.unity-il2cpp-aot",
      status: "warn",
      message: "Unity IL2CPP build detected (GameAssembly.dll / global-metadata.dat). C# CIL `dnlib` StubPatcher is NOT applicable because game scripts are AOT-compiled native code.",
      repair_hint: "Do not attempt dnlib CIL patching; evaluate native symbol shims, Cpp2IL analysis + engine-rebuild, or embedded-emulator.",
    });
    const metaDatIdx = lowerRels.findIndex((r) => r.endsWith("global-metadata.dat"));
    if (metaDatIdx !== -1) {
      const mh = readBytesAt(files[metaDatIdx], 0, 8);
      if (mh.length >= 4 && mh.readUInt32LE(0) !== 0xfab11baf) {
        hasEncryptedArchive = true;
        checks.push({
          id: "doctor.unity-encrypted-metadata",
          status: "fail",
          message: `Unity global-metadata.dat has non-standard/encrypted magic (0x${mh.readUInt32LE(0).toString(16)}, expected 0xfab11baf) — encrypted IL2CPP metadata blocks clean porting.`,
          repair_hint: "BLOCKED_PROVEN (legal) for clean-room porting; do not attempt DRM/encryption bypass.",
        });
      }
    }
  } else if (isUnityMono) {
    engines.push("Unity Mono");
  }

  // Unreal Engine 4/5, GameMaker, XNA/FNA/MonoGame, Love2D
  const isUnreal = lowerRels.some(
    (r) => (r.includes("/content/paks/") && /\.(pak|utoc|ucas)$/.test(r)) || r.endsWith("ue4game.exe") || r.endsWith("unrealengine")
  );
  if (isUnreal) {
    engines.push("Unreal Engine");
    checks.push({
      id: "doctor.unreal-binary-only",
      status: "warn",
      message: "Unreal Engine binary build (.pak / IoStore) detected — engine-runtime-swap across desktop/mobile UE binaries has no known route without project C++/Blueprint source (FRONTIER for that path, not proven impossible).",
      repair_hint: "Use `engine-rebuild` if UE source project is available, or `embedded-emulator` / PC translation layer.",
    });
  }

  let gmInfo = null;
  const gmIdx = lowerRels.findIndex((r) => /(^|\/)(data\.win|game\.unx|game\.ios|game\.droid)$/.test(r));
  if (gmIdx !== -1) {
    gmInfo = inspectGameMakerArchive(files[gmIdx]);
    if (gmInfo) {
      const bcLabel = gmInfo.bytecodeVersion !== null ? `BC${gmInfo.bytecodeVersion}` : "GEN8";
      engines.push(`GameMaker (${gmInfo.mode.toUpperCase()} / ${bcLabel})`);
      if (gmInfo.mode === "yyc") {
        checks.push({
          id: "doctor.gamemaker-yyc-aot",
          status: "warn",
          message: `GameMaker archive '${rels[gmIdx]}' is YYC native C++ AOT (empty CODE chunk) — incompatible with VM bytecode runners (gmloader-next / libyoyo VM swap).`,
          repair_hint: "Do not use gamemaker-runner/gmloader-next VM swap; evaluate Box64/FEX translation on Tier-4 hardware or embedded-emulator.",
        });
      } else {
        checks.push({
          id: "doctor.gamemaker-vm",
          status: "pass",
          message: `GameMaker VM bytecode verified (${bcLabel}, ${gmInfo.codeEntryCount} scripts, ${gmInfo.texturePages} texture pages) — high feasibility via gamemaker-runner / gmloader-next.`,
        });
      }
    } else {
      const gmHead = readBytesAt(files[gmIdx], 0, 64).toString("ascii");
      if (gmHead.startsWith("FORM") && gmHead.includes("GEN8")) {
        engines.push("GameMaker (FORM/GEN8)");
      }
    }
  }

  if (lowerRels.some((r) => /(fna\.dll|monogame\.framework\.dll|microsoft\.xna\.framework\.dll)$/.test(r))) {
    engines.push("XNA / FNA / MonoGame");
  }
  if (lowerRels.some((r) => r.endsWith(".love")) || (lowerRels.includes("main.lua") && lowerRels.includes("conf.lua"))) {
    engines.push("LÖVE (Love2D)");
  }
  if (lowerRels.some((r) => r.endsWith("cmakelists.txt"))) engines.push("Native C/C++ (CMake)");

  // Commercial Audio/Video Middleware Probes (FMOD, Wwise, CRIWARE, Bink)
  if (lowerRels.some((r) => /(fmod|fmodstudio)[^/]*\.(dll|so|dylib)$/.test(r) || /\.(bank|fsb)$/.test(r))) {
    middlewares.push("FMOD");
  }
  if (lowerRels.some((r) => /aksoundengine[^/]*\.(dll|so)$/.test(r) || /\.bnk$/.test(r))) {
    if (!middlewares.includes("Audiokinetic Wwise")) middlewares.push("Audiokinetic Wwise");
  }
  if (lowerRels.some((r) => /\.(cpk|acb|awb|usm)$/.test(r) || /cri_(ware|mana|atom)/.test(r))) {
    middlewares.push("CRIWARE (ADX2/Sofdec2)");
  }
  if (lowerRels.some((r) => /\.(bik|bk2)$/.test(r) || /bink2?\w*\.dll$/.test(r))) {
    middlewares.push("RAD Bink Video");
  }

  checks.push({
    id: "doctor.source-engine",
    status: "pass",
    message: engines.length
      ? `Detected engine(s) in source: ${engines.join(", ")} (${files.length} files scanned)`
      : `Scanned ${files.length} files (custom/unknown engine)`,
  });

  if (middlewares.length > 0) {
    checks.push({
      id: "doctor.commercial-middleware",
      status: "warn",
      message: `Detected proprietary middleware: ${middlewares.join(", ")} — verify arm64-v8a 16 KB runtime library availability or transcode media streams in the PC Asset Cooker.`,
      repair_hint: "Audit arm64-v8a .so availability for FMOD/Wwise/CRIWARE or transcode .usm/.bik -> H.264 .mp4 and .acb/.fsb -> Opus/PCM.",
    });
  }

  // Generational console binary executables (DOL/REL, RPX, NSO/NRO, XBE, XEX, EBOOT.BIN/SELF, VPK, IPA)
  const consoleBins = [];
  for (let i = 0; i < files.length; i++) {
    const low = lowerRels[i];
    const isCandidate = /\.(dol|rel|rpx|rpl|nso|nro|nsp|xbe|xex|vpk|ipa)$/.test(low) || /eboot\.bin$/.test(low);
    if (!isCandidate) continue;
    let st; try { st = fs.statSync(files[i]); } catch { continue; }
    if (st.size < 16) continue;
    const head = readBytesAt(files[i], 0, Math.min(0x200, st.size));
    const probes = [
      detectDolRel, detectRpxRpl, detectNsoNroNsp, detectCia3dsNds,
      detectXbe, (f, h) => detectXex(h), detectEbootSelf, detectVpk, detectIpaMachO,
    ];
    for (const p of probes) {
      let r = null; try { r = p(files[i], head, st); } catch {}
      if (r && r.kind) {
        consoleBins.push({ rel: rels[i], ...r });
        break;
      }
    }
  }
  if (consoleBins.length > 0) {
    checks.push({
      id: "doctor.console-binaries",
      status: "pass",
      message: `Detected console binary executable(s): ${consoleBins.slice(0, 6).map((b) => `${b.rel} [${b.kind}]`).join("; ")}`,
    });
  }

  // Root .exe PE architecture & DRM wrapper section probe (SteamStub `.bind`, VMProtect, Denuvo, Themida)
  const exeArchs = [];
  const drmHits = [];
  const apkHits = [];
  for (let i = 0; i < files.length; i++) {
    const low = lowerRels[i];
    if (!rels[i].includes("/") && low.endsWith(".apk")) {
      const apk = detectApkArm32Only(files[i]);
      if (apk) apkHits.push(`${rels[i]}: ${apk.arm32Only ? "ARM32-only (armeabi-v7a)" : apk.abis.join(", ")}`);
    }
    if (!rels[i].includes("/") && lowerRels[i].endsWith(".exe")) {
      const pe = inspectPeDetails(files[i]);
      if (pe) {
        exeArchs.push(`${rels[i]} (${pe.arch}${pe.hasClrHeader ? "/CLR" : ""})`);
        if (pe.drmMarkers.length > 0) {
          drmHits.push(`${rels[i]}: ${pe.drmMarkers.join(", ")}`);
        }
      }
    }
  }
  if (exeArchs.length > 0) {
    checks.push({
      id: "doctor.pe-executables",
      status: "pass",
      message: `Detected Windows PE executable(s): ${exeArchs.slice(0, 5).join(", ")}`,
    });
  }
  if (apkHits.length > 0) {
    const arm32Only = apkHits.some((h) => h.includes("ARM32-only"));
    checks.push({
      id: "doctor.apk-abi",
      status: arm32Only ? "warn" : "pass",
      message: `Detected Android APK(s): ${apkHits.join("; ")}`,
      ...(arm32Only
        ? { repair_hint: "ARM32-only APK installs fail on Snapdragon 8 Elite (arm32 dropped). Use static-recomp (ARM32→ARM64) for clean revival, or keep android-armv7-legacy for older devices." }
        : {}),
    });
  }
  const hasDrm = drmHits.length > 0;
  if (hasDrm) {
    checks.push({
      id: "doctor.drm-encrypted-binary",
      status: "fail",
      message: `DRM wrapper detected in executable (${drmHits.join("; ")}) — stubbing steam_api DLLs will NOT bypass DRM, and DRM stripping is strictly prohibited.`,
      repair_hint: "BLOCKED_PROVEN (legal) on this SKU; switch to a DRM-free store release (e.g. GOG or itch.io) if available. Do not attempt DRM bypass.",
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

  // Deep Unity Binary Probe (supports Unity 4/5/2017–2023 + Unity 6 `6000.x` + UnityFS 64 KB header window)
  if (isUnity) {
    const metaIdx = lowerRels.findIndex(
      (r) =>
        r.endsWith("/globalgamemanagers") ||
        r === "globalgamemanagers" ||
        r.endsWith("/maindata") ||
        r === "maindata" ||
        r.endsWith("/data.unity3d") ||
        r === "data.unity3d"
    );
    let unityTup = null;
    if (metaIdx !== -1) {
      const head = readBytesAt(files[metaIdx], 0, 65536).toString("latin1");
      const vm = head.match(/\b((?:6000|20\d{2}|[45])\.\d+\.\d+[abfp]\d+)\b/);
      if (vm) {
        const verStr = vm[1];
        unityTup = parseUnityVerTuple(verStr);
        checks.push({ id: "doctor.unity-version", status: "pass", message: `Detected Unity version ${verStr} from ${rels[metaIdx]}` });
        if (unityTup && verLt(unityTup, [2017, 4, 0])) {
          checks.push({
            id: "doctor.unity-arm64-gap",
            status: "warn",
            message: `Unity ${verStr} (< 2017.4) has NO arm64-v8a Android runtime. Gate 1 Constraint Relaxation: Option A = keep arm64-v8a + 16 KB (embedded-emulator); Option B = explicitly relax to android-armv7-legacy (32-bit, 4 KB, legacy devices only) to unlock engine-runtime-swap.`,
          });
        } else if (unityTup && verLt(unityTup, [2022, 3, 56])) {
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
      const chunk = readBytesAt(sf, 0, 2 * 1024 * 1024).toString("latin1");
      if (/SubProgram\s+"(d3d9|d3d11|d3d11_9x)/i.test(chunk) || /\bDXBC\b/.test(chunk)) sawPcShader = true;
      if (/SubProgram\s+"(gles|gles3|vulkan)/i.test(chunk) || /#version\s+3\d\d\s+es/.test(chunk)) sawGlesShader = true;
    }
    if (sawPcShader && !sawGlesShader) {
      checks.push({
        id: "doctor.unity-dxbc-only",
        status: "warn",
        message: "PC-only Unity shaders detected (d3d9/d3d11/DXBC, 0 GLES/ESSL subprograms). Evaluate Unity Shader Fallback & Runtime Remapping in references/asset-shader-pipeline.md.",
      });
    } else if (sawGlesShader) {
      checks.push({ id: "doctor.unity-shaders", status: "pass", message: "Detected mobile GLES/ESSL/Vulkan shader SubPrograms in Unity assets." });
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
        if (readBytesAt(files[i], 0, 16).toString("ascii").startsWith("UnityRaw")) unityRawCount++;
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
  // NW.js require scan (v3.10.0): plugins/managers written for the NW.js
  // desktop runtime call require('fs') etc., which throws in WebView
  // (the Felvidek autosave crash). Pattern scan only: comments/strings
  // can false-positive, dynamic require can be missed.
  if (engines.includes("RPG Maker MV") || engines.includes("RPG Maker MZ")) {
    const nwPatterns = [
      /require\(\s*['"](?:fs|path|os|child_process|nw[^'"]*)['"]\s*\)/,
      /\bnw\.(?:Window|App|Shell|require)\b/,
      /process\.versions\[\s*['"]node-webkit['"]\s*\]/,
    ];
    const nwHits = [];
    rels.forEach((rel, idx) => {
      const lower = lowerRels[idx];
      const inScope = /(^|\/)js\/plugins\/[^/]+\.js$/.test(lower) || /(^|\/)js\/rpg_managers\.js$/.test(lower) || /(^|\/)js\/rmmz_managers\.js$/.test(lower);
      if (!inScope) return;
      let text = "";
      try {
        if (fs.statSync(files[idx]).size > 2 * 1024 * 1024) return;
        text = fs.readFileSync(files[idx], "utf8");
      } catch { return; }
      // The stock MV managers legitimately branch on node-webkit; only
      // flag managers when they also require() Node modules.
      const isManager = /_managers\.js$/.test(lower);
      const pats = isManager ? nwPatterns.slice(0, 2) : nwPatterns;
      if (pats.some((re) => re.test(text))) nwHits.push(path.basename(rel));
    });
    if (nwHits.length > 0) {
      checks.push({
        id: "doctor.rpgmv-nwjs-require",
        status: "warn",
        message: `NW.js/Node require pattern in ${nwHits.length} RPG Maker file(s): ${nwHits.slice(0, 6).join(", ")}${nwHits.length > 6 ? ` (+${nwHits.length - 6} more)` : ""}. require('fs')-style storage throws in WebView (autosave crash class). Pattern scan: comments/strings can false-positive; dynamically built require() can be missed.`,
        repair_hint: "Ship the storage bridge in templates/shells/rpgmv-webview/portify-rpgmv-shim.js (redirects StorageManager to WebView storage when require is unavailable) or patch the plugin; verify save/load/backup/autosave on device.",
      });
    }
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
      message: "Detected Steamworks DLL in source — requires honest offline-Steam stub (SteamAPI_Init=false, RestartAppIfNecessary=false; never spoof ownership or bundle Steam emulators).",
      repair_hint: "Verify game launches without Steam client or use compliant offline stub in references/stubbing-kit.md; prefer GOG/itch.io DRM-free SKU when available.",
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

  // PlayStation PKG files inside a source directory: same rule as the
  // single-file probe. A decrypted dump (sce_sys/eboot) is not a PKG.
  const pkgIdx = lowerRels.findIndex((r) => r.endsWith(".pkg"));
  if (pkgIdx !== -1) {
    const pkgHead = readBytesAt(files[pkgIdx], 0, 0x100);
    const pkg = detectPsPkg(pkgHead);
    if (pkg) {
      const licensePresent = rels.some((r) => isPsLicenseName(r));
      const pkgSizeMb = (fs.statSync(files[pkgIdx]).size / (1024 * 1024)).toFixed(1);
      checks.push(
        ...psPkgChecks({
          base: rels[pkgIdx],
          sizeMb: pkgSizeMb,
          pkg,
          licensePresent,
        }).filter((c) => c.id !== "doctor.source-image")
      );
      if (!licensePresent) hasEncryptedArchive = true;
    }
  }

  const footprint = estimateSourceFootprint(files, lowerRels);
  const hasPcOnlyShaders = checks.some((c) => c.id === "doctor.unity-dxbc-only");
  const forceInfeasible = hasDrm || hasEncryptedArchive;

  return {
    checks,
    forceConditional: checks.some((c) => c.status === "warn"),
    forceInfeasible,
    meta: {
      engines,
      middlewares,
      hasGodotMono,
      godotMajor: godotMajorDetected,
      godotMinor: godotMinorDetected,
      gmMode: gmInfo?.mode || null,
      isUnityIl2Cpp,
      isUnreal,
      hasDrm,
      hasEncryptedArchive,
      hasPcOnlyShaders,
      footprint,
    },
  };
}
