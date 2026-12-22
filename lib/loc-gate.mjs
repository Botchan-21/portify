/**
 * Shared localization gate (v3.10.0 phase 2).
 *
 * One evaluator used by `validate`, `verify` (every lane), and
 * `loc verify`, so the three can never disagree about localization.
 * The gate always recomputes from the current localization.json; a
 * stale gate-loc receipt never passes a changed file.
 *
 * Semantics:
 * - No declaration in port-plan.json -> loc.declaration warn (required)
 *   -> INCOMPLETE. The pipeline cannot distinguish "not translated"
 *   from "translation skipped", so it refuses to guess.
 * - mode "not_applicable" needs a written reason; an existing
 *   localization.json is still fully enforced.
 * - mode "translated" requires the file, deterministic rules, all
 *   three passes done, human signoff, and per-pass context evidence.
 * - Missing evidence is INCOMPLETE (warn); violating evidence is fail.
 *
 * Honest limit: context_id is self-declared. The gate makes a fake
 * 3-pass process explicit and auditable; it is not cryptographic
 * proof that contexts were really separate.
 */
import fs from "node:fs";
import path from "node:path";
import { verifyLocalization, sha256Text } from "./localization.mjs";
import { loadSchema, validateAgainstJsonSchema } from "./schema.mjs";

export const LOC_REQUIRED_CHECKS = [
  "loc.declaration",
  "loc.deterministic-rules",
  "loc.passes-complete",
  "loc.human-signoff",
  "loc.context-separation",
];

function check(id, status, message, repairHint) {
  const c = { id, status, message };
  if (repairHint) c.repair_hint = repairHint;
  return c;
}

const DECLARE_HINT =
  'declare localization in port-plan.json: {"mode":"translated","source_language":"ja","target_language":"id"} ' +
  'or {"mode":"not_applicable","reason":"<why no translation is in scope>"} ' +
  "(or re-run portify init with --localization translated|not-applicable)";

/** Validate the declaration shape; returns {state, errors}. */
export function inspectDeclaration(plan) {
  const decl = plan?.localization;
  if (!decl || typeof decl !== "object") return { state: "missing", errors: [] };
  const errors = [];
  if (decl.mode === "translated") {
    if (!String(decl.source_language || "").trim()) errors.push("localization.source_language is required for mode translated");
    if (!String(decl.target_language || "").trim()) errors.push("localization.target_language is required for mode translated");
  } else if (decl.mode === "not_applicable") {
    if (!String(decl.reason || "").trim()) errors.push("localization.reason must be a non-empty written reason for mode not_applicable");
  } else {
    errors.push(`localization.mode must be "translated" or "not_applicable", got ${JSON.stringify(decl.mode)}`);
  }
  return { state: errors.length ? "invalid" : decl.mode, errors, declaration: decl };
}

function evaluateEvidence(entries) {
  const missing = [];
  const violations = [];
  for (const entry of entries) {
    const ev = entry.pass_evidence;
    if (!ev || typeof ev !== "object") {
      missing.push(entry.id);
      continue;
    }
    const passes = ["pass1", "pass2", "pass3"];
    let entryMissing = false;
    for (const p of passes) {
      const rec = ev[p];
      if (!rec || typeof rec !== "object") {
        entryMissing = true;
        continue;
      }
      for (const field of ["context_id", "actor", "at", "target_sha256"]) {
        if (!String(rec[field] || "").trim()) violations.push(`${entry.id}.${p} evidence missing ${field}`);
      }
      if (rec.at && Number.isNaN(Date.parse(rec.at))) violations.push(`${entry.id}.${p} evidence timestamp is not a valid date: ${rec.at}`);
      if (rec.target_sha256 && !/^[0-9a-f]{64}$/i.test(rec.target_sha256)) violations.push(`${entry.id}.${p} evidence target_sha256 is not a sha256 hex digest`);
    }
    if (entryMissing) {
      missing.push(entry.id);
      continue;
    }
    const ctx = passes.map((p) => String(ev[p].context_id || ""));
    if (ctx[0] && ctx[1] && ctx[0] === ctx[1]) violations.push(`${entry.id}: pass2 context_id equals pass1 (${ctx[0]}); pass 2 must run in a separate context`);
    if (ctx[2] && (ctx[2] === ctx[0] || ctx[2] === ctx[1])) violations.push(`${entry.id}: pass3 context_id equals pass1/pass2 (${ctx[2]}); pass 3 must run in its own context`);
    const times = passes.map((p) => Date.parse(ev[p].at));
    if (times.every((t) => !Number.isNaN(t)) && !(times[0] <= times[1] && times[1] <= times[2])) {
      violations.push(`${entry.id}: pass evidence timestamps move backwards (pass1 <= pass2 <= pass3 required)`);
    }
    const finalHash = sha256Text(entry.target ?? "");
    if (ev.pass3?.target_sha256 && ev.pass3.target_sha256.toLowerCase() !== finalHash) {
      violations.push(`${entry.id}: pass3 evidence hash does not match the current target; the text changed after pass 3 or the evidence is fabricated`);
    }
  }
  return { missing, violations };
}

