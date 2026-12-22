/**
 * RPG Maker MV/MZ localization extractor (v3.10.0 phase 3).
 *
 * Reads, from the user's own game copy:
 * - Translations.json translation tables (object map or entry array)
 * - data/Map*.json + data/CommonEvents.json event text (codes
 *   101/401 show text, 102 choices, 405 scrolling text)
 * - database name/description/profile/note fields
 *   (Actors/Items/Skills/Weapons/Armors/Enemies/States/Classes)
 * - data/System.json terms
 *
 * Output is localization schema 1.1 with every pass `pending`: the
 * extractor never marks work done. Box metrics come from the game
 * window configuration when readable; font glyph widths come from
 * the bundled game font when it can be parsed, otherwise metrics
 * stay estimated and the extraction record says so.
 *
 * Honest limit: proven on synthetic fixtures only; real-game pilot
 * UNMEASURED. Extracted text stays in the project workspace and is
 * never committed to the Portify repository.
 */
import fs from "node:fs";
import path from "node:path";
import { extractTokens, sha256Text } from "./localization.mjs";
import { extractFontGlyphWidths } from "./font-metrics.mjs";

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

export function findRpgmvRoot(sourceDir) {
  for (const cand of [sourceDir, path.join(sourceDir, "www")]) {
    if (fs.existsSync(path.join(cand, "js", "rpg_core.js")) ||
        fs.existsSync(path.join(cand, "js", "rmmz_core.js")) ||
        fs.existsSync(path.join(cand, "data", "System.json"))) {
      return cand;
    }
  }
  return null;
}

function slug(s) {
  return String(s || "entry").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "entry";
}

function collectEventText(list, scene, push) {
  let speaker = "";
  let buffer = [];
  const flush = () => {
    if (buffer.length) push({ source: buffer.join("\n"), speaker, scene, context: "event text" });
    buffer = [];
  };
  for (const cmd of list || []) {
    if (!cmd || typeof cmd.code !== "number") continue;
    if (cmd.code === 101) {
      flush();
      speaker = String(cmd.parameters?.[4] || "");
    } else if (cmd.code === 401) {
      buffer.push(String(cmd.parameters?.[0] ?? ""));
    } else if (cmd.code === 102) {
      flush();
      for (const choice of cmd.parameters?.[0] || []) {
        if (String(choice).trim()) push({ source: String(choice), speaker, scene, context: "choice" });
      }
    } else if (cmd.code === 405) {
      flush();
      const line = String(cmd.parameters?.[0] ?? "");
      if (line.trim()) push({ source: line, speaker: "", scene, context: "scrolling text" });
    } else if (cmd.code !== 0) {
      flush();
    }
  }
  flush();
}

function windowMetrics(root) {
  // MV defaults: 816x624, message window spans box width, 4 lines,
  // standard font size 28. Plugin/main overrides win when readable.
  let boxWidth = 816;
  let fontSize = 28;
  let source = "rpgmv-defaults (816x624, font 28)";
  for (const rel of ["js/main.js", "js/plugins.js", "js/rpg_windows.js", "js/rmmz_windows.js"]) {
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, "utf8").slice(0, 512 * 1024);
    const w = text.match(/(?:screenWidth|boxWidth|_width)\s*[:=]\s*(\d{3,4})/);
    const f = text.match(/(?:standardFontSize|fontSize)\s*[:=]\s*(?:function\s*\(\)\s*\{\s*return\s*)?(\d{2})/);
    if (w && Number(w[1]) >= 320 && Number(w[1]) <= 3840) {
      boxWidth = Number(w[1]);
      source = `${rel} window width ${boxWidth}`;
    }
    if (f && Number(f[1]) >= 10 && Number(f[1]) <= 64) fontSize = Number(f[1]);
    if (w) break;
  }
  // Message window: full box width minus window padding (18px x2).
  return { width_px: Math.max(120, boxWidth - 36), max_lines: 4, font_size: fontSize, source };
}

