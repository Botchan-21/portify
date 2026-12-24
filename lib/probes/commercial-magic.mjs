/** Source probes: commercial-magic (split from lib/probes.mjs in v3.11.1 Phase C; behavior unchanged). */
import fs from "node:fs";
import { readBytesAt } from "../archive-elf.mjs";
import { detectIsoSectorGeometry, detectDolRel, detectRpxRpl, detectNsoNroNsp, detectCia3dsNds, detectXbe, detectXex, detectEbootSelf, detectVpk, detectIpaMachO } from "./console-formats.mjs";
import { detectPsPkg } from "./ps-pkg.mjs";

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
