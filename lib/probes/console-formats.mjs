/** Source probes: console-formats (split from lib/probes.mjs in v3.11.1 Phase C; behavior unchanged). */
import { readBytesAt, listZipEntries } from "../archive-elf.mjs";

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
