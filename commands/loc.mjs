/** `portify loc` */
import fs from "node:fs";
import path from "node:path";
import { readJsonSafe } from "../lib/schema.mjs";
import { createLocalizationScaffold, verifyLocalization } from "../lib/localization.mjs";
import { overall, exitCodeForResult, writeReceipt, printSummary } from "./_shared.mjs";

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

  if (sub === "verify") {
    const locRes = readJsonSafe(locPath);
    if (!locRes.ok) {
      console.error(locRes.error);
      process.exit(1);
    }
    const v = verifyLocalization(locRes.data);
    const checks = [
      {
        id: "loc.deterministic-rules",
        status: v.errors.length === 0 ? "pass" : "fail",
        message:
          v.errors.length === 0
            ? `All ${v.total_entries} entry/entries passed 8 deterministic checks (tokens, tags, glyphs, pixel-width, encoded max_bytes, glossary, source/target hashes)`
            : `${v.errors.length} deterministic violation(s) across ${v.total_entries} entry/entries: ${v.errors
                .slice(0, 5)
                .map((e) => e.message)
                .join(" | ")}`,
      },
      {
        id: "loc.human-signoff",
        status: locRes.data.human_signoff?.approved ? "pass" : "warn",
        message: locRes.data.human_signoff?.approved
          ? `Human localization signoff approved by ${locRes.data.human_signoff.reviewer || "reviewer"}`
          : v.disclaimer,
      },
    ];
    for (const w of v.warnings.slice(0, 6)) {
      if (w.rule === "human-signoff") continue;
      checks.push({ id: `loc.warn.${w.rule}`, status: "warn", message: w.message });
    }
    const required = ["loc.deterministic-rules"];
    const result = overall(required, checks);
    const { outPath, receipt } = writeReceipt(projectDir, "gate-loc.json", {
      command: "loc",
      lane: "static",
      timestamp: new Date().toISOString(),
      source_lang: locRes.data.source_lang,
      target_lang: locRes.data.target_lang,
      pass3_mode: locRes.data.pass3_mode || "pass3_layout_lqa",
      total_entries: v.total_entries,
      error_count: v.errors.length,
      disclaimer: v.disclaimer,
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

  console.error("Usage:\n  portify loc init   --project <dir> [--from ja] [--to en|id]\n  portify loc verify --project <dir>");
  process.exit(2);
}
