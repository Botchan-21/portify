/**
 * Zero-dependency PE import probe (v3.11.0, Win32 compat-layer profile).
 *
 * Parses the PE header, section table, import directory and delay-import
 * directory without executing the binary. Import evidence is feasibility
 * evidence only: a d3d11-only import table can still LoadLibrary d3d12
 * at runtime, and a d3d12 import does not prove the game reaches device
 * creation. Doctor uses it for an early Go/No-Go against proven device
 * capability, never as a boot guarantee.
 */
import fs from "node:fs";

const GRAPHICS_IMPORTS = [
  { api: "d3d12", dlls: ["d3d12.dll"], feature_level: "DirectX 12 / Shader Model 6 (implied by d3d12.dll import)" },
  { api: "d3d11", dlls: ["d3d11.dll"], feature_level: "DirectX 11 feature level 11_x (implied; DXVK translation route)" },
  { api: "d3d10", dlls: ["d3d10.dll", "d3d10_1.dll"], feature_level: "DirectX 10 (implied; DXVK translation route)" },
  { api: "d3d9", dlls: ["d3d9.dll"], feature_level: "DirectX 9 / Shader Model 3 (implied; DXVK d9vk route)" },
  { api: "vulkan", dlls: ["vulkan-1.dll"], feature_level: "Vulkan (native API; driver capability still device-specific)" },
  { api: "opengl", dlls: ["opengl32.dll"], feature_level: "OpenGL (desktop GL; GLES translation still required on Android)" },
];

const ANTI_TAMPER_SECTIONS = {
  ".bind": "SteamStub-like section (.bind)",
  ".themida": "Themida section",
  ".vmp0": "VMProtect section",
  ".vmp1": "VMProtect section",
  ".enigma1": "Enigma Protector section",
  ".enigma2": "Enigma Protector section",
  ".denuvo": "Denuvo section",
};
const ANTI_TAMPER_IMPORTS = {
  "steam_api64.dll": "Steam API (steam_api64.dll): Steam client services expected at runtime",
  "steam_api.dll": "Steam API (steam_api.dll): Steam client services expected at runtime",
  "eos64-win64-shipping.dll": "Epic Online Services SDK",
  "galaxy64.dll": "GOG Galaxy SDK",
};

function readCString(buf, offset, cap = 512) {
  if (offset < 0 || offset >= buf.length) return null;
  let end = offset;
  while (end < buf.length && end - offset < cap && buf[end] !== 0) end++;
  if (end === offset) return null;
  return buf.toString("ascii", offset, end);
}

/**
 * Inspect a PE file's imports. Returns null for non-PE/unreadable files,
 * otherwise {arch, machine, sections, imports, delay_imports,
 * graphics_api, feature_level_implied, anti_tamper, has_clr_header}.
 * Reads at most the first 8 MiB; import tables beyond that are reported
 * as truncated rather than guessed.
 */
export function inspectPeImports(filePath) {
  let buf;
  try {
    const stat = fs.statSync(filePath);
    const cap = Math.min(stat.size, 8 * 1024 * 1024);
    const fd = fs.openSync(filePath, "r");
    try {
      buf = Buffer.alloc(cap);
      fs.readSync(fd, buf, 0, cap, 0);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  if (buf.length < 64 || buf.readUInt16LE(0) !== 0x5a4d) return null;
  const peOff = buf.readUInt32LE(60);
  if (peOff < 0 || peOff + 24 > buf.length || buf.toString("ascii", peOff, peOff + 4) !== "PE\0\0") return null;
  const machine = buf.readUInt16LE(peOff + 4);
  const numSections = buf.readUInt16LE(peOff + 6);
  const optHeaderSize = buf.readUInt16LE(peOff + 20);
  const arch = machine === 0x014c ? "x86" : machine === 0x8664 ? "x64" : machine === 0xaa64 ? "arm64" : `0x${machine.toString(16)}`;
  const optOff = peOff + 24;
  const optMagic = optOff + 2 <= buf.length ? buf.readUInt16LE(optOff) : 0;
  const is64 = optMagic === 0x20b;
  const dataDirOff = optOff + (is64 ? 112 : 96);
  const numDirs = dataDirOff - 4 >= optOff && dataDirOff <= buf.length ? buf.readUInt32LE(dataDirOff - 4) : 0;
  const dirEntry = (index) => {
    if (index >= numDirs) return { rva: 0, size: 0 };
    const off = dataDirOff + index * 8;
    if (off + 8 > buf.length) return { rva: 0, size: 0 };
    return { rva: buf.readUInt32LE(off), size: buf.readUInt32LE(off + 4) };
  };

  const sections = [];
  const secTableOff = optOff + optHeaderSize;
  for (let i = 0; i < Math.min(numSections, 96); i++) {
    const sOff = secTableOff + i * 40;
    if (sOff + 40 > buf.length) break;
    const rawName = buf.subarray(sOff, sOff + 8);
    const nul = rawName.indexOf(0);
    const name = rawName.subarray(0, nul === -1 ? 8 : nul).toString("ascii").trim();
    sections.push({
      name,
      virtual_size: buf.readUInt32LE(sOff + 8),
      virtual_address: buf.readUInt32LE(sOff + 12),
      raw_size: buf.readUInt32LE(sOff + 16),
      raw_offset: buf.readUInt32LE(sOff + 20),
    });
  }
  const rvaToOffset = (rva) => {
    for (const s of sections) {
      const span = Math.max(s.virtual_size, s.raw_size);
      if (rva >= s.virtual_address && rva < s.virtual_address + span) {
        return s.raw_offset + (rva - s.virtual_address);
      }
    }
    return rva < buf.length ? rva : -1;
  };

  let truncated = false;
  const readDescriptors = (dirIndex, descriptorSize, nameRvaOffset) => {
    const names = [];
    const dir = dirEntry(dirIndex);
    if (!dir.rva) return names;
    let off = rvaToOffset(dir.rva);
    if (off < 0) {
      truncated = true;
      return names;
    }
    for (let i = 0; i < 512; i++) {
      if (off + descriptorSize > buf.length) {
        truncated = true;
        break;
      }
      const nameRva = buf.readUInt32LE(off + nameRvaOffset);
      const allZero = buf.subarray(off, off + descriptorSize).every((b) => b === 0);
      if (allZero || nameRva === 0) break;
      const name = readCString(buf, rvaToOffset(nameRva));
      if (name) names.push(name);
      off += descriptorSize;
    }
    return names;
  };

  const imports = readDescriptors(1, 20, 12);
  const delayImports = readDescriptors(13, 32, 4);
  const allImports = [...imports, ...delayImports];
  const lower = allImports.map((s) => s.toLowerCase());
  const graphics = GRAPHICS_IMPORTS.find((g) => g.dlls.some((d) => lower.includes(d))) || null;
  const antiTamper = [];
  for (const s of sections) {
    const marker = ANTI_TAMPER_SECTIONS[s.name.toLowerCase()];
    if (marker) antiTamper.push(marker);
  }
  for (const dll of lower) {
    if (ANTI_TAMPER_IMPORTS[dll]) antiTamper.push(ANTI_TAMPER_IMPORTS[dll]);
  }
  const clr = dirEntry(14);

  return {
    arch,
    machine: `0x${machine.toString(16)}`,
    sections: sections.map((s) => s.name),
    imports,
    delay_imports: delayImports,
    graphics_api: graphics ? graphics.api : null,
    feature_level_implied: graphics ? graphics.feature_level : null,
    anti_tamper: [...new Set(antiTamper)],
    has_clr_header: clr.rva > 0 && clr.size > 0,
    truncated,
  };
}