function fontMetrics(root, fontSize) {
  const fontsDir = path.join(root, "fonts");
  const estimated = {
    metrics_source: "estimated",
    default_glyph_px: Math.round(fontSize * 0.5),
    cjk_glyph_px: fontSize,
    glyph_widths: {},
    note: "No readable bundled font; glyph widths are estimates, not pixel-exact.",
  };
  if (!fs.existsSync(fontsDir)) return estimated;
  const candidates = fs.readdirSync(fontsDir)
    .filter((n) => /\.(ttf|otf|woff)$/i.test(n))
    .sort();
  for (const name of candidates) {
    const buf = fs.readFileSync(path.join(fontsDir, name));
    const parsed = extractFontGlyphWidths(buf, fontSize);
    if (parsed) {
      return {
        metrics_source: "font-file",
        font_file: `fonts/${name}`,
        units_per_em: parsed.units_per_em,
        default_glyph_px: parsed.default_glyph_px,
        cjk_glyph_px: fontSize,
        glyph_widths: parsed.glyph_widths,
        note: `Advance widths read from fonts/${name} at ${fontSize}px (${parsed.covered_codepoints} code points); kerning/shaping not modeled.`,
      };
    }
  }
  return { ...estimated, note: `Bundled font(s) present (${candidates.join(", ") || "none readable"}) but not parseable zero-dependency (WOFF2/TTC unsupported); glyph widths are estimates.` };
}

