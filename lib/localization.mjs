/**
 * portify 3-Pass Localization Engine & Deterministic Validator (v0.6.0)
 * Zero external dependencies.
 *
 * Enforces all 8 deterministic rules:
 *   1. Token multiset matches source + paired tag ordering preserved
 *   2. Encoding & font glyph coverage
 *   3. Pixel width & max_lines fit (substituting longest_player_name)
 *   4. max_bytes limit (when in-place binary patching)
 *   5. Glossary term consistency
 *   6. No empty or untranslated entries
 *   7. source_sha256 staleness check
 *   8. Per-pass target_sha256 binding (editing target after pass3 invalidates pass3)
 */

import crypto from "node:crypto";

export function sha256Text(s) {
  return crypto.createHash("sha256").update(String(s ?? ""), "utf8").digest("hex");
}

/**
 * Extract control tokens ({var}, %s, %d, \n, <tag>, </tag>, [tag], [/tag]).
 */
export function extractTokens(text) {
  const s = String(text ?? "");
  const re = /(\{[a-zA-Z0-9_.:-]+\}|%[0-9.]*[sdifuxX%]|\\n|<\/?[a-zA-Z0-9_=-]+>|\[\/?[a-zA-Z0-9_=-]+\])/g;
  return s.match(re) || [];
}

/**
 * Validate paired XML/BBCode-like tags (<tag>...</tag> and [tag]...[/tag]) for balanced nesting.
 */
function checkPairedTagOrder(text) {
  const stack = [];
  const re = /<(\/?)([a-zA-Z0-9_-]+)(?:=[^>]*)?>|\[(\/?)([a-zA-Z0-9_-]+)(?:=[^\]]*)?\]/g;
  let m;
  while ((m = re.exec(String(text ?? ""))) !== null) {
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

/**
 * Measure pixel width of a single rendered line using font glyph width table.
 * Strips markup tags (<...>, [...]) before measuring, and substitutes placeholders
 * like {player_name} with longestPlayerName.
 */
export function measureLinePixels(line, fontDef = {}, longestPlayerName = "Alexandros") {
  let rendered = String(line ?? "")
    .replace(/\{player_name\}/gi, longestPlayerName)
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
      // CJK / full-width range
      const isWide = cp >= 0x3000 && cp <= 0x9fff;
      px += isWide ? wideW : defaultW;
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
    schema_version: "1.0",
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
    glossary: [
      { source: "大丈夫", target: "okay", notes: "Context-dependent; sample entry" },
    ],
    character_voices: [
      { speaker: "rin", register: "casual", notes: "Warm, direct, uses contractions" },
    ],
    human_signoff: {
      approved: false,
      reviewer: "",
      date: "",
      notes: "Deterministic validation cannot judge prose naturalness; human signoff is required.",
    },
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
        status: { pass1: "done", pass2: "done", pass3: "done" },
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

  if (entries.length === 0) {
    errors.push({ id: "*", rule: "non-empty", message: "localization.json contains 0 entries" });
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

    // Rule 1: Token multiset equality + paired tag ordering
    const expectedTokens = Array.isArray(e.tokens) && e.tokens.length ? [...e.tokens] : extractTokens(src);
    const actualTokens = extractTokens(tgt);
    const countMap = (arr) => {
      const m = new Map();
      for (const x of arr) m.set(x, (m.get(x) || 0) + 1);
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
      const stripped = tgt.replace(/\\n/g, "\n").replace(/\{[^}]+\}/g, "").replace(/<[^>]+>/g, "").replace(/\[[^\]]+\]/g, "");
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
      // Trailing newline after final \n shouldn't count as an extra visible line if empty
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

    // Rule 4: max_bytes limit (when patching fixed-size binary slots)
    if (e.max_bytes !== null && e.max_bytes !== undefined) {
      const byteLen = Buffer.byteLength(tgt, "utf8");
      if (byteLen > e.max_bytes) {
        errors.push({
          id,
          rule: "max-bytes",
          message: `Entry '${id}' byte length ${byteLen} exceeds max_bytes=${e.max_bytes}`,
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
    disclaimer: "Deterministic validator checks structural, font, pixel-width, byte-limit, glossary, and hash integrity only; it cannot judge prose naturalness or literary quality.",
  };
}
