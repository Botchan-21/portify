/**
 * Claims lint (v3.2.0 phase 5).
 *
 * Porting reports drift toward optimism: "playable", "fully working",
 * "100% complete" appear in notes long before a gate receipt supports
 * them. This lint scans the project's own documents for strong claims and
 * checks them against receipts. A claim the receipts do not support is a
 * finding, with the file and line — not a style opinion.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { summarizeEvidenceStore } from "./evidence.mjs";

export const CLAIM_PATTERNS = [
  { id: "playable", pattern: /\b(playable|fully playable|playable end[- ]to[- ]end)\b/i, needs: "verify" },
  { id: "smooth", pattern: /\b(smooth|lag[- ]free|buttery|60\s?fps|120\s?fps)\b/i, needs: "verify" },
  { id: "complete", pattern: /\b(100%\s*(complete|done|working)|fully (working|complete|functional)|port (is )?complete|complete port)\b/i, needs: "verify" },
  { id: "all-passing", pattern: /\b(all (tests|checks|gates) pass(ing|ed)?|everything passes)\b/i, needs: "verify" },
  { id: "no-issues", pattern: /\b(no (known )?(issues|bugs|blockers)|bug[- ]free)\b/i, needs: "verify" },
  { id: "release-ready", pattern: /\b(release[- ]ready|ready to (ship|release)|ship it)\b/i, needs: "signoff" },
  { id: "localization-complete", pattern: /\b(localization (is )?(complete|done|finished)|fully localized|translation (is )?(complete|done|finished))\b/i, needs: "loc" },
];

const NEGATION = /\b(not|never|no longer|isn't|is not|aren't|until|before|once|when|if|goal|target|aim)\b[^.]{0,40}$/i;

function readReceipt(projectDir, name) {
  const file = path.join(projectDir, "receipts", name);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export function claimSupport(projectDir) {
  const verify = readReceipt(projectDir, "gate-verify.json");
  const profileFile = path.join(projectDir, "port-profile.json");
  let humanSignoff = false;
  try {
    const profile = JSON.parse(fs.readFileSync(profileFile, "utf8"));
    humanSignoff = Boolean(profile.human_signoff?.signed_by || profile.human_signoff === true);
  } catch {}
  const evidenceIds = new Set();
  try {
    for (const finding of summarizeEvidenceStore(projectDir).findings) {
      if (finding.trust_level !== "T0") evidenceIds.add(finding.evidence_id);
    }
  } catch {}
  // Localization claim support (v3.10.0): gate-loc PASSED, bound by hash
  // to the current localization.json, with named human signoff.
  let locSupported = false;
  let locResult = null;
  try {
    const gateLoc = readReceipt(projectDir, "gate-loc.json");
    locResult = gateLoc?.result || null;
    const locFile = path.join(projectDir, "localization.json");
    if (gateLoc?.result === "PASSED" && fs.existsSync(locFile)) {
      const locBytes = fs.readFileSync(locFile);
      const locSha = crypto.createHash("sha256").update(locBytes).digest("hex");
      const loc = JSON.parse(locBytes.toString("utf8"));
      locSupported = gateLoc.localization_sha256 === locSha
        && loc.human_signoff?.approved === true
        && Boolean(String(loc.human_signoff?.reviewer || "").trim());
    }
  } catch {}
  return {
    verify_passed: verify?.result === "PASSED",
    loc_supported: locSupported,
    loc_result: locResult,
    verify_result: verify?.result || null,
    human_signoff: humanSignoff,
    evidence_ids: [...evidenceIds],
  };
}

function documentFiles(projectDir) {
  const files = [];
  for (const entry of fs.existsSync(projectDir) ? fs.readdirSync(projectDir, { withFileTypes: true }) : []) {
    if (entry.isFile() && /\.md$/i.test(entry.name)) files.push(entry.name);
  }
  const frontier = path.join(projectDir, "frontier");
  if (fs.existsSync(frontier)) {
    for (const entry of fs.readdirSync(frontier, { withFileTypes: true })) {
      if (entry.isFile() && /\.md$/i.test(entry.name)) files.push(path.join("frontier", entry.name));
    }
  }
  return files.sort();
}

/**
 * Scan project documents for unsupported strong claims.
 * Returns { findings: [{file, line, claim, text, reason}], support }.
 */
