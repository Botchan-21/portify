/**
 * portify 3-Pass Localization Engine & Deterministic Validator (v1.0.0)
 * Zero external dependencies.
 *
 * v1.0.0 upgrades:
 * - Multi-encoding byte budget calculation (`utf-8`, `utf-16le`/`utf-16be`, `cp932`/`shift-jis`, `gbk`, `euc-kr`, `latin1`)
 *   with `\n` escape normalization and optional `null_terminated` byte accounting.
 * - Positional printf (`%1$s`, `%2$04d`), hex/quoted rich-text tags (`<color=#ff0000>`, `[font="main"]`),
 *   and RPG Maker control codes (`\V[1]`, `\N[1]`, `\C[2]`, `\.`, `\|`, `\!`).
 * - Complete East Asian / Hangul / Fullwidth glyph pixel-width range detection.
 */

import crypto from "node:crypto";

export function sha256Text(s) {
  return crypto.createHash("sha256").update(String(s ?? ""), "utf8").digest("hex");
}

/**
 * Extract control tokens:
 * - `{var}` placeholders
 * - Standard & positional printf (`%s`, `%04d`, `%1$s`, `%2$.1f`, `%%`)
 * - RPG Maker escape codes (`\V[12]`, `\N[1]`, `\P[1]`, `\C[2]`, `\I[10]`, `\G`, `\.`, `\|`, `\!`, `\^`)
 * - Literal `\n` newline token
 * - Rich-text / BBCode tags (`<color=#ff0000>`, `</color>`, `<font size="14">`, `[b]`, `[/b]`, `[color=#fff]`)
 */
export function extractTokens(text) {
  const s = String(text ?? "");
  const re =
    /(\{[a-zA-Z0-9_.:-]+\}|%(?:\d+\$)?[-+0 #]*\d*(?:\.\d+)?[sdifuxX%]|\\[VNPCIvnpci]\[\d+\]|\\[G.|!^n]|<\/?[a-zA-Z][a-zA-Z0-9_-]*(?:\s+[^>]*)?(?:=[^>]*)?>|\[\/?[a-zA-Z][a-zA-Z0-9_-]*(?:=[^\]]*)?\])/g;
  return s.match(re) || [];
}

/**
 * Normalize positional printf specifiers (`%1$s` -> `%s`, `%2$04d` -> `%04d`) so SOV -> SVO word-order
 * translations using positional arguments match source format types cleanly.
 */
function normalizeTokenKey(tok) {
  if (tok.startsWith("%") && tok !== "%%") {
    return tok.replace(/^%\d+\$/, "%");
  }
  return tok;
}

/**
 * Validate paired XML/BBCode-like tags (<tag...>...</tag> and [tag...]...[/tag]) for balanced nesting.
 *
 * RPG Maker control codes are stripped first and BBCode tag names must
 * start with a letter: `\c[14]` is a color code, not an unclosed tag
 * named `14` (the 3.9.0 false positive found by a real MV port).
 */
export function checkPairedTagOrder(text) {
  const stack = [];
  const stripped = String(text ?? "")
    .replace(/\\[VNPCIvnpci]\[\d+\]/g, "")
    .replace(/\\[G.|!^]/g, "");
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9_-]*)(?:\s+[^>]*)?(?:=[^>]*)?>|\[(\/?)([a-zA-Z][a-zA-Z0-9_-]*)(?:=[^\]]*)?\]/g;
  let m;
  while ((m = re.exec(stripped)) !== null) {
    const rawMatch = m[0];
    if (rawMatch.endsWith("/>")) continue; // Self-closing XML tag
    const isClose = Boolean(m[1] || m[3]);
    const tagName = (m[2] || m[4] || "").toLowerCase();
    if (!isClose) {
      stack.push(tagName);
    } else {
      if (stack.length === 0 || stack[stack.length - 1] !== tagName) {
        return { ok: false, error: `Mismatched or out-of-order closing tag '${tagName}'` };
      }
      stack.pop();
    }
  }
  if (stack.length > 0) {
    return { ok: false, error: `Unclosed tag(s): ${stack.join(", ")}` };
  }
  return { ok: true };
}

