/** Shared test helpers + re-exported imports for the split suite (v3.11.1 Phase C).
 * Test files import what they use from here; helpers that used to sit
 * between tests in the monolith live here now, verbatim. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { overall, inspectExitInfo } from "../bin/portify.mjs";
import { encodePng, decodePng, blockGridParity } from "../lib/visual.mjs";
import { verifyLocalization, sha256Text, createLocalizationScaffold, measureEncodedBytes, extractTokens, checkPairedTagOrder } from "../lib/localization.mjs";
import { inspectElfFile } from "../lib/archive-elf.mjs";
import { parsePortifyTraceLog } from "../lib/adb.mjs";
import { policyHash } from "../lib/sandbox-escape.mjs";
import { analyzePivot } from "../lib/pivot.mjs";
import { auditOfflineHtml } from "../scripts/replay-corpus.mjs";

export function makeSolidPng(w, h, r, g, b) {
  const buf = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    buf[i * 4] = r;
    buf[i * 4 + 1] = g;
    buf[i * 4 + 2] = b;
    buf[i * 4 + 3] = 255;
  }
  return encodePng(w, h, buf);
}

export function makeRichPng(w, h, corruptBox = false) {
  const buf = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      buf[i] = (x * 5) & 255;
      buf[i + 1] = (y * 7) & 255;
      buf[i + 2] = ((x ^ y) * 3) & 255;
      buf[i + 3] = 255;
    }
  }
  if (corruptBox) {
    for (let y = 10; y < 30; y++) {
      for (let x = 10; x < 35; x++) {
        const i = (y * w + x) * 4;
        buf[i] = 255;
        buf[i + 1] = 255;
        buf[i + 2] = 255;
      }
    }
  }
  return encodePng(w, h, buf);
}

const __filename = fileURLToPath(import.meta.url);
export const __dirname = path.dirname(__filename);
export const CLI = path.resolve(__dirname, "..", "bin", "portify.mjs");

export function runCli(args, envExtra = {}) {
  // Windows env keys are case-insensitive and usually spelled "Path";
  // spreading a new "PATH" over it leaves both keys and the stale one can
  // win in the child. Normalize before applying overrides.
  const env = { ...process.env };
  if (envExtra.PATH !== undefined) {
    for (const key of Object.keys(env)) {
      if (key.toLowerCase() === "path") delete env[key];
    }
  }
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { ...env, ...envExtra },
  });
}

/**
 * Windows cannot execute an extensionless shebang file, and `where adb`
 * only finds PATHEXT names. Install an adb.cmd shim next to the POSIX mock
 * so the same tests exercise the adb lane on every platform.
 */