export function lintClaims(projectDir) {
  const support = claimSupport(projectDir);
  const findings = [];
  for (const rel of documentFiles(projectDir)) {
    const text = fs.readFileSync(path.join(projectDir, rel), "utf8");
    const lines = text.split(/\r?\n/);
    lines.forEach((line, index) => {
      if (/^\s*(path_decision|selected_path|binary_claim)\s*:/i.test(line)) {
        const cited = [...line.matchAll(/Evidence:\s*([A-Za-z0-9._-]+)/g)].map((m) => m[1]);
        const supported = cited.length > 0 && cited.every((id) => support.evidence_ids.includes(id));
        if (!supported) {
          findings.push({
            file: rel,
            line: index + 1,
            claim: "structured-evidence",
            text: line.trim(),
            reason: "structured path/binary claim must cite an existing non-T0 Evidence ID (Evidence: <id>)",
          });
        }
      }
      for (const claim of CLAIM_PATTERNS) {
        const match = claim.pattern.exec(line);
        if (!match) continue;
        const before = line.slice(0, match.index);
        if (NEGATION.test(before)) continue;
        const supported = claim.needs === "signoff"
          ? support.verify_passed && support.human_signoff
          : claim.needs === "loc"
            ? support.loc_supported
            : support.verify_passed;
        if (!supported) {
          findings.push({
            file: rel,
            line: index + 1,
            claim: claim.id,
            text: line.trim().slice(0, 160),
            reason: claim.needs === "signoff"
              ? `release claim needs gate-verify PASSED (currently ${support.verify_result || "no receipt"}) and human_signoff (currently ${support.human_signoff ? "present" : "absent"})`
              : claim.needs === "loc"
                ? `localization claim needs gate-loc PASSED bound to the current localization.json with named human signoff (currently ${support.loc_result || "no gate-loc receipt"})`
                : `claim needs gate-verify PASSED (currently ${support.verify_result || "no receipt"})`,
          });
        }
      }
    });
  }
  return { findings, support };
}

const TEMPLATE_STRONG_CLAIM = /\b(battle-tested|verified end[- ]to[- ]end|proven|guaranteed|fully working)\b|100%/i;

/**
 * Template README claims lint (v3.11.0): the repo's own shell templates
 * were exempt from the honesty rule claims lint applies to projects.
 * Every strong claim line in templates/shells/*\/README.md must carry a
 * [test:<id>] marker naming its evidence or an explicit UNVERIFIED
 * marker. Returns findings [{file, line, claim, text, reason}].
 */
export function lintTemplateClaims(portifyRoot, onlyTemplate = null) {
  const findings = [];
  const shellsDir = path.join(portifyRoot, "templates", "shells");
  if (!fs.existsSync(shellsDir)) return findings;
  for (const entry of fs.readdirSync(shellsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    if (onlyTemplate && entry.name !== onlyTemplate) continue;
    const readme = path.join(shellsDir, entry.name, "README.md");
    if (!fs.existsSync(readme)) continue;
    const lines = fs.readFileSync(readme, "utf8").split(/\r?\n/);
    lines.forEach((line, index) => {
      if (!TEMPLATE_STRONG_CLAIM.test(line)) return;
      if (/\[test:[A-Za-z0-9._-]+\]/.test(line) || /\bUNVERIFIED\b/.test(line)) return;
      findings.push({
        file: `templates/shells/${entry.name}/README.md`,
        line: index + 1,
        claim: "template-strong-claim",
        text: line.trim().slice(0, 160),
        reason: "strong template claim needs a [test:<id>] evidence marker or an explicit UNVERIFIED marker",
      });
    });
  }
  return findings;
}