export function extractRpgmvLocalization({ sourceDir, gameId, sourceLang, targetLang }) {
  const root = findRpgmvRoot(sourceDir);
  if (!root) {
    throw new Error(`No RPG Maker MV/MZ layout under ${sourceDir} (expected js/rpg_core.js, js/rmmz_core.js, or data/System.json, optionally under www/)`);
  }
  const raw = [];
  const push = (e) => {
    if (e.source && String(e.source).trim()) raw.push({ ...e, source: String(e.source), target: e.target ? String(e.target) : "" });
  };
  const sourcesRead = [];

  // 1. Translations.json tables.
  for (const rel of ["Translations.json", "data/Translations.json"]) {
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) continue;
    const data = readJson(file);
    if (!data) continue;
    sourcesRead.push(rel);
    if (Array.isArray(data)) {
      for (const item of data) {
        if (!item || typeof item !== "object") continue;
        push({
          source: item.source ?? item.original ?? item.text ?? item.key,
          target: item.target ?? item.translation ?? item.translated ?? "",
          speaker: item.speaker || "",
          scene: item.scene || rel,
          context: item.context || "translation table",
        });
      }
    } else {
      for (const [key, value] of Object.entries(data)) {
        if (typeof value === "string") {
          push({ source: key, target: value, speaker: "", scene: rel, context: "translation table" });
        } else if (value && typeof value === "object") {
          push({
            source: value.source ?? value.original ?? key,
            target: value.target ?? value.translation ?? "",
            speaker: value.speaker || "",
            scene: value.scene || rel,
            context: value.context || "translation table",
          });
        }
      }
    }
  }

  // 2. Event text from maps and common events.
  const dataDir = path.join(root, "data");
  if (fs.existsSync(dataDir)) {
    for (const name of fs.readdirSync(dataDir).sort()) {
      if (/^Map\d+\.json$/i.test(name)) {
        const map = readJson(path.join(dataDir, name));
        if (!map) continue;
        sourcesRead.push(`data/${name}`);
        const scene = map.displayName || name.replace(/\.json$/i, "");
        for (const event of map.events || []) {
          for (const page of event?.pages || []) collectEventText(page.list, scene, push);
        }
      }
    }
    const common = readJson(path.join(dataDir, "CommonEvents.json"));
    if (Array.isArray(common)) {
      sourcesRead.push("data/CommonEvents.json");
      for (const event of common) {
        if (event) collectEventText(event.list, event.name || "CommonEvents", push);
      }
    }

    // 3. Database fields (name/description/profile/note).
    for (const name of ["Actors", "Items", "Skills", "Weapons", "Armors", "Enemies", "States", "Classes"]) {
      const rows = readJson(path.join(dataDir, `${name}.json`));
      if (!Array.isArray(rows)) continue;
      sourcesRead.push(`data/${name}.json`);
      for (const row of rows) {
        if (!row) continue;
        for (const field of ["name", "description", "profile"]) {
          if (row[field] && String(row[field]).trim()) {
            push({ source: String(row[field]), speaker: field === "name" ? "" : String(row.name || ""), scene: name, context: `database ${field}` });
          }
        }
        if (row.note && String(row.note).trim()) {
          // Notes often carry plugin tags; keep the raw note as one
          // entry so tags survive token checks instead of being lost.
          push({ source: String(row.note), speaker: String(row.name || ""), scene: name, context: "database note" });
        }
      }
    }

    // 4. System terms.
    const system = readJson(path.join(dataDir, "System.json"));
    if (system?.terms) {
      sourcesRead.push("data/System.json");
      const walk = (node, trail) => {
        if (typeof node === "string") {
          if (node.trim()) push({ source: node, speaker: "", scene: "System", context: `terms.${trail}` });
        } else if (Array.isArray(node)) node.forEach((v, i) => walk(v, `${trail}[${i}]`));
        else if (node && typeof node === "object") for (const [k, v] of Object.entries(node)) walk(v, trail ? `${trail}.${k}` : k);
      };
      walk(system.terms, "");
    }
  }

  // Dedupe identical source+speaker+scene, keeping a filled target.
  const byKey = new Map();
  for (const e of raw) {
    const key = `${e.scene}\u0000${e.speaker}\u0000${e.source}`;
    const prev = byKey.get(key);
    if (!prev || (!prev.target && e.target)) byKey.set(key, e);
  }
  const box = windowMetrics(root);
  const font = fontMetrics(root, box.font_size);
  const counters = new Map();
  const entries = [...byKey.values()].map((e) => {
    const sceneSlug = slug(e.scene);
    const n = (counters.get(sceneSlug) || 0) + 1;
    counters.set(sceneSlug, n);
    return {
      id: `${sceneSlug}.${String(n).padStart(4, "0")}`,
      speaker: e.speaker || "",
      scene: e.scene || "",
      context: e.context || "",
      source: e.source,
      target: e.target || "",
      tokens: extractTokens(e.source),
      box: { width_px: box.width_px, max_lines: box.max_lines, font: "main" },
      max_bytes: null,
      source_sha256: sha256Text(e.source),
      target_sha256: sha256Text(e.target || ""),
      status: { pass1: "pending", pass2: "pending", pass3: "pending" },
    };
  });
  const speakers = [...new Set(entries.map((e) => e.speaker).filter(Boolean))];
  return {
    schema_version: "1.2",
    game_id: gameId,
    source_lang: sourceLang,
    target_lang: targetLang,
    target_encoding: "utf-8",
    longest_player_name: "Alexandros",
    pass3_mode: "pass3_layout_lqa",
    fonts: {
      main: {
        default_glyph_px: font.default_glyph_px,
        cjk_glyph_px: font.cjk_glyph_px,
        glyph_widths: font.glyph_widths,
        allowed_charset_regex: "^[\\x20-\\x7E\\u00A0-\\u024F\\u2014\\u2018\\u2019\\u201C\\u201D\\u2026\\n]+$",
        metrics_source: font.metrics_source,
        ...(font.font_file ? { font_file: font.font_file } : {}),
        ...(font.units_per_em ? { units_per_em: font.units_per_em } : {}),
      },
    },
    glossary: [],
    character_voices: speakers.map((speaker) => ({ speaker, register: "", notes: "Fill during pass 1" })),
    human_signoff: {
      approved: false,
      reviewer: "",
      date: "",
      notes: "Deterministic validation cannot judge prose naturalness; human signoff is required.",
    },
    extraction: {
      engine: "rpgmv",
      extracted_at: new Date().toISOString(),
      sources_read: sourcesRead,
      entry_count: entries.length,
      detected_strings: entries.length,
      box_metrics_source: box.source,
      font_metrics_source: font.metrics_source,
      font_metrics_note: font.note,
      pilot_status: "UNMEASURED: synthetic-fixture proven; no real-game pilot claimed",
    },
    coverage: { detected_total: entries.length, not_applicable: [] },
    chunks: [],
    text_images: [],
    entries,
  };
}