export function installMockAdbShim(binDir) {
  const mock = path.join(binDir, "adb");
  const body = fs.readFileSync(mock, "utf8").replace(/^#!.*\n/, "");
  fs.writeFileSync(path.join(binDir, "adb-mock.cjs"), body, "utf8");
  fs.writeFileSync(
    path.join(binDir, "adb.cmd"),
    `@echo off\r\n"${process.execPath}" "%~dp0adb-mock.cjs" %*\r\n`,
    "utf8"
  );
}

export function makeTempProject(id = "testgame", extraInitArgs = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-test-"));
  const proj = path.join(root, "ports", id);
  // v3.10.0 fixture update: projects must declare localization. The
  // default synthetic fixture is not_applicable with a reason;
  // extraInitArgs may override with --localization translated.
  const res = runCli(["init", "--dir", proj, "--id", id, "--from", "psp", "--to", "android-arm64", "--path", "static-recomp", "--mode", "decoupled-shell", "--localization", "not-applicable", "--loc-reason", "Synthetic test fixture; no translation in scope", ...extraInitArgs]);
  assert.equal(res.status, 0, res.stderr);
  return { root, proj };
}

export async function perfHarness() {
  const { parseHealthLog, evaluateHealthSamples, MATRIX_GATES, recomputePlayableOk } = await import("../lib/matrix.mjs");
  const budget = { p99MsMax: 50, minSamples: 5 };
  const log = (p99s, states = []) =>
    p99s
      .map(
        (p, i) =>
          `PortifyHealth: run=perf1 frame=${100 + i * 60} draws=40 present_err=0 audio_frames=${48000 * (i + 1)} audio_peak=0.3 xrun=0` +
          (p === null ? "" : ` frame_p99_ms=${p}`) +
          ` state=${states[i] || "gameplay"}`
      )
      .join("\n");
  const evalPerf = (text, perfBudget = budget) =>
    evaluateHealthSamples(parseHealthLog(text), { expectsAudio: false, perfBudget });
  const check = (ev) => ev.checks.find((c) => c.id === "health.perf");
  return { budget, log, evalPerf, check, MATRIX_GATES, recomputePlayableOk };
}

export function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = [];
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
export function makeZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const method = e.method ?? 8;
    const comp = method === 8 ? zlib.deflateRawSync(e.data, { level: e.level ?? 6 }) : e.data;
    const crc = crc32(e.data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(e.data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    chunks.push(lh, name, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(e.data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const eo = Buffer.alloc(22);
  eo.writeUInt32LE(0x06054b50, 0);
  eo.writeUInt16LE(entries.length, 8);
  eo.writeUInt16LE(entries.length, 10);
  eo.writeUInt32LE(cd.length, 12);
  eo.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, cd, eo]);
}
export function syntheticVitaPkg() {
  const pkg = Buffer.alloc(4096);
  pkg[0] = 0x7f;
  pkg.write("PKG", 1, "ascii");
  pkg.write("JP0507-PCSG00406_00-NDFFXXXXXXXXXXXX", 0x30, "ascii");
  return pkg;
}

export function sha256Hex(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}
export function evidenceFixture(root, overrides = {}) {
  const artifact = path.join(root, "artifact.bin");
  const bytes = Buffer.from("synthetic artifact bytes\n", "utf8");
  fs.writeFileSync(artifact, bytes);
  const bundle = {
    schema_version: "1.0",
    subject: { kind: "file", name: "artifact.bin", sha256: sha256Hex(bytes), size_bytes: bytes.length, format: "synthetic" },
    producer: { tool_id: "fixture-agent", tool_version: "1.0.0", mode: "M1", created_at: "2026-12-21T00:00:00.000Z" },
    investigation: { question: "Is the synthetic marker present?", status: "answered" },
    findings: [{
      evidence_id: "ev_fixture_marker",
      claim: "Synthetic marker is present",
      claim_type: "positive",
      confidence: "high",
      locations: ["artifact.bin"],
      path_family: "compat-layer",
      prerequisite: "artifact-inventory",
      spot_check: { kind: "file-contains", path: "artifact.bin", pattern: "synthetic artifact" },
    }],
    completeness: { scope: "artifact.bin", included: ["artifact.bin"], excluded: [], complete: true },
    limitations: ["Synthetic fixture only"],
    unknowns: ["Runtime behavior was not observed"],
    ...overrides,
  };
  return { artifact, bytes, bundle };
}
export function installFakeTool(binDir, name, body) {
  fs.mkdirSync(binDir, { recursive: true });
  const script = path.join(binDir, `${name}-fake.mjs`);
  fs.writeFileSync(script, body, "utf8");
  if (process.platform === "win32") {
    const shim = path.join(binDir, `${name}.cmd`);
    fs.writeFileSync(shim, `@echo off\r\n"${process.execPath}" "%~dp0${name}-fake.mjs" %*\r\n`, "utf8");
    return shim;
  }
  const exe = path.join(binDir, name);
  fs.writeFileSync(exe, `#!${process.execPath}\nimport ${JSON.stringify(script)};\n`, "utf8");
  fs.chmodSync(exe, 0o755);
  return exe;
}

export function makeSyntheticTtf() {
  // Minimal sfnt: head/hhea/maxp/hmtx/cmap(format4), unitsPerEm 1000,
  // glyph 1.. = code points 0x20..0x7e, advance 700 for letters, 300 else.
  const glyphFor = (cp) => cp - 0x20 + 1;
  const numGlyphs = 0x7e - 0x20 + 2;
  const head = Buffer.alloc(54); head.writeUInt16BE(1000, 18);
  const hhea = Buffer.alloc(36); hhea.writeUInt16BE(numGlyphs, 34);
  const maxp = Buffer.alloc(32); maxp.writeUInt16BE(numGlyphs, 4);
  const hmtx = Buffer.alloc(numGlyphs * 4);
  for (let g = 0; g < numGlyphs; g++) hmtx.writeUInt16BE(g === 0 ? 500 : 700, g * 4);
  const segCount = 2;
  const cmapSub = Buffer.alloc(16 + segCount * 8 + 2);
  cmapSub.writeUInt16BE(4, 0);
  cmapSub.writeUInt16BE(cmapSub.length, 2);
  cmapSub.writeUInt16BE(segCount * 2, 6);
  const endOff = 14, startOff = endOff + segCount * 2 + 2, deltaOff = startOff + segCount * 2, rangeOff = deltaOff + segCount * 2;
  cmapSub.writeUInt16BE(0x7e, endOff); cmapSub.writeUInt16BE(0xffff, endOff + 2);
  cmapSub.writeUInt16BE(0x20, startOff); cmapSub.writeUInt16BE(0xffff, startOff + 2);
  cmapSub.writeInt16BE(glyphFor(0x20) - 0x20, deltaOff);
  cmapSub.writeInt16BE(1, deltaOff + 2);
  cmapSub.writeUInt16BE(0, rangeOff); cmapSub.writeUInt16BE(0, rangeOff + 2);
  const cmap = Buffer.alloc(12 + cmapSub.length);
  cmap.writeUInt16BE(0, 0); cmap.writeUInt16BE(1, 2);
  cmap.writeUInt16BE(3, 4); cmap.writeUInt16BE(1, 6); cmap.writeUInt32BE(12, 8);
  cmapSub.copy(cmap, 12);
  const tables = [["cmap", cmap], ["head", head], ["hhea", hhea], ["hmtx", hmtx], ["maxp", maxp]];
  const headerLen = 12 + tables.length * 16;
  let offset = headerLen;
  const parts = [];
  const header = Buffer.alloc(headerLen);
  header.writeUInt32BE(0x00010000, 0); header.writeUInt16BE(tables.length, 4);
  tables.forEach(([name, data], i) => {
    header.write(name, 12 + i * 16, "latin1");
    header.writeUInt32BE(offset, 12 + i * 16 + 8);
    header.writeUInt32BE(data.length, 12 + i * 16 + 12);
    parts.push(data); offset += data.length;
  });
  return Buffer.concat([header, ...parts]);
}

export function makePck(entries, { version = 2 } = {}) {
  // Godot PCK v2: GDPC, pack_version, godot x.y.z, flags, file_base u64,
  // reserved[16] u32, file_count u32, then per file: path_len u32, path
  // padded to 4, offset u64, size u64, md5[16], flags u32.
  const header = Buffer.alloc(96);
  header.write("GDPC", 0, "ascii");
  header.writeUInt32LE(version, 4);
  header.writeUInt32LE(4, 8); header.writeUInt32LE(6, 12); header.writeUInt32LE(1, 16);
  header.writeUInt32LE(0, 20); // flags: not encrypted
  header.writeBigUInt64LE(0n, 24); // file_base
  const count = Buffer.alloc(4);
  count.writeUInt32LE(entries.length, 0);
  const parts = [header, count];
  let dataOffset = 96 + 4;
  for (const e of entries) dataOffset += 4 + Math.ceil(Buffer.byteLength(e.path) / 4) * 4 + 8 + 8 + 16 + 4;
  let cursor = dataOffset;
  const datas = [];
  for (const e of entries) {
    const name = Buffer.from(e.path, "utf8");
    const padded = Math.ceil(name.length / 4) * 4;
    const rec = Buffer.alloc(4 + padded + 8 + 8 + 16 + 4);
    rec.writeUInt32LE(name.length, 0);
    name.copy(rec, 4);
    rec.writeBigUInt64LE(BigInt(e.offset ?? cursor), 4 + padded);
    rec.writeBigUInt64LE(BigInt(e.size ?? e.data.length), 4 + padded + 8);
    parts.push(rec);
    datas.push(e.data);
    cursor += e.data.length;
  }
  return Buffer.concat([...parts, ...datas]);
}

export function makeRpa3(files) {
  // RPA-3.0: header line, payload, zlib-compressed pickle index at offset.
  // Index pickle built by hand (protocol 2 subset): dict str -> list of
  // (offset, length, b"") tuples, values XORed with the header key.
  const key = 0x42424242;
  let payload = Buffer.alloc(0);
  const indexEntries = [];
  for (const f of files) {
    indexEntries.push({ name: f.name, offset: payload.length, length: f.data.length });
    payload = Buffer.concat([payload, f.data]);
  }
  const headerLen = 34; // "RPA-3.0 " + 16 hex offset + " " + 8 hex key + "\n"
  const chunks = [Buffer.from("\x80\x02}q\x00", "latin1")];
  indexEntries.forEach((e, i) => {
    const name = Buffer.from(e.name, "utf8");
    const head = Buffer.alloc(5);
    head[0] = 0x58; // BINUNICODE
    head.writeUInt32LE(name.length, 1);
    chunks.push(head, name, Buffer.from(`q${String.fromCharCode(i + 1)}]q${String.fromCharCode(i + 2)}`, "latin1"));
    for (const v of [(e.offset + headerLen) ^ key, e.length ^ key]) {
      const b = Buffer.alloc(5);
      b[0] = 0x4a; // BININT
      b.writeInt32LE(v | 0, 1);
      chunks.push(b);
    }
    chunks.push(Buffer.from("C\x00\x87q" + String.fromCharCode(i + 3) + "as", "latin1"));
  });
  chunks.push(Buffer.from(".", "latin1"));
  const index = zlib.deflateSync(Buffer.concat(chunks));
  const header = `RPA-3.0 ${(headerLen + payload.length).toString(16).padStart(16, "0")} ${key.toString(16).padStart(8, "0")}\n`;
  assert.equal(header.length, headerLen);
  return Buffer.concat([Buffer.from(header, "ascii"), payload, index]);
}

export function editJson(file, fn) {
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  fn(data);
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n", "utf8");
  return data;
}

export function installMockAdb(root, body) {
  const mockBin = path.join(root, "mock-bin");
  fs.mkdirSync(mockBin, { recursive: true });
  fs.writeFileSync(path.join(mockBin, "adb"), `#!${process.execPath}\n${body}\n`, { mode: 0o755 });
  installMockAdbShim(mockBin);
  return { PATH: `${mockBin}${path.delimiter}${process.env.PATH}` };
}

export const MOCK_HEALTH_JS = `else if (args.includes("PortifyHealth")) { for (let i = 0; i < 6; i++) process.stdout.write("PortifyHealth: run=r1 frame=" + (100 + i * 60) + " draws=40 present_err=0 audio_frames=" + (48000 * (i + 1)) + " audio_peak=0.3 xrun=0 video_frames=" + (i * 30) + " frame_p99_ms=30 state=gameplay\\n"); }`;

export function mockAdbBody({ serial = "MOCKDEV11", pageSize = 16384, pkg = "id.portify.testgame", props = null, extra = "" } = {}) {
  const propDump = props ?? [
    "[ro.product.model]: [Mock Phone]",
    "[ro.build.version.sdk]: [34]",
    "[ro.product.cpu.abi]: [arm64-v8a]",
    "[ro.kernel.qemu]: []",
    "[ro.hardware]: [mockhw]",
  ].join("\\n");
  return `
const args = process.argv.slice(2).join(" ");
if (args === "devices") process.stdout.write("List of devices attached\\n${serial}\\tdevice\\n");
else if (args.includes("getconf PAGE_SIZE")) process.stdout.write("${pageSize}\\n");
else if (args.includes("shell getprop")) process.stdout.write("${propDump}\\n");
else if (args.includes("pm path")) process.stdout.write("package:/data/app/${pkg}/base.apk\\n");
else if (args.includes("dumpsys package")) process.stdout.write("versionName=120.0.6099.43\\n");
else if (args.includes("dumpsys window")) process.stdout.write("mCurrentFocus=Window{a u0 com.android.launcher3/com.android.launcher3.Launcher}\\n");
else if (args.includes("shell ps -A")) process.stdout.write("USER PID PPID VSZ RSS WCHAN ADDR S NAME\\nu0_a100 5001 100 0 0 0 0 S ${pkg}\\n");
else if (args.includes("exec-out screencap")) process.stdout.write(Buffer.alloc(2048, 7));
${extra}
${MOCK_HEALTH_JS}
`;
}

export function makePe({ imports = [], arch = 0x8664, sections = [".text", ".rdata"] } = {}) {
  // Minimal PE32+ with one import descriptor per DLL in .rdata.
  const peOff = 0x80;
  const optSize = 240;
  const secTableOff = peOff + 24 + optSize;
  const rdataRva = 0x2000;
  const rdataOff = 0x400;
  const buf = Buffer.alloc(0x800);
  buf.write("MZ", 0, "ascii");
  buf.writeUInt32LE(peOff, 60);
  buf.write("PE\0\0", peOff, "ascii");
  buf.writeUInt16LE(arch, peOff + 4);
  buf.writeUInt16LE(sections.length, peOff + 6);
  buf.writeUInt16LE(optSize, peOff + 20);
  const optOff = peOff + 24;
  buf.writeUInt16LE(0x20b, optOff);
  buf.writeUInt32LE(16, optOff + 108); // NumberOfRvaAndSizes (PE32+)
  // Data directory #1 = import table at optOff+112+8
  const importDirOff = optOff + 112 + 8;
  buf.writeUInt32LE(rdataRva, importDirOff);
  buf.writeUInt32LE((imports.length + 1) * 20, importDirOff + 4);
  sections.forEach((name, i) => {
    const sOff = secTableOff + i * 40;
    buf.write(name, sOff, "ascii");
    buf.writeUInt32LE(0x1000, sOff + 8); // VirtualSize
    buf.writeUInt32LE(i === 0 ? 0x1000 : rdataRva, sOff + 12); // VirtualAddress
    buf.writeUInt32LE(0x400, sOff + 16); // SizeOfRawData
    buf.writeUInt32LE(i === 0 ? 0x200 : rdataOff, sOff + 20); // PointerToRawData
  });
  let nameCursor = rdataOff + (imports.length + 1) * 20;
  imports.forEach((dll, i) => {
    const descOff = rdataOff + i * 20;
    const nameRva = rdataRva + (nameCursor - rdataOff);
    buf.writeUInt32LE(nameRva, descOff + 12); // Name RVA
    buf.write(dll + "\0", nameCursor, "ascii");
    nameCursor += dll.length + 1;
  });
  return buf;
}

export { assert, fs, fileURLToPath, path, os, crypto, zlib, spawnSync, overall, inspectExitInfo, encodePng, decodePng, blockGridParity, verifyLocalization, sha256Text, createLocalizationScaffold, measureEncodedBytes, extractTokens, checkPairedTagOrder, inspectElfFile, parsePortifyTraceLog, policyHash, analyzePivot, auditOfflineHtml };
