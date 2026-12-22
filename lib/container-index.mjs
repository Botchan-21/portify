/**
 * Container-index verification (v3.10.1 phase 2).
 *
 * Field report (SunsetRose Ren'Py + Yosuga Godot): both APKs passed
 * headless verify and force-closed on device because the container
 * index disagreed with the contents — Ren'Py Android does not index
 * `.rpa` archives inside the APK, and Godot's `assets.sparsepck`
 * recorded a stale size for a patched script. This module reads the
 * indexes (ZIP central directory, Godot PCK/sparsepck file table,
 * Ren'Py RPA-3.0 index) and cross-checks them against the final APK.
 *
 * Honest limits: parsers read indexes, they do not run the runtime.
 * Encrypted PCK is refused by name; unknown formats are reported,
 * never guessed. The RPA pickle index is parsed with a restricted
 * unpickler (plain data opcodes only, no globals, no execution).
 * Hash depth (approved default): structure + CRC for stored and
 * critical entries; full inflate+CRC for every entry only with deep.
 */
import fs from "node:fs";
import zlib from "node:zlib";
import { readFdSlice } from "./archive-elf.mjs";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const CRITICAL_ENTRY = /(^|\/)(AndroidManifest\.xml|resources\.arsc|classes\d*\.dex|assets\.sparsepck)$|\.(pck|sparsepck|rpy|rpyc|gd|gdc|json|cfg|ini)$/i;
const CRC_ENTRY_CAP = 256 * 1024 * 1024;

/**
 * Strict ZIP/APK index inspection: central directory must parse fully
 * (no silent truncation), local headers must agree with central
 * records, duplicates are named, offsets/sizes must stay in bounds.
 * Returns { entries, errors } — entries carry crc + dataOffset.
 */
