/** `portify loc` */
import fs from "node:fs";
import path from "node:path";
import { readJsonSafe } from "../lib/schema.mjs";
import { createLocalizationScaffold } from "../lib/localization.mjs";
import { evaluateLocalizationGate } from "../lib/loc-gate.mjs";
import { extractRpgmvLocalization, extractRenpyLocalization, extractGodotLocalization } from "../lib/loc-extract.mjs";
import crypto from "node:crypto";
import { PORTIFY_ROOT, overall, exitCodeForResult, writeReceipt, printSummary } from "./_shared.mjs";

export function cmdLoc(args) {
  const sub = args._[1];
  const projectDir = path.resolve(args.project || ".");
  const locPath = path.join(projectDir, "localization.json");
  const plan = readJsonSafe(path.join(projectDir, "port-plan.json")).data;

  if (sub === "init") {
    const fromLang = args.from || "ja";
    const toLang = args.to || "en";
    const gameId = plan?.game_id || path.basename(projectDir);
    const scaffold = createLocalizationScaffold(gameId, fromLang, toLang);
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(locPath, JSON.stringify(scaffold, null, 2) + "\n", "utf8");
    console.log(`[portify loc init] Created 3-pass localization scaffold (${fromLang} -> ${toLang}): ${locPath}`);
    return;
  }

  if (sub === "extract") {
    const engine = String(args.engine || "").toLowerCase();
    if (!["rpgmv", "renpy", "godot"].includes(engine)) {
      console.error(`Unsupported --engine '${args.engine || ""}'. Supported: rpgmv, renpy, godot`);
      process.exit(2);
    }
    if (!args.source) {
      console.error("Usage: portify loc extract --engine rpgmv|renpy|godot --source <game-dir> --project <dir> [--from ja] [--to id] [--force]");
      process.exit(2);
    }
    if (fs.existsSync(locPath) && !args.force) {
      console.error(`Refusing to overwrite existing ${locPath}; pass --force to replace it (pass evidence and signoff would be lost)`);
      process.exit(1);
    }
    const fromLang = args.from || plan?.localization?.source_language || "ja";
    const toLang = args.to || plan?.localization?.target_language || "en";
    const gameId = plan?.game_id || path.basename(projectDir);
    let extracted;
    try {
      extracted = (engine === "renpy" ? extractRenpyLocalization : engine === "godot" ? extractGodotLocalization : extractRpgmvLocalization)({ sourceDir: path.resolve(args.source), gameId, sourceLang: fromLang, targetLang: toLang });
    } catch (e) {
      console.error(`[portify loc extract] ${e.message}`);
      process.exit(1);
    }
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(locPath, JSON.stringify(extracted, null, 2) + "\n", "utf8");
    console.log(`[portify loc extract] Extracted ${extracted.entries.length} entries + ${(extracted.chunks || []).length} chunks covering ${extracted.extraction.detected_strings} detected strings (${fromLang} -> ${toLang}, all passes pending) from ${extracted.extraction.sources_read.length} source file(s): ${locPath}`);
    console.log(`[portify loc extract] Font metrics: ${extracted.extraction.font_metrics_source} — ${extracted.extraction.font_metrics_note}`);
    console.log(`[portify loc extract] Box metrics: ${extracted.extraction.box_metrics_source}`);
    return;
  }

  if (sub === "verify") {
    // Shared gate (v3.10.0): deterministic rules + passes complete +
    // human signoff + context separation are all required. Without
    // signoff the result is INCOMPLETE, never PASSED.
    const gate = evaluateLocalizationGate({ projectDir, plan, portifyRoot: PORTIFY_ROOT });
    const checks = [...gate.checks];
    for (const w of gate.verification?.warnings || []) {
      if (["human-signoff", "incomplete-passes"].includes(w.rule)) continue;
      checks.push({ id: `loc.warn.${w.rule}`, status: "warn", message: w.message });
    }
    const required = gate.required;
    const result = overall(required, checks);
    const locSha = fs.existsSync(locPath)
      ? crypto.createHash("sha256").update(fs.readFileSync(locPath)).digest("hex")
      : null;
    const { outPath, receipt } = writeReceipt(projectDir, "gate-loc.json", {
      command: "loc",
      lane: "static",
      timestamp: new Date().toISOString(),
      source_lang: gate.localization?.source_lang || gate.declaration?.source_language || null,
      target_lang: gate.localization?.target_lang || gate.declaration?.target_language || null,
      pass3_mode: gate.localization?.pass3_mode || "pass3_layout_lqa",
      total_entries: gate.verification?.total_entries ?? 0,
      error_count: gate.verification?.errors.length ?? 0,
      localization_sha256: locSha,
      disclaimer: gate.verification?.disclaimer || "Deterministic checks cannot judge prose quality; human signoff is required.",
      result,
      passed: result === "PASSED",
      required_checks: required,
      checks,
      artifacts: ["localization.json"],
    });
    printSummary("loc verify", receipt, outPath);
    process.exitCode = exitCodeForResult(result);
    return;
  }

  console.error("Usage:\n  portify loc init    --project <dir> [--from ja] [--to en|id]\n  portify loc extract --engine rpgmv|renpy|godot --source <game-dir> --project <dir> [--from ja] [--to id] [--force]\n  portify loc verify  --project <dir>");
  process.exit(2);
}
