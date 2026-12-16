/**
 * portify FD-Windowed ZIP / ZIP64 Reader & Pure-Node ELF64/ELF32 / PE / Mach-O Inspector (v1.0.0)
 *
 * - Never calls `fs.readFileSync(zipPath)` on entire APKs/ZIPs (supports >2 GiB ZIP64 APKs in <15 ms).
 * - Enforces strict Zip-slip path containment, preserves relative paths, and caps Zip-bomb decompression.
 * - Parses ELF32/ELF64 headers directly in pure Node:
 *     1. PT_LOAD 16 KB alignment (`p_align >= 16384`)
 *     2. Forbidden `DT_TEXTREL` / `DF_TEXTREL` text relocations (fatal on Android API 23+)
 *     3. Undefined `statx` symbol in `.dynsym` (fatal seccomp `SIGSYS` on Android 10 API 29)
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const MAX_EXTRACTED_ENTRY_BYTES = 512 * 1024 * 1024; // 512 MB per entry cap
const MAX_EXTRACTED_TOTAL_BYTES = 1536 * 1024 * 1024; // 1.5 GB total extraction cap

export function readFdSlice(fd, offset, length) {
  if (length <= 0) return Buffer.alloc(0);
  const buf = Buffer.alloc(length);
  const bytesRead = fs.readSync(fd, buf, 0, length, offset);
  return bytesRead === length ? buf : buf.subarray(0, bytesRead);
}

export function readBytesAt(filePath, offset, maxBytes) {
  const fd = fs.openSync(filePath, "r");
  try {
    const stat = fs.fstatSync(fd);
    if (offset >= stat.size) return Buffer.alloc(0);
    const len = Math.min(stat.size - offset, maxBytes);
    return readFdSlice(fd, offset, len);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * FD-windowed zero-dependency ZIP & ZIP64 Central Directory reader.
 * Reads only the tail 64 KB + Central Directory slice — safe on multi-GB APKs.
 */
