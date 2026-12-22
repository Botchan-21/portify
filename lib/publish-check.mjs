/**
 * Shell-only publication staging check (v3.10.0 phase 7).
 *
 * Check/report only: this never pushes, creates a repo, or publishes.
 * It exists because a real shell source folder mixed original game
 * text, localization batches, screenshots, and derived assets into
 * what looked like a publishable tree. The check rejects that shape
 * before a public push:
 * - commercial assets / game archives (clean-shell rules)
 * - original localization text (localization.json entries with
 *   source text, units.json, batches, Translations.json)
 * - screenshots and derived asset trees
 * - secrets/keystores (sandbox scan patterns)
 * - missing .gitignore / README bring-your-own-copy statement
 * - recipegame.json answer must match the declared import path
 */
import fs from "node:fs";
import path from "node:path";
import { walkFiles, detectCommercialBinaryMagic } from "./probes.mjs";
import { COMMERCIAL_ASSET_REGEX, GENERIC_BINARY_EXT_REGEX, CLEAN_SHELL_IGNORED_DIRS } from "../commands/_shared.mjs";
import { SECRET_PATTERNS, SECRET_FILE_NAMES } from "./sandbox.mjs";

function check(id, status, message, repairHint) {
  const c = { id, status, message };
  if (repairHint) c.repair_hint = repairHint;
  return c;
}

function localizationHasSourceText(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    const entries = Array.isArray(data?.entries) ? data.entries : Array.isArray(data) ? data : null;
    if (entries) return entries.some((e) => String(e?.source || "").trim().length > 0);
    if (data && typeof data === "object") {
      // Translation table shape {original: translated} is original text.
      return Object.keys(data).some((k) => k.trim().length > 0);
    }
  } catch {
    return true; // unparseable localization data does not get the benefit of the doubt
  }
  return false;
}