function isEastAsianWide(cp) {
  return (
    (cp >= 0x1100 && cp <= 0x115f) || // Hangul Jamo
    (cp >= 0x2e80 && cp <= 0xa4cf) || // CJK Radicals, Symbols, Hiragana, Katakana, Ext-A, Unified, Yi
    (cp >= 0xac00 && cp <= 0xd7a3) || // Hangul Syllables
    (cp >= 0xf900 && cp <= 0xfaff) || // CJK Compatibility Ideographs
    (cp >= 0xfe10 && cp <= 0xfe6f) || // Vertical/Compatibility Forms
    (cp >= 0xff01 && cp <= 0xff60) || // Fullwidth ASCII variants
    (cp >= 0xffe0 && cp <= 0xffe6) || // Fullwidth symbol variants
    (cp >= 0x20000 && cp <= 0x2fffd)  // CJK Extensions B–F
  );
}

/**
 * Compute binary byte length in the declared `target_encoding` (after unescaping literal `\n` to 0x0A).
 */
export function measureEncodedBytes(text, encoding = "utf-8", nullTerminated = false) {
  const normalized = String(text ?? "").replace(/\\n/g, "\n");
  const enc = String(encoding || "utf-8").toLowerCase().replace(/_/g, "-");

  if (enc === "utf-16le" || enc === "utf-16be" || enc === "utf-16" || enc === "utf16le") {
    // JS string `.length` is exact UTF-16 code units (2 bytes per code unit)
    return normalized.length * 2 + (nullTerminated ? 2 : 0);
  }
  if (enc === "ascii" || enc === "latin1" || enc === "iso-8859-1" || enc === "cp1252") {
    return [...normalized].length + (nullTerminated ? 1 : 0);
  }
  if (enc === "shift-jis" || enc === "shiftjis" || enc === "sjis" || enc === "cp932" || enc === "gbk" || enc === "euc-kr") {
    let bytes = 0;
    for (const ch of normalized) {
      const cp = ch.codePointAt(0);
      // ASCII (0x00..0x7F) and Halfwidth Katakana (0xFF61..0xFF9F in SJIS/CP932) occupy 1 byte; DBCS occupies 2 bytes
      if (cp <= 0x7f || ((enc.includes("jis") || enc === "cp932") && cp >= 0xff61 && cp <= 0xff9f)) {
        bytes += 1;
      } else {
        bytes += 2;
      }
    }
    return bytes + (nullTerminated ? 1 : 0);
  }
  // Default: UTF-8
  return Buffer.byteLength(normalized, "utf8") + (nullTerminated ? 1 : 0);
}

/**
 * Measure pixel width of a single rendered line using font glyph width table.
 * Strips markup tags & RPG Maker formatting codes before measuring, and substitutes
 * player-name placeholders (`{player_name}`, `\N[1]`) with `longestPlayerName`.
 */
export function measureLinePixels(line, fontDef = {}, longestPlayerName = "Alexandros") {
  const rendered = String(line ?? "")
    .replace(/\{player_name\}/gi, longestPlayerName)
    .replace(/\\[NPnp]\[\d+\]/g, longestPlayerName)
    .replace(/\\[VCIvci]\[\d+\]/g, "")
    .replace(/\\[G.|!^]/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\[[^\]]+\]/g, "");
  const defaultW = fontDef.default_glyph_px ?? 10;
  const wideW = fontDef.cjk_glyph_px ?? Math.round(defaultW * 1.8);
  const widths = fontDef.glyph_widths || {};

  let px = 0;
  for (const ch of rendered) {
    if (widths[ch] !== undefined) {
      px += widths[ch];
    } else {
      const cp = ch.codePointAt(0);
      px += isEastAsianWide(cp) ? wideW : defaultW;
    }
  }
  return px;
}

/**
 * Create a starter localization.json scaffold.
 */