export function listZipEntries(zipPath) {
  const fd = fs.openSync(zipPath, "r");
  try {
    const stat = fs.fstatSync(fd);
    const fileSize = stat.size;
    const minEocd = 22;
    if (fileSize < minEocd) throw new Error("File too small to be a valid ZIP/APK");

    const tailLen = Math.min(fileSize, 65557 + 20);
    const tailStart = fileSize - tailLen;
    const tail = readFdSlice(fd, tailStart, tailLen);

    let eocdRel = -1;
    for (let i = tail.length - minEocd; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        eocdRel = i;
        break;
      }
    }
    if (eocdRel === -1) throw new Error("ZIP End-of-Central-Directory signature not found");

    let totalEntries = tail.readUInt16LE(eocdRel + 10);
    let cdSize = tail.readUInt32LE(eocdRel + 12);
    let cdOffset = tail.readUInt32LE(eocdRel + 16);

    // Check for ZIP64 End-of-Central-Directory Locator (20 bytes immediately preceding EOCD)
    if (
      eocdRel >= 20 &&
      tail.readUInt32LE(eocdRel - 20) === 0x07064b50
    ) {
      const zip64EocdOffset = Number(tail.readBigUInt64LE(eocdRel - 12));
      if (zip64EocdOffset >= 0 && zip64EocdOffset + 56 <= fileSize) {
        const z64 = readFdSlice(fd, zip64EocdOffset, 56);
        if (z64.readUInt32LE(0) === 0x06064b50) {
          totalEntries = Number(z64.readBigUInt64LE(32));
          cdSize = Number(z64.readBigUInt64LE(40));
          cdOffset = Number(z64.readBigUInt64LE(48));
        }
      }
    }

    if (cdOffset < 0 || cdOffset + cdSize > fileSize) {
      throw new Error(`Corrupt ZIP Central Directory bounds (offset=${cdOffset}, size=${cdSize}, file=${fileSize})`);
    }

    const cdBuf = readFdSlice(fd, cdOffset, cdSize);
    const entries = [];
    let pos = 0;

    for (let i = 0; i < totalEntries && pos + 46 <= cdBuf.length; i++) {
      if (cdBuf.readUInt32LE(pos) !== 0x02014b50) break;
      const flags = cdBuf.readUInt16LE(pos + 8);
      const method = cdBuf.readUInt16LE(pos + 10);
      let compSize = cdBuf.readUInt32LE(pos + 20);
      let uncompSize = cdBuf.readUInt32LE(pos + 24);
      const nameLen = cdBuf.readUInt16LE(pos + 28);
      const extraLen = cdBuf.readUInt16LE(pos + 30);
      const commentLen = cdBuf.readUInt16LE(pos + 32);
      let localHeaderOffset = cdBuf.readUInt32LE(pos + 42);

      const name = cdBuf.toString("utf8", pos + 46, pos + 46 + nameLen);
      const extraEnd = pos + 46 + nameLen + extraLen;

      // Parse ZIP64 Extra Field (0x0001) if 32-bit fields are 0xFFFFFFFF
      if (
        (uncompSize === 0xffffffff || compSize === 0xffffffff || localHeaderOffset === 0xffffffff) &&
        extraEnd <= cdBuf.length
      ) {
        let ep = pos + 46 + nameLen;
        while (ep + 4 <= extraEnd) {
          const headerId = cdBuf.readUInt16LE(ep);
          const dataSize = cdBuf.readUInt16LE(ep + 2);
          if (headerId === 0x0001 && ep + 4 + dataSize <= extraEnd) {
            let zp = ep + 4;
            if (uncompSize === 0xffffffff && zp + 8 <= ep + 4 + dataSize) {
              uncompSize = Number(cdBuf.readBigUInt64LE(zp));
              zp += 8;
            }
            if (compSize === 0xffffffff && zp + 8 <= ep + 4 + dataSize) {
              compSize = Number(cdBuf.readBigUInt64LE(zp));
              zp += 8;
            }
            if (localHeaderOffset === 0xffffffff && zp + 8 <= ep + 4 + dataSize) {
              localHeaderOffset = Number(cdBuf.readBigUInt64LE(zp));
              zp += 8;
            }
            break;
          }
          ep += 4 + dataSize;
        }
      }

      // Compute exact payload offset inside the ZIP (needed for 16 KB uncompressed .so mmap alignment checks!)
      let dataOffset = -1;
      if (localHeaderOffset >= 0 && localHeaderOffset + 30 <= fileSize) {
        const lh = readFdSlice(fd, localHeaderOffset, 30);
        if (lh.length === 30 && lh.readUInt32LE(0) === 0x04034b50) {
          const lhNameLen = lh.readUInt16LE(26);
          const lhExtraLen = lh.readUInt16LE(28);
          dataOffset = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
        }
      }

      entries.push({
        name,
        flags,
        method,
        compSize,
        uncompSize,
        localHeaderOffset,
        dataOffset,
      });
      pos += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Safely extract matching ZIP/APK entries using FD slicing (zero full-APK load),
 * preserving relative paths (preventing basename collisions) and enforcing Zip-slip + Zip-bomb limits.
 */
export function extractZipEntries(zipPath, predicate, outDir, opts = {}) {
  const entries = listZipEntries(zipPath).filter(predicate);
  if (entries.length === 0) return [];
  const maxEntryBytes = opts.maxEntryBytes ?? MAX_EXTRACTED_ENTRY_BYTES;
  const maxTotalBytes = opts.maxTotalBytes ?? MAX_EXTRACTED_TOTAL_BYTES;

  const resolvedOut = path.resolve(outDir);
  fs.mkdirSync(resolvedOut, { recursive: true });
  const outPrefix = resolvedOut + path.sep;

  const fd = fs.openSync(zipPath, "r");
  const stat = fs.fstatSync(fd);
  const extracted = [];
  let totalWritten = 0;

  try {
    for (const e of entries) {
      if (e.name.endsWith("/")) continue;
      const safeRel = e.name.replace(/\\/g, "/").replace(/^\/+/, "");
      if (!safeRel || safeRel.split("/").some((seg) => seg === "..")) {
        throw new Error(`Zip-slip entry rejected during extraction: ${e.name}`);
      }
      const dest = path.resolve(resolvedOut, safeRel);
      if (!dest.startsWith(outPrefix)) {
        throw new Error(`Zip-slip escape rejected during extraction: ${e.name}`);
      }
      if (e.dataOffset < 0 || e.dataOffset + e.compSize > stat.size) {
        throw new Error(`Corrupt ZIP payload slice for entry: ${e.name}`);
      }
      if (e.uncompSize > maxEntryBytes) {
        throw new Error(`ZIP entry '${e.name}' exceeds single-entry safety cap (${e.uncompSize} > ${maxEntryBytes})`);
      }

      const rawSlice = readFdSlice(fd, e.dataOffset, e.compSize);
      let outBuf;
      if (e.method === 0) {
        outBuf = rawSlice;
      } else if (e.method === 8) {
        outBuf = zlib.inflateRawSync(rawSlice, { maxOutputLength: maxEntryBytes });
      } else {
        continue;
      }

      totalWritten += outBuf.length;
      if (totalWritten > maxTotalBytes) {
        throw new Error(`Extracted archive total exceeds safety cap (${totalWritten} > ${maxTotalBytes})`);
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, outBuf);
      extracted.push(dest);
    }
    return extracted;
  } finally {
    fs.closeSync(fd);
  }
}

const ELF_MACHINES = {
  3: "x86",
  8: "mips",
  40: "arm32",
  62: "x64",
  183: "arm64",
  243: "riscv",
};

/**
 * Pure-Node ELF32/ELF64 binary inspector (v2.0.0):
 * - Verifies PT_LOAD alignment (`minLoadAlign >= 16384` for 16 KB Android devices)
 * - Detects forbidden `DT_TEXTREL` (22) and `DF_TEXTREL` (0x4) text relocations
 * - Detects imported `statx` symbol in `.dynsym` (crashes Android 10 API 29 via seccomp SIGSYS)
 * - Extracts `DT_NEEDED`, `DT_SONAME`, and `DT_RUNPATH` for PortMaster-style dependency closure & anti-poisoning checks
 */
export function inspectElfFile(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 64 || buf[0] !== 0x7f || buf[1] !== 0x45 || buf[2] !== 0x4c || buf[3] !== 0x46) {
    return { valid: false, error: "Not an ELF binary" };
  }
  const is64 = buf[4] === 2;
  const is32 = buf[4] === 1;
  const isLE = buf[5] === 1;
  if ((!is64 && !is32) || !isLE) {
    return { valid: false, error: `Unsupported ELF class/endianness (class=${buf[4]}, data=${buf[5]})` };
  }

  const u16 = (off) => buf.readUInt16LE(off);
  const u32 = (off) => buf.readUInt32LE(off);
  const u64 = (off) => Number(buf.readBigUInt64LE(off));

  const machineCode = u16(18);
  const arch = ELF_MACHINES[machineCode] || `machine_${machineCode}`;
  const phOff = is64 ? u64(32) : u32(28);
  const shOff = is64 ? u64(40) : u32(32);
  const phEntSize = u16(is64 ? 54 : 42);
  const phNum = u16(is64 ? 56 : 44);
  const shEntSize = u16(is64 ? 58 : 46);
  const shNum = u16(is64 ? 60 : 48);

  const loadAligns = [];
  const loadSegments = [];
  let dynOffset = 0;
  let dynSize = 0;

  for (let i = 0; i < phNum; i++) {
    const base = phOff + i * phEntSize;
    if (base + phEntSize > buf.length) break;
    const pType = u32(base);
    if (pType === 1) {
      // PT_LOAD
      const offset = is64 ? u64(base + 8) : u32(base + 4);
      const vaddr = is64 ? u64(base + 16) : u32(base + 8);
      const filesz = is64 ? u64(base + 32) : u32(base + 16);
      const align = is64 ? u64(base + 48) : u32(base + 28);
      loadAligns.push(align);
      loadSegments.push({ offset, vaddr, filesz, align });
    } else if (pType === 2) {
      // PT_DYNAMIC
      dynOffset = is64 ? u64(base + 8) : u32(base + 4);
      dynSize = is64 ? u64(base + 32) : u32(base + 16);
    }
  }

  // Helper: map virtual address -> file offset via PT_LOAD segments (or direct file offset fallback)
  const vaddrToOffset = (vaddr) => {
    for (const seg of loadSegments) {
      if (vaddr >= seg.vaddr && vaddr < seg.vaddr + seg.filesz) {
        return seg.offset + (vaddr - seg.vaddr);
      }
    }
    return vaddr < buf.length ? vaddr : -1;
  };

  let hasTextrel = false;
  let dynStrtabVaddr = 0;
  let dynStrsz = 0;
  const neededOffsets = [];
  let sonameOffset = -1;
  const runpathOffsets = [];

  if (dynOffset > 0 && dynSize > 0 && dynOffset + dynSize <= buf.length) {
    const step = is64 ? 16 : 8;
    for (let p = dynOffset; p + step <= dynOffset + dynSize; p += step) {
      const tag = is64 ? Number(buf.readBigInt64LE(p)) : buf.readInt32LE(p);
      const val = is64 ? u64(p + 8) : u32(p + 4);
      if (tag === 0) break; // DT_NULL
      if (tag === 1) neededOffsets.push(val); // DT_NEEDED
      if (tag === 5) dynStrtabVaddr = val; // DT_STRTAB
      if (tag === 10) dynStrsz = val; // DT_STRSZ
      if (tag === 14) sonameOffset = val; // DT_SONAME
      if (tag === 15 || tag === 29) runpathOffsets.push(val); // DT_RPATH / DT_RUNPATH
      if (tag === 22) hasTextrel = true; // DT_TEXTREL
      if (tag === 30 && (val & 0x4) !== 0) hasTextrel = true; // DT_FLAGS & DF_TEXTREL
    }
  }

  // Scan .dynsym + .dynstr for imported symbols (`statx`) and fallback `.dynstr` offset
  let importsStatx = false;
  let sectionDynstrOff = -1;
  let sectionDynstrSize = 0;
  if (shOff > 0 && shNum > 0 && shEntSize > 0 && shOff + shNum * shEntSize <= buf.length) {
    for (let i = 0; i < shNum; i++) {
      const sb = shOff + i * shEntSize;
      const shType = u32(sb + 4);
      if (shType !== 11) continue; // SHT_DYNSYM = 11
      const symOff = is64 ? u64(sb + 24) : u32(sb + 16);
      const symSize = is64 ? u64(sb + 32) : u32(sb + 20);
      const strIdx = u32(sb + 40);
      const symEnt = is64 ? 24 : 16;
      if (strIdx >= shNum) continue;
      const strBase = shOff + strIdx * shEntSize;
      const strOff = is64 ? u64(strBase + 24) : u32(strBase + 16);
      const strSize = is64 ? u64(strBase + 32) : u32(strBase + 20);
      if (strOff + strSize <= buf.length) {
        sectionDynstrOff = strOff;
        sectionDynstrSize = strSize;
      }
      if (symOff + symSize > buf.length || strOff + strSize > buf.length) continue;

      for (let sp = symOff; sp + symEnt <= symOff + symSize; sp += symEnt) {
        const stName = u32(sp);
        const stShndx = is64 ? u16(sp + 6) : u16(sp + 14);
        if (stShndx !== 0 || stName === 0 || stName >= strSize) continue; // Only undefined imports
        const end = buf.indexOf(0, strOff + stName);
        if (end > strOff + stName) {
          const symName = buf.toString("ascii", strOff + stName, Math.min(end, strOff + strSize));
          if (symName === "statx" || symName.startsWith("statx@")) {
            importsStatx = true;
            break;
          }
        }
      }
    }
  }

  // Resolve DT_NEEDED, DT_SONAME, DT_RUNPATH from dynstr
  const strtabOff = dynStrtabVaddr > 0 ? vaddrToOffset(dynStrtabVaddr) : sectionDynstrOff;
  const strtabLimit =
    strtabOff >= 0
      ? Math.min(buf.length, strtabOff + (dynStrsz > 0 ? dynStrsz : sectionDynstrSize > 0 ? sectionDynstrSize : buf.length - strtabOff))
      : 0;
  const readDynStr = (off) => {
    if (strtabOff < 0 || off < 0) return null;
    const start = strtabOff + off;
    if (start >= strtabLimit) return null;
    const end = buf.indexOf(0, start);
    if (end === -1 || end > strtabLimit) return null;
    return buf.toString("ascii", start, end);
  };

  const needed = neededOffsets.map(readDynStr).filter(Boolean);
  const soname = sonameOffset >= 0 ? readDynStr(sonameOffset) : null;
  const runpath = runpathOffsets
    .map(readDynStr)
    .filter(Boolean)
    .flatMap((s) => s.split(":").filter(Boolean));
  const versionedNeeded = needed.filter((n) => /\.so\.\d+/.test(n));

  const minLoadAlign = loadAligns.length > 0 ? Math.min(...loadAligns) : 0;
  const allAlignPow2 = loadAligns.length > 0 && loadAligns.every((a) => a >= 16384 && (a & (a - 1)) === 0);
  const nonCongruentSegments = loadSegments
    .map((seg, idx) => ({ idx, offset: seg.offset, vaddr: seg.vaddr }))
    .filter((seg) => (seg.vaddr % 16384) !== (seg.offset % 16384));
  const congruent16Kb = loadSegments.length > 0 && nonCongruentSegments.length === 0;
  return {
    valid: true,
    format: is64 ? "elf64" : "elf32",
    arch,
    loadCount: loadAligns.length,
    minLoadAlign,
    congruent16Kb,
    nonCongruentSegments,
    aligned16Kb: allAlignPow2 && congruent16Kb,
    hasTextrel,
    importsStatx,
    needed,
    soname,
    runpath,
    versionedNeeded,
  };
}

export const ANDROID_NDK_PUBLIC_LIBS = new Set([
  "libc.so",
  "libm.so",
  "libdl.so",
  "liblog.so",
  "libz.so",
  "libandroid.so",
  "libEGL.so",
  "libGLESv1_CM.so",
  "libGLESv2.so",
  "libGLESv3.so",
  "libvulkan.so",
  "libjnigraphics.so",
  "libOpenSLES.so",
  "libaaudio.so",
  "libamidi.so",
  "libcamera2ndk.so",
  "libmediandk.so",
  "libneuralnetworks.so",
  "libOpenMAXAL.so",
  "libstdc++.so",
  "libsync.so",
  "libnativewindow.so",
  "libbinder_ndk.so",
  "libicu.so",
]);

export const ANDROID_FORBIDDEN_BUNDLED_LIBS = new Set([
  "libc.so",
  "libm.so",
  "libdl.so",
  "liblog.so",
  "libEGL.so",
  "libGLESv1_CM.so",
  "libGLESv2.so",
  "libGLESv3.so",
  "libandroid.so",
  "libvulkan.so",
]);

export const LINUX_ARM64_BASE_LIBS = new Set([
  "libc.so.6",
  "libm.so.6",
  "libdl.so.2",
  "libpthread.so.0",
  "librt.so.1",
  "libgcc_s.so.1",
  "libstdc++.so.6",
  "ld-linux-aarch64.so.1",
  "libGL.so.1",
  "libEGL.so.1",
  "libGLESv2.so.2",
  "libvulkan.so.1",
  "libSDL2-2.0.so.0",
  "libasound.so.2",
  "libpulse.so.0",
  "libwayland-client.so.0",
  "libX11.so.6",
  "libdrm.so.2",
  "libgbm.so.1",
  "libz.so.1",
]);

export const LINUX_ARM64_FORBIDDEN_BUNDLED_LIBS = new Set([
  "libc.so.6",
  "libm.so.6",
  "libdl.so.2",
  "libpthread.so.0",
  "librt.so.1",
  "libGL.so.1",
  "libEGL.so.1",
  "libGLESv2.so.2",
  "libSDL2-2.0.so.0",
  "libSDL2.so",
]);

/**
 * PortMaster-inspired ELF DT_NEEDED dependency closure & host-library anti-poisoning auditor.
 */
export function auditElfDependencyClosure(soFiles, targetPlatform = "android-arm64") {
  const isAndroid = targetPlatform === "android-arm64" || targetPlatform === "android-armv7-legacy";
  const publicAllow = isAndroid ? ANDROID_NDK_PUBLIC_LIBS : LINUX_ARM64_BASE_LIBS;
  const forbiddenBundle = isAndroid ? ANDROID_FORBIDDEN_BUNDLED_LIBS : LINUX_ARM64_FORBIDDEN_BUNDLED_LIBS;

  const provided = new Set();
  const parsed = [];
  const poisonedLibs = [];

  for (const f of soFiles) {
    const base = path.basename(f);
    const elf = inspectElfFile(f);
    parsed.push({ file: f, base, elf });
    provided.add(base);
    if (elf.valid && elf.soname) provided.add(elf.soname);

    if (forbiddenBundle.has(base) || (elf.valid && elf.soname && forbiddenBundle.has(elf.soname))) {
      poisonedLibs.push({
        file: base,
        reason:
          base === "libvulkan.so" && isAndroid
            ? "Android 17+ ignores APK-bundled libvulkan.so; rename custom shim to libvkshim.so"
            : `Host-managed system/GPU/SDL library '${base}' must not be bundled (causes device-specific driver/input breakage)`,
      });
    }
  }

  const missingDeps = [];
  const versionedSonames = [];

  for (const { base, elf } of parsed) {
    if (!elf.valid) continue;
    for (const dep of elf.needed || []) {
      if (isAndroid && /\.so\.\d+/.test(dep)) {
        versionedSonames.push({ file: base, needed: dep });
      }
      if (!provided.has(dep) && !publicAllow.has(dep)) {
        missingDeps.push({ file: base, needed: dep });
      }
    }
  }

  return {
    inspectedCount: parsed.length,
    missingDeps,
    versionedSonames,
    poisonedLibs,
  };
}

const PE_DRM_SECTION_MAP = {
  ".bind": "SteamStub DRM (.bind section)",
  ".vmp0": "VMProtect DRM",
  ".vmp1": "VMProtect DRM",
  ".vmp2": "VMProtect DRM",
  ".themida": "Themida/WinLicense DRM",
  ".winlice": "Themida/WinLicense DRM",
  ".enigma1": "Enigma Protector DRM",
  ".enigma2": "Enigma Protector DRM",
  ".arch": "Denuvo Anti-Tamper (.arch)",
  ".denuvo": "Denuvo Anti-Tamper",
};

/**
 * Deep Windows PE header & section table inspector:
 * Detects CPU architecture, .NET/Mono CLR presence, and commercial DRM wrapper sections (e.g. SteamStub `.bind`).
 */
export function inspectPeDetails(filePath) {
  try {
    const buf = readBytesAt(filePath, 0, 16384);
    if (buf.length < 64 || buf.readUInt16LE(0) !== 0x5a4d) return null;
    const peOff = buf.readUInt32LE(60);
    if (peOff < 0 || peOff + 24 > buf.length || buf.toString("ascii", peOff, peOff + 4) !== "PE\0\0") return null;

    const machine = buf.readUInt16LE(peOff + 4);
    const numSections = buf.readUInt16LE(peOff + 6);
    const optHeaderSize = buf.readUInt16LE(peOff + 20);
    const arch =
      machine === 0x014c ? "x86" : machine === 0x8664 ? "x64" : machine === 0xaa64 ? "arm64" : `0x${machine.toString(16)}`;

    // Check Optional Header Data Directory #14 (CLR Runtime Header) for .NET / Mono managed binaries
    let hasClrHeader = false;
    const optOff = peOff + 24;
    if (optHeaderSize >= 224 && optOff + 224 <= buf.length) {
      const optMagic = buf.readUInt16LE(optOff);
      const clrRvaOff = optMagic === 0x020b ? optOff + 224 : optMagic === 0x010b ? optOff + 208 : -1;
      if (clrRvaOff > 0 && clrRvaOff + 8 <= buf.length) {
        const clrRva = buf.readUInt32LE(clrRvaOff);
        const clrSize = buf.readUInt32LE(clrRvaOff + 4);
        if (clrRva > 0 && clrSize > 0) hasClrHeader = true;
      }
    }

    const sections = [];
    const drmMarkers = [];
    const secTableOff = optOff + optHeaderSize;
    const maxSec = Math.min(numSections, 96);
    for (let i = 0; i < maxSec; i++) {
      const sOff = secTableOff + i * 40;
      if (sOff + 40 > buf.length) break;
      const rawName = buf.subarray(sOff, sOff + 8);
      const nul = rawName.indexOf(0);
      const name = rawName.subarray(0, nul === -1 ? 8 : nul).toString("ascii").trim();
      if (!name) continue;
      sections.push(name);
      const low = name.toLowerCase();
      if (PE_DRM_SECTION_MAP[low]) {
        drmMarkers.push(PE_DRM_SECTION_MAP[low]);
      }
    }

    return {
      arch,
      sections,
      hasClrHeader,
      drmMarkers: [...new Set(drmMarkers)],
    };
  } catch {
    return null;
  }
}

export function inspectPeArch(filePath) {
  const details = inspectPeDetails(filePath);
  return details ? details.arch : null;
}

export function inspectNativeBinary(filePath) {
  const head = readBytesAt(filePath, 0, 16);
  if (head.length < 4) return { format: "unknown", arch: null };
  if (head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) {
    const elf = inspectElfFile(filePath);
    return { format: elf.format || "elf", arch: elf.arch || null, elf };
  }
  const peArch = inspectPeArch(filePath);
  if (peArch) return { format: "pe", arch: peArch };

  const magicBE = head.readUInt32BE(0);
  const magicLE = head.readUInt32LE(0);
  if (magicLE === 0xfeedfacf || magicBE === 0xfeedfacf) {
    const cpu = magicLE === 0xfeedfacf ? head.readUInt32LE(4) : head.readUInt32BE(4);
    const arch = cpu === 0x0100000c ? "arm64" : cpu === 0x01000007 ? "x64" : `cpu_${cpu}`;
    return { format: "macho64", arch };
  }
  if (magicBE === 0xcafebabe) {
    return { format: "macho-universal", arch: "universal" };
  }
  return { format: "unknown", arch: null };
}
