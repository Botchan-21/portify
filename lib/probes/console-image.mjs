/** Source probes: console-image (split from lib/probes.mjs in v3.11.1 Phase C; behavior unchanged). */
import fs from "node:fs";
import path from "node:path";
import { readBytesAt, listZipEntries } from "../archive-elf.mjs";
import { detectIsoSectorGeometry } from "./console-formats.mjs";
import { detectPsPkg, isPsLicenseName, peekZipEntryHead, psPkgChecks } from "./ps-pkg.mjs";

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