export function createLocalizationScaffold(gameId, fromLang = "ja", toLang = "en") {
  const sampleSrc = "{player_name}、大丈夫？\\n";
  const sampleTgt = "{player_name}, are you okay?\\n";
  return {
    schema_version: "1.2",
    game_id: gameId,
    source_lang: fromLang,
    target_lang: toLang,
    target_encoding: "utf-8",
    longest_player_name: "Alexandros",
    pass3_mode: "pass3_layout_lqa",
    fonts: {
      main: {
        default_glyph_px: 10,
        cjk_glyph_px: 18,
        glyph_widths: { " ": 5, i: 5, l: 5, ".": 5, ",": 5, "!": 5, "?": 9, W: 14, M: 14 },
        allowed_charset_regex: "^[\\x20-\\x7E\\u00A0-\\u024F\\u2014\\u2018\\u2019\\u201C\\u201D\\u2026\\n]+$",
      },
    },
    glossary: [{ source: "大丈夫", target: "okay", notes: "Context-dependent; sample entry" }],
    character_voices: [{ speaker: "rin", register: "casual", notes: "Warm, direct, uses contractions" }],
    human_signoff: {
      approved: false,
      reviewer: "",
      date: "",
      notes: "Deterministic validation cannot judge prose naturalness; human signoff is required.",
    },
    coverage: { detected_total: 1, not_applicable: [] },
    chunks: [],
    text_images: [],
    entries: [
      {
        id: "ch01.scene01.0001",
        speaker: "rin",
        source: sampleSrc,
        target: sampleTgt,
        tokens: ["{player_name}", "\\n"],
        box: { width_px: 440, max_lines: 3, font: "main" },
        max_bytes: null,
        source_sha256: sha256Text(sampleSrc),
        target_sha256: sha256Text(sampleTgt),
        // The scaffold must not teach checkbox fraud: nothing is done
        // until a real pass runs in its own context (v3.10.0).
        status: { pass1: "pending", pass2: "pending", pass3: "pending" },
      },
    ],
  };
}

/**
 * Run all 8 deterministic validation rules on a localization.json object.
 */