/**
 * Dialogue-scale extractors (v3.10.1 phase 4): Ren'Py and Godot.
 * Output schema 1.2 with chunk entries per source file, so tens of
 * thousands of dialogue lines are represented without tens of
 * thousands of per-entry evidence records. Every pass starts pending;
 * detected_strings is the extractor's own count, and coverage is
 * computed from it by the gate. Honest limit: dynamically built
 * runtime strings are not detected and must be declared.
 */
function walkTextFiles(dir, exts, depth = 0, out = []) {
  if (depth > 8 || !fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if ([".git", "node_modules", "build", "dist", ".godot"].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkTextFiles(full, exts, depth + 1, out);
    else if (exts.some((e) => entry.name.toLowerCase().endsWith(e))) out.push(full);
  }
  return out;
}

function chunkedLocalization({ engine, gameId, sourceLang, targetLang, groups, sourcesRead, note }) {
  const chunks = groups.filter((g) => g.strings.length).map((g, i) => ({
    id: `${engine}-chunk-${String(i + 1).padStart(4, "0")}`,
    source_ref: g.ref,
    string_count: g.strings.length,
    source_sha256: sha256Text(g.strings.map((s) => s.source).join("\n")),
    target_sha256: sha256Text(g.strings.map((s) => s.target || "").join("\n")),
    status: { pass1: "pending", pass2: "pending", pass3: "pending" },
  }));
  const detected = chunks.reduce((n, c) => n + c.string_count, 0);
  return {
    schema_version: "1.2",
    game_id: gameId,
    source_lang: sourceLang,
    target_lang: targetLang,
    target_encoding: "utf-8",
    longest_player_name: "Alexandros",
    pass3_mode: "pass3_layout_lqa",
    fonts: { main: { default_glyph_px: 10, cjk_glyph_px: 18, glyph_widths: {}, metrics_source: "estimated" } },
    glossary: [],
    character_voices: [],
    human_signoff: { approved: false, reviewer: "", date: "", notes: "Deterministic validation cannot judge prose naturalness; human signoff is required." },
    extraction: {
      engine,
      extracted_at: new Date().toISOString(),
      sources_read: sourcesRead,
      entry_count: 0,
      chunk_count: chunks.length,
      detected_strings: detected,
      font_metrics_source: "estimated",
      font_metrics_note: note,
      pilot_status: "UNMEASURED: synthetic-fixture proven; no real-game pilot claimed",
    },
    coverage: { detected_total: detected, not_applicable: [] },
    chunks,
    text_images: [],
    entries: [],
  };
}

export function extractRenpyLocalization({ sourceDir, gameId, sourceLang, targetLang }) {
  const gameDir = fs.existsSync(path.join(sourceDir, "game")) ? path.join(sourceDir, "game") : sourceDir;
  const files = walkTextFiles(gameDir, [".rpy"]).sort();
  if (!files.length) throw new Error(`No Ren'Py .rpy scripts under ${sourceDir} (expected game/*.rpy)`);
  const groups = [];
  const sourcesRead = [];
  for (const file of files) {
    const rel = path.relative(sourceDir, file).replace(/\\/g, "/");
    const text = fs.readFileSync(file, "utf8");
    const strings = [];
    if (rel.includes("/tl/")) {
      // Translation files: old "..." / new "..." pairs.
      const olds = [...text.matchAll(/^\s*old\s+"((?:[^"\\]|\\.)*)"/gm)].map((m) => m[1]);
      const news = [...text.matchAll(/^\s*new\s+"((?:[^"\\]|\\.)*)"/gm)].map((m) => m[1]);
      olds.forEach((source, i) => strings.push({ source, target: news[i] || "" }));
    } else {
      for (const line of text.split(/\r?\n/)) {
        const m = line.match(/^\s*(?:[A-Za-z_][\w]*\s+)?"((?:[^"\\]|\\.){2,})"\s*(?:#.*)?$/);
        if (m && /[A-Za-z]/.test(m[1])) strings.push({ source: m[1], target: "" });
      }
    }
    if (strings.length) {
      groups.push({ ref: rel, strings });
      sourcesRead.push(rel);
    }
  }
  if (!groups.length) throw new Error(`No dialogue strings detected in Ren'Py scripts under ${sourceDir}`);
  return chunkedLocalization({
    engine: "renpy", gameId, sourceLang, targetLang, groups, sourcesRead,
    note: "Ren'Py dialogue extracted as chunks; font metrics estimated (no font parsed).",
  });
}