export function inspectZipIndex(zipPath, { deep = false } = {}) {
  const errors = [];
  const entries = [];
  const fd = fs.openSync(zipPath, "r");
  try {
    const fileSize = fs.fstatSync(fd).size;
    if (fileSize < 22) return { entries, errors: ["file too small to be a ZIP/APK"] };
    const tailLen = Math.min(fileSize, 65557 + 20);
    const tail = readFdSlice(fd, fileSize - tailLen, tailLen);
    let eocdRel = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) { eocdRel = i; break; }
    }
    if (eocdRel === -1) return { entries, errors: ["ZIP End-of-Central-Directory signature not found"] };
    let totalEntries = tail.readUInt16LE(eocdRel + 10);
    let cdSize = tail.readUInt32LE(eocdRel + 12);
    let cdOffset = tail.readUInt32LE(eocdRel + 16);
    if (eocdRel >= 20 && tail.readUInt32LE(eocdRel - 20) === 0x07064b50) {
      const z64Off = Number(tail.readBigUInt64LE(eocdRel - 12));
      if (z64Off >= 0 && z64Off + 56 <= fileSize) {
        const z64 = readFdSlice(fd, z64Off, 56);
        if (z64.readUInt32LE(0) === 0x06064b50) {
          totalEntries = Number(z64.readBigUInt64LE(32));
          cdSize = Number(z64.readBigUInt64LE(40));
          cdOffset = Number(z64.readBigUInt64LE(48));
        }
      }
    }
    if (cdOffset < 0 || cdOffset + cdSize > fileSize) {
      return { entries, errors: [`corrupt ZIP central directory bounds (offset=${cdOffset}, size=${cdSize}, file=${fileSize})`] };
    }
    const cd = readFdSlice(fd, cdOffset, cdSize);
    const seen = new Map();
    let pos = 0;
    for (let i = 0; i < totalEntries; i++) {
      if (pos + 46 > cd.length || cd.readUInt32LE(pos) !== 0x02014b50) {
        errors.push(`central directory truncated at entry ${i}/${totalEntries} (index does not describe the whole archive)`);
        break;
      }
      const flags = cd.readUInt16LE(pos + 8);
      const method = cd.readUInt16LE(pos + 10);
      const crc = cd.readUInt32LE(pos + 16);
      let compSize = cd.readUInt32LE(pos + 20);
      let uncompSize = cd.readUInt32LE(pos + 24);
      const nameLen = cd.readUInt16LE(pos + 28);
      const extraLen = cd.readUInt16LE(pos + 30);
      const commentLen = cd.readUInt16LE(pos + 32);
      let localHeaderOffset = cd.readUInt32LE(pos + 42);
      const name = cd.toString("utf8", pos + 46, pos + 46 + nameLen);
      const extraEnd = pos + 46 + nameLen + extraLen;
      if ((uncompSize === 0xffffffff || compSize === 0xffffffff || localHeaderOffset === 0xffffffff) && extraEnd <= cd.length) {
        let ep = pos + 46 + nameLen;
        while (ep + 4 <= extraEnd) {
          const id = cd.readUInt16LE(ep);
          const size = cd.readUInt16LE(ep + 2);
          if (id === 0x0001 && ep + 4 + size <= extraEnd) {
            let zp = ep + 4;
            if (uncompSize === 0xffffffff && zp + 8 <= ep + 4 + size) { uncompSize = Number(cd.readBigUInt64LE(zp)); zp += 8; }
            if (compSize === 0xffffffff && zp + 8 <= ep + 4 + size) { compSize = Number(cd.readBigUInt64LE(zp)); zp += 8; }
            if (localHeaderOffset === 0xffffffff && zp + 8 <= ep + 4 + size) { localHeaderOffset = Number(cd.readBigUInt64LE(zp)); zp += 8; }
            break;
          }
          ep += 4 + size;
        }
      }
      pos += 46 + nameLen + extraLen + commentLen;

      if (seen.has(name)) errors.push(`duplicate ZIP entry '${name}' (runtime picks one unpredictably)`);
      seen.set(name, true);

      let dataOffset = -1;
      if (localHeaderOffset < 0 || localHeaderOffset + 30 > fileSize) {
        errors.push(`entry '${name}': local header offset ${localHeaderOffset} outside file (${fileSize})`);
      } else {
        const lh = readFdSlice(fd, localHeaderOffset, 30);
        if (lh.length !== 30 || lh.readUInt32LE(0) !== 0x04034b50) {
          errors.push(`entry '${name}': no local header signature at offset ${localHeaderOffset}`);
        } else {
          const lhNameLen = lh.readUInt16LE(26);
          const lhExtraLen = lh.readUInt16LE(28);
          const lhName = readFdSlice(fd, localHeaderOffset + 30, lhNameLen).toString("utf8");
          if (lhName !== name) errors.push(`entry '${name}': local header name '${lhName}' disagrees with central directory`);
          if (lh.readUInt16LE(8) !== method) errors.push(`entry '${name}': local method ${lh.readUInt16LE(8)} != central method ${method}`);
          // Bit 3 = data descriptor: local crc/sizes may legally be zero.
          if (!(flags & 0x08)) {
            if (lh.readUInt32LE(14) !== crc) errors.push(`entry '${name}': local CRC disagrees with central directory`);
            if (lh.readUInt32LE(18) !== compSize && compSize !== 0xffffffff) errors.push(`entry '${name}': local compressed size disagrees with central directory`);
            if (lh.readUInt32LE(22) !== uncompSize && uncompSize !== 0xffffffff) errors.push(`entry '${name}': local size disagrees with central directory`);
          }
          dataOffset = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
          if (dataOffset + compSize > fileSize) {
            errors.push(`entry '${name}': payload [${dataOffset}, ${dataOffset + compSize}) exceeds file size ${fileSize}`);
          }
        }
      }
      entries.push({ name, flags, method, crc, compSize, uncompSize, localHeaderOffset, dataOffset });
    }
    if (entries.length !== totalEntries && !errors.some((e) => e.includes("truncated"))) {
      errors.push(`central directory lists ${totalEntries} entries but only ${entries.length} parsed`);
    }

    // CRC verification: stored + critical by default, everything deep.
    for (const e of entries) {
      if (e.name.endsWith("/") || e.dataOffset < 0) continue;
      const want = deep || e.method === 0 || CRITICAL_ENTRY.test(e.name);
      if (!want) continue;
      if (e.uncompSize > CRC_ENTRY_CAP) {
        if (deep) errors.push(`entry '${e.name}': ${e.uncompSize} bytes exceeds CRC verification cap`);
        continue;
      }
      try {
        const data = readZipEntryDataFd(fd, e);
        if (data.length !== e.uncompSize) {
          errors.push(`entry '${e.name}': inflated size ${data.length} != index size ${e.uncompSize}`);
        } else if (crc32(data) !== e.crc) {
          errors.push(`entry '${e.name}': CRC mismatch (contents do not match the index)`);
        }
      } catch (err) {
        errors.push(`entry '${e.name}': cannot inflate payload (${err.message})`);
      }
    }
    return { entries, errors };
  } finally {
    fs.closeSync(fd);
  }
}