export function verifyLocalization(loc) {
  const errors = [];
  const warnings = [];
  const entries = loc.entries || [];
  const fonts = loc.fonts || {};
  const glossary = loc.glossary || [];
  const longestName = loc.longest_player_name || "Alexandros";
  const targetEncoding = loc.target_encoding || "utf-8";

  if (entries.length === 0 && !(loc.chunks || []).length) {
    errors.push({ id: "*", rule: "non-empty", message: "localization.json contains 0 entries and 0 chunks" });
  }

  for (const e of entries) {
    const id = e.id || "<missing-id>";
    const src = String(e.source ?? "");
    const tgt = String(e.target ?? "");

    // Rule 6: No empty or untranslated strings
    if (!tgt.trim()) {
      errors.push({ id, rule: "empty-target", message: `Entry '${id}' has empty target translation` });
      continue;
    }
    if (tgt.trim() === src.trim() && loc.source_lang !== loc.target_lang) {
      errors.push({ id, rule: "untranslated", message: `Entry '${id}' target is identical to source (untranslated)` });
    }

    // Rule 1: Token multiset equality (positional printf normalized) + paired tag ordering
    const expectedTokens = Array.isArray(e.tokens) && e.tokens.length ? [...e.tokens] : extractTokens(src);
    const actualTokens = extractTokens(tgt);
    const countMap = (arr) => {
      const m = new Map();
      for (const x of arr) {
        const k = normalizeTokenKey(x);
        m.set(k, (m.get(k) || 0) + 1);
      }
      return m;
    };
    const expMap = countMap(expectedTokens);
    const actMap = countMap(actualTokens);
    const allTokKeys = new Set([...expMap.keys(), ...actMap.keys()]);
    for (const k of allTokKeys) {
      if ((expMap.get(k) || 0) !== (actMap.get(k) || 0)) {
        errors.push({
          id,
          rule: "token-multiset",
          message: `Entry '${id}' token '${k}' count mismatch: expected ${expMap.get(k) || 0}, got ${actMap.get(k) || 0}`,
        });
      }
    }
    const tagOrder = checkPairedTagOrder(tgt);
    if (!tagOrder.ok) {
      errors.push({ id, rule: "paired-tag-order", message: `Entry '${id}' ${tagOrder.error}` });
    }

    // Rule 2: Encoding & font glyph coverage
    const fontName = e.box?.font || "main";
    const fontDef = fonts[fontName] || {};
    if (fontDef.allowed_charset_regex) {
      const stripped = tgt
        .replace(/\\n/g, "\n")
        .replace(/\\[VNPCIvnpci]\[\d+\]/g, "")
        .replace(/\\[G.|!^]/g, "")
        .replace(/\{[^}]+\}/g, "")
        .replace(/<[^>]+>/g, "")
        .replace(/\[[^\]]+\]/g, "");
      const re = new RegExp(fontDef.allowed_charset_regex);
      if (stripped.length > 0 && !re.test(stripped)) {
        errors.push({
          id,
          rule: "glyph-coverage",
          message: `Entry '${id}' contains character(s) outside font '${fontName}' allowed_charset_regex`,
        });
      }
    }

    // Rule 3: Pixel width & max_lines (substituting longest_player_name)
    if (e.box && e.box.width_px) {
      const lines = tgt.replace(/\\n/g, "\n").split("\n");
      const visibleLines = lines.length > 1 && lines[lines.length - 1] === "" ? lines.slice(0, -1) : lines;
      if (e.box.max_lines && visibleLines.length > e.box.max_lines) {
        errors.push({
          id,
          rule: "max-lines",
          message: `Entry '${id}' has ${visibleLines.length} lines, exceeding box.max_lines=${e.box.max_lines}`,
        });
      }
      for (let li = 0; li < visibleLines.length; li++) {
        const px = measureLinePixels(visibleLines[li], fontDef, longestName);
        if (px > e.box.width_px) {
          errors.push({
            id,
            rule: "pixel-overflow",
            message: `Entry '${id}' line ${li + 1} width ${px}px exceeds box.width_px=${e.box.width_px}px (with longest_player_name='${longestName}')`,
          });
        }
      }
    }

    // Rule 4: max_bytes limit in declared target_encoding (`utf-8`, `utf-16le`, `cp932`, etc.)
    if (e.max_bytes !== null && e.max_bytes !== undefined) {
      const entryEncoding = e.encoding || targetEncoding;
      const byteLen = measureEncodedBytes(tgt, entryEncoding, Boolean(e.null_terminated));
      if (byteLen > e.max_bytes) {
        errors.push({
          id,
          rule: "max-bytes",
          message: `Entry '${id}' encoded byte length ${byteLen} (${entryEncoding}) exceeds max_bytes=${e.max_bytes}`,
        });
      }
    }

    // Rule 5: Glossary consistency
    for (const g of glossary) {
      if (g.source && src.includes(g.source)) {
        const targetLower = tgt.toLowerCase();
        const terms = Array.isArray(g.target) ? g.target : [g.target];
        if (!terms.some((t) => targetLower.includes(String(t).toLowerCase()))) {
          errors.push({
            id,
            rule: "glossary",
            message: `Entry '${id}' source contains glossary term '${g.source}' but target omits approved translation '${terms.join("' / '")}'`,
          });
        }
      }
    }

    // Rule 7: source_sha256 staleness
    if (e.source_sha256 && e.source_sha256 !== sha256Text(src)) {
      errors.push({
        id,
        rule: "source-stale",
        message: `Entry '${id}' is STALE: source_sha256 does not match current source text`,
      });
    }

    // Rule 8: target_sha256 binding per pass (edit after pass3 invalidates pass3)
    const curTargetHash = sha256Text(tgt);
    if (e.target_sha256 && e.target_sha256 !== curTargetHash) {
      errors.push({
        id,
        rule: "pass-stale",
        message: `Entry '${id}' target was edited after pass signoff (target_sha256 mismatch) — re-run Pass 2/3 and update target_sha256`,
      });
    }
    if (e.status) {
      if (e.status.pass1 !== "done" || e.status.pass2 !== "done" || e.status.pass3 !== "done") {
        warnings.push({
          id,
          rule: "incomplete-passes",
          message: `Entry '${id}' passes not all done (p1=${e.status.pass1}, p2=${e.status.pass2}, p3=${e.status.pass3})`,
        });
      }
    }
  }

  if (loc.pass3_mode !== "in_game_playtest") {
    warnings.push({
      id: "*",
      rule: "pass3-mode",
      message: `pass3_mode is '${loc.pass3_mode || "pass3_layout_lqa"}' (box simulation only — capture running in-game screenshots for true playtest LQA)`,
    });
  }
  if (!loc.human_signoff?.approved) {
    warnings.push({
      id: "*",
      rule: "human-signoff",
      message: "human_signoff.approved is false — deterministic validation cannot judge prose quality or emotional tone",
    });
  }

  return {
    total_entries: entries.length,
    errors,
    warnings,
    disclaimer:
      "Deterministic validator checks structural, font, pixel-width, encoded byte-limit, glossary, and hash integrity only; it cannot judge prose naturalness or literary quality.",
  };
}