/**
 * Evaluate the localization gate for a project.
 * @returns {{checks, required, declaration, localization, verification, locFile}}
 */
export function evaluateLocalizationGate({ projectDir, plan, portifyRoot }) {
  const locFile = path.join(projectDir, "localization.json");
  const fileExists = fs.existsSync(locFile);
  const { state, errors: declErrors, declaration } = inspectDeclaration(plan);
  const checks = [];
  const required = ["loc.declaration"];

  if (state === "missing") {
    checks.push(check("loc.declaration", "warn",
      "port-plan.json has no localization declaration; cannot distinguish 'not translated' from 'translation skipped'",
      DECLARE_HINT));
  } else if (state === "invalid") {
    checks.push(check("loc.declaration", "fail",
      `invalid localization declaration: ${declErrors.join("; ")}`, DECLARE_HINT));
  } else if (state === "not_applicable") {
    checks.push(check("loc.declaration", "pass",
      `localization declared not_applicable: ${declaration.reason}`));
  } else {
    checks.push(check("loc.declaration", "pass",
      `localization declared translated ${declaration.source_language} -> ${declaration.target_language}`));
  }

  const enforceFile = state === "translated" || fileExists;
  if (!enforceFile) {
    // not_applicable (or undeclared) with no file: nothing else to check.
    // Undeclared stays INCOMPLETE via the required declaration warn.
    return { checks, required, declaration, localization: null, verification: null, locFile };
  }
  required.push("loc.deterministic-rules", "loc.passes-complete", "loc.human-signoff", "loc.context-separation");

  if (!fileExists) {
    checks.push(check("loc.deterministic-rules", "fail",
      "localization declared translated but localization.json is missing",
      "run portify loc init (or portify loc extract --engine rpgmv) and complete the 3 passes"));
    checks.push(check("loc.passes-complete", "skip", "no localization.json to inspect"));
    checks.push(check("loc.human-signoff", "skip", "no localization.json to inspect"));
    checks.push(check("loc.context-separation", "skip", "no localization.json to inspect"));
    return { checks, required, declaration, localization: null, verification: null, locFile };
  }

  let loc = null;
  let parseError = null;
  try {
    loc = JSON.parse(fs.readFileSync(locFile, "utf8"));
  } catch (e) {
    parseError = e.message;
  }
  if (!loc) {
    checks.push(check("loc.deterministic-rules", "fail", `localization.json is not valid JSON: ${parseError}`));
    checks.push(check("loc.passes-complete", "skip", "localization.json unreadable"));
    checks.push(check("loc.human-signoff", "skip", "localization.json unreadable"));
    checks.push(check("loc.context-separation", "skip", "localization.json unreadable"));
    return { checks, required, declaration, localization: null, verification: null, locFile };
  }

  const schemaErrors = validateAgainstJsonSchema(loc, loadSchema(portifyRoot, "localization.schema.json"));
  const verification = verifyLocalization(loc);
  const detErrors = [...schemaErrors.map((e) => `schema: ${e}`), ...verification.errors.map((e) => `${e.id}: ${e.message}`)];
  if (state === "translated") {
    if (loc.source_lang !== declaration.source_language || loc.target_lang !== declaration.target_language) {
      detErrors.push(`language mismatch: declaration ${declaration.source_language} -> ${declaration.target_language}, localization.json ${loc.source_lang} -> ${loc.target_lang}`);
    }
  }
  if (plan?.game_id && loc.game_id && loc.game_id !== plan.game_id) {
    detErrors.push(`game_id mismatch: port-plan '${plan.game_id}' vs localization.json '${loc.game_id}'`);
  }
  checks.push(detErrors.length
    ? check("loc.deterministic-rules", "fail",
        `${detErrors.length} deterministic localization error(s): ${detErrors.slice(0, 5).join("; ")}${detErrors.length > 5 ? ` (+${detErrors.length - 5} more)` : ""}`,
        "fix every deterministic error; see references/localization-3pass.md")
    : check("loc.deterministic-rules", "pass",
        `deterministic rules clean for ${verification.total_entries} entr${verification.total_entries === 1 ? "y" : "ies"}`));

  const entries = Array.isArray(loc.entries) ? loc.entries : [];
  const incomplete = entries.filter((e) => ["pass1", "pass2", "pass3"].some((p) => e.status?.[p] !== "done"));
  checks.push(entries.length === 0
    ? check("loc.passes-complete", "fail", "localization.json has no entries; nothing was translated", "extract or author entries, then run all 3 passes")
    : incomplete.length
      ? check("loc.passes-complete", "fail",
          `${incomplete.length}/${entries.length} entries do not have all 3 passes done (e.g. ${incomplete.slice(0, 3).map((e) => e.id).join(", ")})`,
          "complete pass1 (draft), pass2 (naturalization, separate context), pass3 (independent LQA, own context) for every entry")
      : check("loc.passes-complete", "pass", `all ${entries.length} entries have pass1/pass2/pass3 done`));

  const signoff = loc.human_signoff || {};
  if (signoff.approved === true && String(signoff.reviewer || "").trim()) {
    checks.push(check("loc.human-signoff", "pass", `human signoff approved by ${signoff.reviewer}${signoff.date ? ` on ${signoff.date}` : ""}`));
  } else if (signoff.approved === true) {
    checks.push(check("loc.human-signoff", "warn",
      "human_signoff.approved is true but reviewer is empty; an unnamed approval is not a signoff",
      "set human_signoff.reviewer to the human who reviewed the translation"));
  } else {
    checks.push(check("loc.human-signoff", "warn",
      "human_signoff not approved; deterministic checks cannot judge prose quality, so localization is not complete",
      "a human reviews the translation in context, then sets human_signoff.approved=true with reviewer and date"));
  }

  const { missing, violations } = evaluateEvidence(entries);
  if (violations.length) {
    checks.push(check("loc.context-separation", "fail",
      `${violations.length} pass-evidence violation(s): ${violations.slice(0, 5).join("; ")}${violations.length > 5 ? ` (+${violations.length - 5} more)` : ""}`,
      "re-run the offending passes in genuinely separate contexts and record honest pass_evidence"));
  } else if (missing.length) {
    checks.push(check("loc.context-separation", "warn",
      `${missing.length}/${entries.length} entries lack per-pass context evidence (context_id/actor/at/target_sha256); pass separation is unproven`,
      "record pass_evidence for pass1/pass2/pass3 per entry (context_id is self-declared and auditable, not cryptographic proof); portify migrate upgrades schema 1.0 files but never invents evidence"));
  } else {
    checks.push(check("loc.context-separation", "pass",
      "per-pass context evidence present, contexts distinct, timestamps ordered, pass3 hash bound to final target (context_id self-declared)"));
  }

  return { checks, required, declaration, localization: loc, verification, locFile };
}