function readZipEntryDataFd(fd, entry) {
  const raw = readFdSlice(fd, entry.dataOffset, entry.compSize);
  if (entry.method === 0) return raw;
  if (entry.method === 8) return zlib.inflateRawSync(raw, { maxOutputLength: Math.max(entry.uncompSize, 1) + 1024 });
  throw new Error(`unsupported ZIP method ${entry.method}`);
}

/** Read one entry's uncompressed bytes from a ZIP/APK (bounded). */
export function readZipEntryData(zipPath, entry, cap = CRC_ENTRY_CAP) {
  if (entry.uncompSize > cap) throw new Error(`entry '${entry.name}' exceeds read cap (${entry.uncompSize} > ${cap})`);
  const fd = fs.openSync(zipPath, "r");
  try {
    return readZipEntryDataFd(fd, entry);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Parse a Godot PCK / sparsepck file table. Supports pack v1 (Godot 3)
 * and v2-v4 (Godot 4) header layouts; encrypted packs are refused.
 * Returns { ok, version, encrypted, files: [{path, offset, size}], error }.
 */
export function parsePckIndex(buf) {
  if (!buf || buf.length < 100 || buf.toString("ascii", 0, 4) !== "GDPC") {
    return { ok: false, error: "not a Godot PCK (missing GDPC magic)" };
  }
  const version = buf.readUInt32LE(4);
  const flags = version >= 2 ? buf.readUInt32LE(20) : 0;
  if (flags & 1) return { ok: false, version, encrypted: true, error: "PCK encryption flag set (BLOCKED_PROVEN without developer permission)" };
  // v1: header 4+4+12 + reserved[16]*4 = 84, then file_count.
  // v2+: + flags + file_base u64 + reserved[16]*4 = 96, then file_count.
  const countAt = version >= 2 ? 96 : 84;
  if (buf.length < countAt + 4) return { ok: false, version, error: "PCK header truncated" };
  const fileBase = version >= 2 ? Number(buf.readBigUInt64LE(24)) : 0;
  const count = buf.readUInt32LE(countAt);
  if (count > 10_000_000) return { ok: false, version, error: `implausible PCK file count ${count}` };
  const files = [];
  let pos = countAt + 4;
  for (let i = 0; i < count; i++) {
    if (pos + 4 > buf.length) return { ok: false, version, error: `PCK file table truncated at entry ${i}/${count}` };
    const pathLen = buf.readUInt32LE(pos);
    pos += 4;
    const padded = Math.ceil(pathLen / 4) * 4;
    if (pathLen > 8192 || pos + padded + 16 + 16 > buf.length) {
      return { ok: false, version, error: `PCK file table entry ${i} out of bounds (path_len=${pathLen})` };
    }
    const p = buf.toString("utf8", pos, pos + pathLen).replace(/\0.*$/, "");
    pos += padded;
    const offset = Number(buf.readBigUInt64LE(pos));
    const size = Number(buf.readBigUInt64LE(pos + 8));
    pos += 16 + 16; // offset+size, md5
    if (version >= 2) pos += 4; // per-file flags
    files.push({ path: p, offset: fileBase + offset, size });
  }
  return { ok: true, version, encrypted: false, files };
}

/** Restricted pickle unpickler: plain data only, no globals/execution. */
function unpickleRestricted(buf) {
  let pos = 0;
  const stack = [];
  const memo = new Map();
  const readLine = () => {
    const end = buf.indexOf(0x0a, pos);
    if (end === -1) throw new Error("unterminated pickle line");
    const line = buf.toString("latin1", pos, end);
    pos = end + 1;
    return line;
  };
  while (pos < buf.length) {
    const op = buf[pos++];
    switch (op) {
      case 0x80: pos++; break; // PROTO
      case 0x95: pos += 8; break; // FRAME
      case 0x2e: return stack.pop(); // STOP
      case 0x7d: stack.push({}); break; // EMPTY_DICT
      case 0x5d: stack.push([]); break; // EMPTY_LIST
      case 0x29: stack.push([]); break; // EMPTY_TUPLE (as list)
      case 0x4e: stack.push(null); break; // NONE
      case 0x88: stack.push(true); break;
      case 0x89: stack.push(false); break;
      case 0x4b: stack.push(buf[pos++]); break; // BININT1
      case 0x4d: stack.push(buf.readUInt16LE(pos)); pos += 2; break; // BININT2
      case 0x4a: stack.push(buf.readInt32LE(pos)); pos += 4; break; // BININT
      case 0x49: stack.push(parseInt(readLine(), 10)); break; // INT
      case 0x4c: stack.push(Number(readLine().replace(/L$/, ""))); break; // LONG
      case 0x8a: { const n = buf[pos++]; let v = 0; for (let i = n - 1; i >= 0; i--) v = v * 256 + buf[pos + i]; pos += n; stack.push(v); break; } // LONG1
      case 0x58: { const n = buf.readUInt32LE(pos); pos += 4; stack.push(buf.toString("utf8", pos, pos + n)); pos += n; break; } // BINUNICODE
      case 0x8c: { const n = buf[pos++]; stack.push(buf.toString("utf8", pos, pos + n)); pos += n; break; } // SHORT_BINUNICODE
      case 0x43: { const n = buf[pos++]; stack.push(buf.subarray(pos, pos + n)); pos += n; break; } // SHORT_BINBYTES
      case 0x42: { const n = buf.readUInt32LE(pos); pos += 4; stack.push(buf.subarray(pos, pos + n)); pos += n; break; } // BINBYTES
      case 0x54: { const n = buf.readInt32LE(pos); pos += 4; stack.push(buf.toString("latin1", pos, pos + n)); pos += n; break; } // BINSTRING
      case 0x55: { const n = buf[pos++]; stack.push(buf.toString("latin1", pos, pos + n)); pos += n; break; } // SHORT_BINSTRING
      case 0x71: memo.set(buf[pos++], stack[stack.length - 1]); break; // BINPUT
      case 0x72: memo.set(buf.readUInt32LE(pos), stack[stack.length - 1]); pos += 4; break; // LONG_BINPUT
      case 0x94: memo.set(memo.size, stack[stack.length - 1]); break; // MEMOIZE
      case 0x68: stack.push(memo.get(buf[pos++])); break; // BINGET
      case 0x6a: stack.push(memo.get(buf.readUInt32LE(pos))); pos += 4; break; // LONG_BINGET
      case 0x61: { const v = stack.pop(); stack[stack.length - 1].push(v); break; } // APPEND
      case 0x65: { // APPENDS
        const items = [];
        let v;
        while (stack.length && (v = stack.pop()) !== MARK) items.unshift(v);
        stack[stack.length - 1].push(...items);
        break;
      }
      case 0x28: stack.push(MARK); break; // MARK
      case 0x73: { const v = stack.pop(); const k = stack.pop(); stack[stack.length - 1][k] = v; break; } // SETITEM
      case 0x75: { // SETITEMS
        const items = [];
        let v;
        while (stack.length && (v = stack.pop()) !== MARK) items.unshift(v);
        const dict = stack[stack.length - 1];
        for (let i = 0; i + 1 < items.length; i += 2) dict[items[i]] = items[i + 1];
        break;
      }
      case 0x85: stack.push([stack.pop()]); break; // TUPLE1
      case 0x86: { const b = stack.pop(); const a = stack.pop(); stack.push([a, b]); break; } // TUPLE2
      case 0x87: { const c = stack.pop(); const b = stack.pop(); const a = stack.pop(); stack.push([a, b, c]); break; } // TUPLE3
      case 0x74: { // TUPLE
        const items = [];
        let v;
        while (stack.length && (v = stack.pop()) !== MARK) items.unshift(v);
        stack.push(items);
        break;
      }
      case 0x6c: { // LIST
        const items = [];
        let v;
        while (stack.length && (v = stack.pop()) !== MARK) items.unshift(v);
        stack.push(items);
        break;
      }
      case 0x30: stack.pop(); break; // POP
      case 0x63: { // GLOBAL: only the bytes constructor Ren'Py indexes use
        const mod = readLine();
        const name = readLine();
        if (!((mod === "__builtin__" || mod === "builtins") && name === "bytes")) {
          throw new Error(`pickle global ${mod}.${name} refused (index is data, never code)`);
        }
        stack.push(BYTES_CTOR);
        break;
      }
      case 0x52: { // REDUCE: only bytes(...)
        const args = stack.pop();
        const fn = stack.pop();
        if (fn !== BYTES_CTOR) throw new Error("pickle REDUCE refused (index is data, never code)");
        stack.push(Buffer.from(Array.isArray(args) && args.length ? String(args[0]) : "", "latin1"));
        break;
      }
      default:
        throw new Error(`unsupported pickle opcode 0x${op.toString(16)} (index refused, not executed)`);
    }
  }
  throw new Error("pickle index ended without STOP");
}
const MARK = Symbol("pickle-mark");
const BYTES_CTOR = Symbol("pickle-bytes");

/**
 * Parse a Ren'Py RPA-3.0 index. Returns { ok, files: [{path, offset,
 * size}], error }. Offsets/sizes are de-XORed with the header key.
 */
export function parseRpaIndex(buf) {
  if (!buf || buf.length < 16) return { ok: false, error: "file too small to be an RPA archive" };
  const nl = buf.indexOf(0x0a);
  const header = buf.toString("ascii", 0, nl === -1 ? 64 : nl);
  const m = header.match(/^RPA-3\.0 ([0-9a-fA-F]+) ([0-9a-fA-F]+)/);
  if (!m) {
    return { ok: false, error: `unsupported RPA header '${header.slice(0, 32)}' (only RPA-3.0 index parsing is supported)` };
  }
  const indexOffset = parseInt(m[1], 16);
  const key = parseInt(m[2], 16);
  if (indexOffset <= 0 || indexOffset >= buf.length) {
    return { ok: false, error: `RPA index offset ${indexOffset} outside file (${buf.length})` };
  }
  let index;
  try {
    index = unpickleRestricted(zlib.inflateSync(buf.subarray(indexOffset)));
  } catch (e) {
    return { ok: false, error: `RPA index unreadable: ${e.message}` };
  }
  if (!index || typeof index !== "object" || Array.isArray(index)) {
    return { ok: false, error: "RPA index is not a name->segments mapping" };
  }
  const files = [];
  for (const [name, segments] of Object.entries(index)) {
    if (!Array.isArray(segments)) continue;
    for (const seg of segments) {
      if (!Array.isArray(seg) || seg.length < 2) continue;
      files.push({ path: name, offset: (seg[0] ^ key) >>> 0, size: (seg[1] ^ key) >>> 0 });
    }
  }
  return { ok: true, files };
}

function normalizeGodotPath(p) {
  return String(p || "").replace(/^res:\/\//, "").replace(/^\.\//, "").replace(/^\/+/, "");
}

/**
 * Full container-index audit of a final APK.
 * @returns {{status:"pass"|"fail", errors:string[], repair_hint?:string,
 *   entries:object[], summary:string}}
 */
export function inspectContainerIndex(apkPath, { plan = null, deep = false } = {}) {
  const errors = [];
  let zip;
  try {
    zip = inspectZipIndex(apkPath, { deep });
  } catch (e) {
    return { status: "fail", errors: [`cannot read APK index: ${e.message}`], entries: [], summary: "APK index unreadable" };
  }
  errors.push(...zip.errors);
  const byName = new Map(zip.entries.map((e) => [e.name, e]));

  // Ren'Py rule (field report): Android does not index .rpa inside the
  // APK; game files must ship loose. Explicit declaration with a reason
  // in port-plan packaging.container_index.renpy_rpa_reason overrides.
  const rpaReason = String(plan?.packaging?.container_index?.renpy_rpa_reason || "").trim();
  const rpaEntries = zip.entries.filter((e) => /\.rpa$/i.test(e.name));
  for (const e of rpaEntries) {
    if (!rpaReason) {
      errors.push(`Ren'Py archive '${e.name}' inside APK: Android does not index .rpa in the APK, the runtime will not find its contents`);
    } else {
      try {
        const parsed = parseRpaIndex(readZipEntryData(apkPath, e));
        if (!parsed.ok) errors.push(`Ren'Py archive '${e.name}': ${parsed.error}`);
        else {
          for (const f of parsed.files) {
            if (f.offset + f.size > e.uncompSize) {
              errors.push(`Ren'Py archive '${e.name}': index entry '${f.path}' [${f.offset}, ${f.offset + f.size}) exceeds archive size ${e.uncompSize}`);
            }
          }
        }
      } catch (err) {
        errors.push(`Ren'Py archive '${e.name}': ${err.message}`);
      }
    }
  }

  // Godot PCK / sparsepck: index must agree with the final APK.
  for (const e of zip.entries) {
    if (!/\.(sparsepck|pck)$/i.test(e.name)) continue;
    const isSparse = /\.sparsepck$/i.test(e.name) || /(^|\/)assets\.sparsepck$/i.test(e.name);
    let parsed;
    try {
      parsed = parsePckIndex(readZipEntryData(apkPath, e));
    } catch (err) {
      errors.push(`Godot pack '${e.name}': ${err.message}`);
      continue;
    }
    if (!parsed.ok) {
      errors.push(`Godot pack '${e.name}': ${parsed.error}`);
      continue;
    }
    for (const f of parsed.files) {
      if (isSparse) {
        const rel = normalizeGodotPath(f.path);
        const candidates = [rel, `assets/${rel}`, `assets/.godot/imported/${rel.split("/").pop()}`];
        const hit = candidates.map((c) => byName.get(c)).find(Boolean);
        if (!hit) {
          errors.push(`sparsepck '${e.name}' indexes '${f.path}' but no matching entry exists in the APK (runtime will not find it)`);
        } else if (hit.uncompSize !== f.size) {
          errors.push(`sparsepck '${e.name}' index size for '${f.path}' is ${f.size} but APK entry '${hit.name}' is ${hit.uncompSize} bytes (stale index after patching; regenerate the sparsepck)`);
        }
      } else if (f.offset + f.size > e.uncompSize) {
        errors.push(`Godot pack '${e.name}': index entry '${f.path}' [${f.offset}, ${f.offset + f.size}) exceeds pack size ${e.uncompSize}`);
      }
    }
  }

  const summary = errors.length
    ? `${errors.length} container-index problem(s): ${errors.slice(0, 5).join("; ")}${errors.length > 5 ? ` (+${errors.length - 5} more)` : ""}`
    : `container index consistent: ${zip.entries.length} ZIP entries, local/central agree, CRC verified for stored+critical${deep ? " (deep: all entries)" : ""}, no stale engine index`;
  return {
    status: errors.length ? "fail" : "pass",
    errors,
    entries: zip.entries,
    summary,
    ...(errors.length
      ? { repair_hint: "Ship Ren'Py game files loose (noarchive) instead of .rpa inside the APK; regenerate Godot sparsepck after any script patch; rebuild the APK so every index describes the final contents." }
      : {}),
  };
}