export function extractGodotLocalization({ sourceDir, gameId, sourceLang, targetLang }) {
  const files = walkTextFiles(sourceDir, [".csv", ".po", ".gd", ".tscn"]).sort();
  if (!files.length) throw new Error(`No Godot translation/script files under ${sourceDir} (expected .csv/.po/.gd)`);
  const groups = [];
  const sourcesRead = [];
  for (const file of files) {
    const rel = path.relative(sourceDir, file).replace(/\\/g, "/");
    const text = fs.readFileSync(file, "utf8");
    const strings = [];
    if (rel.endsWith(".po")) {
      const ids = [...text.matchAll(/^msgid\s+"((?:[^"\\]|\\.)*)"/gm)].map((m) => m[1]).filter(Boolean);
      const strs = [...text.matchAll(/^msgstr\s+"((?:[^"\\]|\\.)*)"/gm)].map((m) => m[1]);
      ids.forEach((source, i) => strings.push({ source, target: strs[i + 1] || "" }));
    } else if (rel.endsWith(".csv")) {
      const lines = text.split(/\r?\n/).filter((l) => l.trim());
      const header = (lines[0] || "").split(",").map((h) => h.trim().toLowerCase());
      const srcIdx = Math.max(1, header.indexOf(sourceLang.toLowerCase()));
      const tgtIdx = header.indexOf(targetLang.toLowerCase());
      for (const line of lines.slice(1)) {
        const cells = line.split(",");
        if (cells[srcIdx]?.trim()) strings.push({ source: cells[srcIdx].trim(), target: tgtIdx >= 0 ? (cells[tgtIdx] || "").trim() : "" });
      }
    } else {
      for (const m of text.matchAll(/\btr\(\s*"((?:[^"\\]|\\.){2,})"\s*\)/g)) strings.push({ source: m[1], target: "" });
      for (const m of text.matchAll(/text\s*=\s*"((?:[^"\\]|\\.){2,})"/g)) {
        if (/[A-Za-z]/.test(m[1])) strings.push({ source: m[1], target: "" });
      }
    }
    if (strings.length) {
      groups.push({ ref: rel, strings });
      sourcesRead.push(rel);
    }
  }
  if (!groups.length) throw new Error(`No translatable strings detected in Godot files under ${sourceDir}`);
  return chunkedLocalization({
    engine: "godot", gameId, sourceLang, targetLang, groups, sourcesRead,
    note: "Godot strings extracted as chunks; font metrics estimated (no font parsed).",
  });
}
