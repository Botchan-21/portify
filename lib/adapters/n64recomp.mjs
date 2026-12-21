/**
 * N64Recomp descriptor/preflight (v3.9.0 phase 5).
 *
 * This does not run N64Recomp and does not claim BETA. A ROM alone is not
 * ready for static recompilation: upstream requires ELF metadata, a TOML
 * configuration, and a separate runtime.
 */
import fs from "node:fs";
import path from "node:path";
import { hashArtifact } from "../evidence.mjs";

export function inspectN64Rom(romPath) {
  if (!romPath || !fs.existsSync(romPath)) return { detected: false, byte_order: null, sha256: null, size_bytes: 0 };
  const fd = fs.openSync(romPath, "r");
  const head = Buffer.alloc(4);
  try {
    fs.readSync(fd, head, 0, 4, 0);
  } finally {
    fs.closeSync(fd);
  }
  const orders = [
    [[0x80, 0x37, 0x12, 0x40], "z64-big-endian"],
    [[0x37, 0x80, 0x40, 0x12], "v64-byte-swapped"],
    [[0x40, 0x12, 0x37, 0x80], "n64-little-endian"],
  ];
  const match = orders.find(([magic]) => magic.every((b, i) => head[i] === b));
  const artifact = hashArtifact(romPath);
  return { detected: Boolean(match), byte_order: match?.[1] || null, sha256: artifact.sha256, size_bytes: artifact.size_bytes };
}

export function inspectN64Elf(elfPath) {
  if (!elfPath || !fs.existsSync(elfPath)) return { present: false, valid: false, machine: null };
  const buf = fs.readFileSync(elfPath).subarray(0, 64);
  const valid = buf.length >= 20 && buf[0] === 0x7f && buf.toString("ascii", 1, 4) === "ELF";
  const little = buf[5] !== 2;
  const machine = valid ? (little ? buf.readUInt16LE(18) : buf.readUInt16BE(18)) : null;
  return { present: true, valid, machine, is_mips: machine === 8, sha256: hashArtifact(elfPath).sha256 };
}

export function inspectN64Toml(tomlPath) {
  if (!tomlPath || !fs.existsSync(tomlPath)) return { present: false, valid: false, keys: [] };
  const text = fs.readFileSync(tomlPath, "utf8");
  const keys = [...text.matchAll(/^\s*([A-Za-z0-9_-]+)\s*=/gm)].map((m) => m[1]);
  return { present: true, valid: keys.length > 0, keys, sha256: hashArtifact(tomlPath).sha256 };
}

export function inspectN64Target({ romPath = null, elfPath = null, tomlPath = null, runtime = null } = {}) {
  const rom = inspectN64Rom(romPath);
  const elf = inspectN64Elf(elfPath);
  const toml = inspectN64Toml(tomlPath);
  const unknowns = [];
  if (!rom.detected) unknowns.push("N64 ROM magic/byte order was not proven");
  if (rom.byte_order && rom.byte_order !== "z64-big-endian") unknowns.push(`ROM byte order ${rom.byte_order} must be normalized before N64Recomp`);
  if (!elf.present) unknowns.push("ELF metadata is required; a ROM alone is not ready for N64Recomp");
  else if (!elf.valid || !elf.is_mips) unknowns.push("ELF metadata is present but is not a proven MIPS ELF");
  if (!toml.present) unknowns.push("N64Recomp TOML configuration was not supplied");
  else if (!toml.valid) unknowns.push("N64Recomp TOML configuration has no recognized keys");
  if (!runtime) unknowns.push("A separate N64 runtime was not declared");
  unknowns.push("RSP overlay needs and real-pilot boot/parity/performance remain unproven");
  const ready = rom.detected && rom.byte_order === "z64-big-endian" && elf.valid && elf.is_mips && toml.valid && Boolean(runtime);
  return {
    profile_id: "n64-static-recomp",
    detected: rom.detected,
    maturity: "planned",
    ready_for_static_recomp: ready,
    rom,
    elf,
    toml,
    runtime: runtime || null,
    unknowns,
    recommendation: ready
      ? "Preflight inputs are present; this is still not a BETA or playable claim without a real pilot."
      : "Conditional only: supply ELF metadata, TOML, normalized ROM, and a declared runtime before static recompilation.",
  };
}

export function n64PreflightFromDirectory(dir) {
  if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return null;
  const files = fs.readdirSync(dir).map((name) => path.join(dir, name));
  const rom = files.find((f) => /\.(z64|v64|n64)$/i.test(f));
  if (!rom) return null;
  return inspectN64Target({
    romPath: rom,
    elfPath: files.find((f) => /\.elf$/i.test(f)) || null,
    tomlPath: files.find((f) => /\.toml$/i.test(f)) || null,
    runtime: files.some((f) => /runtime/i.test(path.basename(f))) ? "declared-in-source" : null,
  });
}