export function evaluatePublishStaging({ stagingDir, plan }) {
  const checks = [];
  const required = [
    "publish.commercial-assets",
    "publish.original-text",
    "publish.screenshots-derived",
    "publish.secrets",
    "publish.gitignore",
    "publish.readme",
    "publish.recipegame",
  ];
  if (!fs.existsSync(stagingDir) || !fs.statSync(stagingDir).isDirectory()) {
    checks.push(check("publish.commercial-assets", "fail", `Staging directory does not exist: ${stagingDir}`));
    return { checks, required };
  }
  const files = walkFiles(stagingDir, Infinity, 0, [], CLEAN_SHELL_IGNORED_DIRS);
  const rels = files.map((f) => path.relative(stagingDir, f).replace(/\\/g, "/"));

  const commercial = [];
  files.forEach((f, i) => {
    if (COMMERCIAL_ASSET_REGEX.test(f)) commercial.push(rels[i]);
    else if (GENERIC_BINARY_EXT_REGEX.test(f)) {
      const magic = detectCommercialBinaryMagic(f);
      if (magic) commercial.push(`${rels[i]} [${magic}]`);
    }
  });
  checks.push(commercial.length
    ? check("publish.commercial-assets", "fail",
        `Commercial/binary game files in staging tree: ${commercial.slice(0, 10).join(", ")}`,
        "Publish the shell only; users supply their own legal game copy.")
    : check("publish.commercial-assets", "pass", "Zero commercial/binary game archives in staging tree"));

  const originalText = [];
  files.forEach((f, i) => {
    const rel = rels[i];
    const base = path.basename(rel).toLowerCase();
    if (base === "translations.json") originalText.push(rel);
    else if (base === "units.json" || /(^|\/)localization\/.*\.json$/i.test(rel) || /localization.*batch.*\.json$/i.test(rel)) {
      if (localizationHasSourceText(f)) originalText.push(rel);
    } else if (base === "localization.json") {
      // Hash + translated text only is publishable; original source
      // text is not. This is the exact Felvidek clean-tree rule.
      if (localizationHasSourceText(f)) originalText.push(`${rel} (entries carry original source text)`);
    }
  });
  checks.push(originalText.length
    ? check("publish.original-text", "fail",
        `Original localization text/derivatives in staging tree: ${originalText.slice(0, 10).join(", ")}`,
        "Strip original text before publishing: keep hashes + your translation only, drop units/batches/Translations tables.")
    : check("publish.original-text", "pass", "No original localization text, units, batches, or translation tables"));

  const derived = rels.filter((rel) =>
    /(^|\/)(screenshots?|thumbs|movie-frames|captures|frames)\//i.test(rel) ||
    /(^|\/)(www\/)?(img|audio|movies|data)\//i.test(rel) ||
    /screenshot[^/]*\.(png|jpe?g|webp)$/i.test(rel));
  checks.push(derived.length
    ? check("publish.screenshots-derived", "fail",
        `Screenshots/derived game asset trees in staging tree: ${derived.slice(0, 10).join(", ")}`,
        "Remove screenshots, thumbnails, movie frames, and extracted img/audio/data trees from the shell repo.")
    : check("publish.screenshots-derived", "pass", "No screenshots or derived asset trees"));

  const secrets = [];
  files.forEach((f, i) => {
    const rel = rels[i];
    if (SECRET_FILE_NAMES.test(rel)) {
      secrets.push(rel);
      return;
    }
    if (!/\.(json|jsonl|md|txt|mjs|js|ts|toml|yaml|yml|ini|cfg|properties|gradle)$/i.test(rel)) return;
    try {
      if (fs.statSync(f).size > 1024 * 1024) return;
      const text = fs.readFileSync(f, "utf8");
      for (const { id, pattern } of SECRET_PATTERNS) {
        if (pattern.test(text)) secrets.push(`${rel} (${id})`);
      }
    } catch {}
  });
  checks.push(secrets.length
    ? check("publish.secrets", "fail",
        `Secret material in staging tree: ${secrets.slice(0, 10).join(", ")}`,
        "Remove keystores/.env/credentials and rotate anything that was exposed.")
    : check("publish.secrets", "pass", "No keystores, .env files, or secret patterns"));

  const gitignoreFile = path.join(stagingDir, ".gitignore");
  if (!fs.existsSync(gitignoreFile)) {
    checks.push(check("publish.gitignore", "warn",
      "No .gitignore in staging tree; the next build can re-add assets/secrets silently",
      "Start from templates/publishing/gitignore.template."));
  } else {
    const gi = fs.readFileSync(gitignoreFile, "utf8");
    const missing = ["*.keystore", ".env"].filter((needle) => !gi.includes(needle));
    checks.push(missing.length
      ? check("publish.gitignore", "warn",
          `.gitignore does not cover ${missing.join(", ")}`,
          "Start from templates/publishing/gitignore.template.")
      : check("publish.gitignore", "pass", ".gitignore present and covers keystores/.env"));
  }

  const readmeFile = ["README.md", "README"].map((n) => path.join(stagingDir, n)).find((f) => fs.existsSync(f));
  if (!readmeFile) {
    checks.push(check("publish.readme", "warn",
      "No README in staging tree",
      "Start from templates/publishing/README.template.md: shell-only, bring your own legal copy."));
  } else {
    const readme = fs.readFileSync(readmeFile, "utf8");
    const ownCopy = /own (legal )?copy|bring your own|supply your own|your own game/i.test(readme);
    checks.push(ownCopy
      ? check("publish.readme", "pass", "README states users supply their own legal game copy")
      : check("publish.readme", "warn",
          "README does not state that users supply their own legal game copy",
          "Say it plainly: shell only, no game assets included, bring your own legal copy."));
  }

  const recipePresent = fs.existsSync(path.join(stagingDir, "recipegame.json"));
  const requiresCooker = plan?.packaging?.requires_cooker;
  if (requiresCooker === true && !recipePresent) {
    checks.push(check("publish.recipegame", "fail",
      "Plan declares requires_cooker but recipegame.json is absent from the staging tree",
      "Cooker path needs recipegame.json; generate it with portify recipe or declare direct import."));
  } else if (recipePresent) {
    checks.push(check("publish.recipegame", "pass", "recipegame.json present (cooker path declared explicitly)"));
  } else if (requiresCooker === false) {
    checks.push(check("publish.recipegame", "pass", "No recipegame.json needed: direct-import path declared in port-plan.json"));
  } else {
    checks.push(check("publish.recipegame", "warn",
      "Import path undeclared: cannot tell whether recipegame.json is required (cooker) or not (direct import)",
      "Declare packaging.requires_cooker in port-plan.json, or pass --project so the plan can be read."));
  }

  return { checks, required };
}
