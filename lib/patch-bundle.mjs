/**
 * Patch-bundle (v3.10.1 phase 5).
 *
 * Field report: small fixes (24 KB-1.1 MB) on 0.9-1.6 GB APKs had to
 * be assembled by hand at the destination because full transfer was
 * slow. A patch bundle carries replacement entries + a manifest
 * (APK sha, old/new entry sha256+size) + a zero-dependency apply
 * script. Scope (approved default): non-native entries + indexes
 * only; .so/DEX replacement is refused, resigning happens at the
 * destination with the owner's keystore, and the bundle never
 * carries a keystore or secret. A patched APK must still pass full
 * verify + smoke-boot before any claim.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { inspectZipIndex, readZipEntryData, inspectContainerIndex, crc32 } from "./container-index.mjs";

const FORBIDDEN_ENTRY = /\.(so|dex|keystore|jks|p12|pem|key)$/i;

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}
function sha256File(file) {
  return sha256(fs.readFileSync(file));
}

function walk(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, out);
    else out.push(path.relative(base, full).replace(/\\/g, "/"));
  }
  return out;
}

const APPLY_SCRIPT = `#!/usr/bin/env node
// Portify patch-bundle apply script (zero-dependency).
// Usage: node apply.mjs <final.apk> <out.apk>
// Verifies the source APK sha against manifest.json, replaces the
// bundled entries, rewrites both ZIP indexes, and refuses native/DEX
// entries. Zipalign/resign with your own keystore afterwards, then
// run portify verify --lane headless --apk <out.apk> and a smoke-boot
// before claiming anything.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(fs.readFileSync(path.join(here, "manifest.json"), "utf8"));
const [apkPath, outPath] = process.argv.slice(2);
if (!apkPath || !outPath) { console.error("Usage: node apply.mjs <final.apk> <out.apk>"); process.exit(2); }
const apk = fs.readFileSync(apkPath);
const sha = crypto.createHash("sha256").update(apk).digest("hex");
if (sha !== manifest.apk_sha256) {
  console.error("Refusing: APK sha256 " + sha + " does not match manifest " + manifest.apk_sha256);
  process.exit(1);
}
for (const e of manifest.entries) {
  if (/\\.(so|dex|keystore|jks|p12|pem|key)$/i.test(e.name)) {
    console.error("Refusing forbidden entry " + e.name);
    process.exit(1);
  }
}
// Minimal ZIP rebuild: parse central directory, copy unchanged raw
// payloads, deflate replacements, write fresh local+central indexes.
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
let eocd = -1;
for (let i = apk.length - 22; i >= 0; i--) if (apk.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
if (eocd === -1) { console.error("Not a ZIP/APK"); process.exit(1); }
const total = apk.readUInt16LE(eocd + 10);
let pos = apk.readUInt32LE(eocd + 16);
const entries = [];
for (let i = 0; i < total; i++) {
  const method = apk.readUInt16LE(pos + 10);
  const crc = apk.readUInt32LE(pos + 16);
  const compSize = apk.readUInt32LE(pos + 20);
  const uncompSize = apk.readUInt32LE(pos + 24);
  const nameLen = apk.readUInt16LE(pos + 28);
  const extraLen = apk.readUInt16LE(pos + 30);
  const commentLen = apk.readUInt16LE(pos + 32);
  const localOff = apk.readUInt32LE(pos + 42);
  const name = apk.toString("utf8", pos + 46, pos + 46 + nameLen);
  const lhNameLen = apk.readUInt16LE(localOff + 26);
  const lhExtraLen = apk.readUInt16LE(localOff + 28);
  const dataOff = localOff + 30 + lhNameLen + lhExtraLen;
  entries.push({ name, method, crc, compSize, uncompSize, raw: apk.subarray(dataOff, dataOff + compSize) });
  pos += 46 + nameLen + extraLen + commentLen;
}
const replacements = new Map(manifest.entries.map((e) => [e.name, fs.readFileSync(path.join(here, "entries", e.name))]));
const chunks = [];
const central = [];
let offset = 0;
const seen = new Set();
for (const e of entries) {
  seen.add(e.name);
  let method = e.method, crc = e.crc, comp = e.raw, uncompSize = e.uncompSize;
  if (replacements.has(e.name)) {
    const data = replacements.get(e.name);
    method = e.method === 0 ? 0 : 8;
    comp = method === 0 ? data : zlib.deflateRawSync(data);
    crc = crc32(data);
    uncompSize = data.length;
  }
  const name = Buffer.from(e.name, "utf8");
  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(method, 8);
  lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(uncompSize, 22);
  lh.writeUInt16LE(name.length, 26);
  chunks.push(lh, name, comp);
  const ch = Buffer.alloc(46);
  ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
  ch.writeUInt16LE(method, 10); ch.writeUInt32LE(crc, 16);
  ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(uncompSize, 24);
  ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(offset, 42);
  central.push(ch, name);
  offset += 30 + name.length + comp.length;
}
for (const name of replacements.keys()) {
  if (!seen.has(name)) { console.error("Replacement entry not in APK: " + name); process.exit(1); }
}
const cd = Buffer.concat(central);
const eo = Buffer.alloc(22);
eo.writeUInt32LE(0x06054b50, 0);
eo.writeUInt16LE(entries.length, 8); eo.writeUInt16LE(entries.length, 10);
eo.writeUInt32LE(cd.length, 12); eo.writeUInt32LE(offset, 16);
fs.writeFileSync(outPath, Buffer.concat([...chunks, cd, eo]));
console.log("Patched APK written: " + outPath + " (zipalign + resign with your keystore, then portify verify + smoke-boot)");
`;

export function createPatchBundle({ apkPath, entriesDir, outDir }) {
  if (!fs.existsSync(apkPath)) throw new Error(`APK not found: ${apkPath}`);
  if (!fs.existsSync(entriesDir)) throw new Error(`entries dir not found: ${entriesDir}`);
  const zip = inspectZipIndex(apkPath);
  if (zip.errors.length) throw new Error(`source APK index is not clean: ${zip.errors[0]}`);
  const byName = new Map(zip.entries.map((e) => [e.name, e]));
  const rels = walk(entriesDir).sort();
  if (!rels.length) throw new Error("entries dir is empty; nothing to patch");
  const manifestEntries = [];
  for (const rel of rels) {
    if (FORBIDDEN_ENTRY.test(rel)) {
      throw new Error(`refusing to bundle '${rel}': native/DEX/key material is out of patch-bundle scope (resign at destination with the owner's keystore)`);
    }
    const existing = byName.get(rel);
    if (!existing) throw new Error(`entry '${rel}' does not exist in the APK; patch-bundle replaces entries, it does not add new ones`);
    const newData = fs.readFileSync(path.join(entriesDir, rel));
    const oldData = readZipEntryData(apkPath, existing);
    manifestEntries.push({
      name: rel,
      old_size: oldData.length,
      new_size: newData.length,
      old_sha256: sha256(oldData),
      new_sha256: sha256(newData),
    });
  }
  fs.mkdirSync(path.join(outDir, "entries"), { recursive: true });
  for (const rel of rels) {
    const dest = path.join(outDir, "entries", rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(entriesDir, rel), dest);
  }
  const manifest = {
    schema_version: "1.0",
    kind: "portify-patch-bundle",
    apk_sha256: sha256File(apkPath),
    apk_name: path.basename(apkPath),
    created_at: new Date().toISOString(),
    entries: manifestEntries,
    notes: "Apply with node apply.mjs <final.apk> <out.apk>, then zipalign, resign with the owner's keystore, portify verify --lane headless --apk <out.apk>, and smoke-boot before any claim.",
  };
  fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
  fs.writeFileSync(path.join(outDir, "apply.mjs"), APPLY_SCRIPT, "utf8");
  fs.writeFileSync(path.join(outDir, "README.md"),
    `# Portify patch bundle\n\n${manifest.notes}\n\nEntries: ${manifestEntries.map((e) => e.name).join(", ")}\n`, "utf8");
  return manifest;
}

/** Apply a bundle in-process (same contract as apply.mjs) and verify. */
export function applyPatchBundle({ bundleDir, apkPath, outPath }) {
  const manifest = JSON.parse(fs.readFileSync(path.join(bundleDir, "manifest.json"), "utf8"));
  const apkSha = sha256File(apkPath);
  if (apkSha !== manifest.apk_sha256) {
    throw new Error(`APK sha256 ${apkSha} does not match bundle manifest ${manifest.apk_sha256}; refusing to patch the wrong artifact`);
  }
  for (const e of manifest.entries) {
    if (FORBIDDEN_ENTRY.test(e.name)) throw new Error(`refusing forbidden entry '${e.name}'`);
  }
  const zip = inspectZipIndex(apkPath);
  if (zip.errors.length) throw new Error(`source APK index is not clean: ${zip.errors[0]}`);
  const fd = fs.openSync(apkPath, "r");
  const chunks = [];
  const central = [];
  let offset = 0;
  try {
    for (const e of zip.entries) {
      const replacement = manifest.entries.find((m) => m.name === e.name);
      let method = e.method;
      let crc = e.crc;
      let uncompSize = e.uncompSize;
      let comp;
      if (replacement) {
        const data = fs.readFileSync(path.join(bundleDir, "entries", e.name));
        if (sha256(data) !== replacement.new_sha256) throw new Error(`bundled entry '${e.name}' hash does not match manifest`);
        method = e.method === 0 ? 0 : 8;
        comp = method === 0 ? data : zlib.deflateRawSync(data);
        crc = crc32(data);
        uncompSize = data.length;
      } else {
        comp = Buffer.alloc(e.compSize);
        fs.readSync(fd, comp, 0, e.compSize, e.dataOffset);
      }
      const name = Buffer.from(e.name, "utf8");
      const lh = Buffer.alloc(30);
      lh.writeUInt32LE(0x04034b50, 0);
      lh.writeUInt16LE(20, 4);
      lh.writeUInt16LE(method, 8);
      lh.writeUInt32LE(crc, 14);
      lh.writeUInt32LE(comp.length, 18);
      lh.writeUInt32LE(uncompSize, 22);
      lh.writeUInt16LE(name.length, 26);
      chunks.push(lh, name, comp);
      const ch = Buffer.alloc(46);
      ch.writeUInt32LE(0x02014b50, 0);
      ch.writeUInt16LE(20, 4);
      ch.writeUInt16LE(20, 6);
      ch.writeUInt16LE(method, 10);
      ch.writeUInt32LE(crc, 16);
      ch.writeUInt32LE(comp.length, 20);
      ch.writeUInt32LE(uncompSize, 24);
      ch.writeUInt16LE(name.length, 28);
      ch.writeUInt32LE(offset, 42);
      central.push(ch, name);
      offset += 30 + name.length + comp.length;
    }
  } finally {
    fs.closeSync(fd);
  }
  const cd = Buffer.concat(central);
  const eo = Buffer.alloc(22);
  eo.writeUInt32LE(0x06054b50, 0);
  eo.writeUInt16LE(zip.entries.length, 8);
  eo.writeUInt16LE(zip.entries.length, 10);
  eo.writeUInt32LE(cd.length, 12);
  eo.writeUInt32LE(offset, 16);
  fs.writeFileSync(outPath, Buffer.concat([...chunks, cd, eo]));
  const verification = inspectContainerIndex(outPath);
  return { manifest, verification };
}
