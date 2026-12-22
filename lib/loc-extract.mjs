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
    schema_version: "1.1",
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
      box_metrics_source: box.source,
      font_metrics_source: font.metrics_source,
      font_metrics_note: font.note,
      pilot_status: "UNMEASURED: synthetic-fixture proven; no real-game pilot claimed",
    },
    entries,
  };
}
