/**
 * Zero-dependency font glyph-width extraction (v3.10.0 phase 3).
 *
 * Reads advance widths from a real TTF/OTF (or WOFF1) font file:
 * sfnt table directory -> head (unitsPerEm), hhea/maxp (glyph counts),
 * hmtx (advances), cmap format 4/12 (code point -> glyph).
 *
 * Honest limits: WOFF2 and TrueType Collections are not decoded; a
 * font that cannot be read returns null and callers must keep
 * estimated metrics and say so. Widths are advance widths at a given
 * pixel size; kerning/shaping are not modeled.
 */
import zlib from "node:zlib";

function tablesFromSfnt(buf) {
  if (buf.length < 12) return null;
  const tag = buf.toString("latin1", 0, 4);
  if (!["\x00\x01\x00\x00", "OTTO", "true", "typ1"].includes(tag)) return null;
  const numTables = buf.readUInt16BE(4);
  const tables = {};
  for (let i = 0; i < numTables; i++) {
    const off = 12 + i * 16;
    if (off + 16 > buf.length) return null;
    const name = buf.toString("latin1", off, off + 4);
    const tableOff = buf.readUInt32BE(off + 8);
    const length = buf.readUInt32BE(off + 12);
    if (tableOff + length > buf.length) continue;
    tables[name] = buf.subarray(tableOff, tableOff + length);
  }
  return tables;
}

function tablesFromWoff1(buf) {
  if (buf.length < 44 || buf.toString("latin1", 0, 4) !== "wOFF") return null;
  const numTables = buf.readUInt16BE(12);
  const tables = {};
  for (let i = 0; i < numTables; i++) {
    const off = 44 + i * 20;
    if (off + 20 > buf.length) return null;
    const name = buf.toString("latin1", off, off + 4);
    const tableOff = buf.readUInt32BE(off + 4);
    const compLen = buf.readUInt32BE(off + 8);
    const origLen = buf.readUInt32BE(off + 12);
    if (tableOff + compLen > buf.length) continue;
    const raw = buf.subarray(tableOff, tableOff + compLen);
    try {
      tables[name] = compLen === origLen ? Buffer.from(raw) : zlib.inflateSync(raw);
    } catch {
      continue;
    }
  }
  return tables;
}

function parseCmap(cmap) {
  if (!cmap || cmap.length < 4) return null;
  const numSubtables = cmap.readUInt16BE(2);
  let best = null;
  for (let i = 0; i < numSubtables; i++) {
    const recOff = 4 + i * 8;
    if (recOff + 8 > cmap.length) break;
    const platform = cmap.readUInt16BE(recOff);
    const offset = cmap.readUInt32BE(recOff + 4);
    if (offset + 2 > cmap.length) continue;
    const format = cmap.readUInt16BE(offset);
    const score = (format === 12 ? 4 : format === 4 ? 3 : 0) + (platform === 3 ? 2 : platform === 0 ? 1 : 0);
    if (score > 0 && (!best || score > best.score)) best = { offset, format, score };
  }
  if (!best) return null;
  const sub = cmap.subarray(best.offset);
  const map = new Map();
  if (best.format === 4) {
    const segCount = sub.readUInt16BE(6) / 2;
    const endOff = 14;
    const startOff = endOff + segCount * 2 + 2;
    const deltaOff = startOff + segCount * 2;
    const rangeOff = deltaOff + segCount * 2;
    for (let s = 0; s < segCount; s++) {
      const end = sub.readUInt16BE(endOff + s * 2);
      const start = sub.readUInt16BE(startOff + s * 2);
      const delta = sub.readInt16BE(deltaOff + s * 2);
      const range = sub.readUInt16BE(rangeOff + s * 2);
      for (let cp = start; cp <= end && cp !== 0xffff; cp++) {
        let glyph = 0;
        if (range === 0) {
          glyph = (cp + delta) & 0xffff;
        } else {
          const glyphIndexOff = rangeOff + s * 2 + range + (cp - start) * 2;
          if (glyphIndexOff + 2 <= sub.length) {
            glyph = sub.readUInt16BE(glyphIndexOff);
            if (glyph !== 0) glyph = (glyph + delta) & 0xffff;
          }
        }
        if (glyph) map.set(cp, glyph);
      }
    }
  } else if (best.format === 12) {
    const nGroups = sub.readUInt32BE(12);
    for (let g = 0; g < nGroups; g++) {
      const off = 16 + g * 12;
      if (off + 12 > sub.length) break;
      const start = sub.readUInt32BE(off);
      const end = sub.readUInt32BE(off + 4);
      const startGlyph = sub.readUInt32BE(off + 8);
      for (let cp = start; cp <= end && cp - start < 0x10000; cp++) {
        map.set(cp, startGlyph + (cp - start));
      }
    }
  }
  return map;
}

/**
 * Extract glyph advance widths (px at fontSizePx) for printable ASCII
 * and Latin-1. Returns null when the font cannot be read honestly.
 */
export function extractFontGlyphWidths(buf, fontSizePx = 28) {
  const tables = tablesFromSfnt(buf) || tablesFromWoff1(buf);
  if (!tables || !tables.head || !tables.hhea || !tables.maxp || !tables.hmtx || !tables.cmap) return null;
  const unitsPerEm = tables.head.readUInt16BE(18);
  const numGlyphs = tables.maxp.readUInt16BE(4);
  const numberOfHMetrics = tables.hhea.readUInt16BE(34);
  if (!unitsPerEm || !numGlyphs || !numberOfHMetrics) return null;
  const advances = [];
  for (let g = 0; g < numGlyphs; g++) {
    const idx = Math.min(g, numberOfHMetrics - 1);
    const off = idx * 4;
    advances.push(off + 2 <= tables.hmtx.length ? tables.hmtx.readUInt16BE(off) : 0);
  }
  const cmap = parseCmap(tables.cmap);
  if (!cmap || cmap.size === 0) return null;
  const glyphWidths = {};
  let covered = 0;
  for (let cp = 0x20; cp <= 0xff; cp++) {
    const glyph = cmap.get(cp);
    if (glyph === undefined || glyph >= numGlyphs) continue;
    const px = Math.round(((advances[glyph] * fontSizePx) / unitsPerEm) * 100) / 100;
    if (px > 0) {
      glyphWidths[String.fromCodePoint(cp)] = px;
      covered++;
    }
  }
  if (covered < 40) return null;
  const avg = Object.values(glyphWidths).reduce((a, b) => a + b, 0) / covered;
  return {
    units_per_em: unitsPerEm,
    glyph_widths: glyphWidths,
    default_glyph_px: Math.round(avg * 100) / 100,
    covered_codepoints: covered,
  };
}
