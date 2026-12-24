/** `portify report` */
import fs from "node:fs";
import path from "node:path";
import { readJsonSafe } from "../lib/schema.mjs";
import { createDefaultMatrix, annotateMatrixStaleness, playableProvenanceProblems } from "../lib/matrix.mjs";
import { PORTIFY_ROOT, VERSION, getGitInfo, isCommitStaleForProject, computeReceiptDigest } from "./_shared.mjs";
import { summarizeEvidenceStore } from "../lib/evidence.mjs";

export function cmdReport(args) {
  const projectDir = path.resolve(args.project || ".");
  const outFile = path.resolve(args.out || path.join(projectDir, "portify-dashboard.html"));
  const tplPath = path.join(PORTIFY_ROOT, "assets", "dashboard.template.html");

  if (!fs.existsSync(tplPath)) {
    console.error(`Missing HTML template: ${tplPath}`);
    process.exit(1);
  }

  const plan = readJsonSafe(path.join(projectDir, "port-plan.json")).data || null;
  const profile = readJsonSafe(path.join(projectDir, "port-profile.json")).data || null;
  const controls = readJsonSafe(path.join(projectDir, "controls.json")).data || null;
  const currentGit = getGitInfo(projectDir);

  const receipts = [];
  let invalidCount = 0;
  const rDir = path.join(projectDir, "receipts");
  if (fs.existsSync(rDir)) {
    for (const f of fs.readdirSync(rDir).filter((x) => x.endsWith(".json")).sort()) {
      const r = readJsonSafe(path.join(rDir, f));
      if (!r.ok) continue;
      const expectedDigest = computeReceiptDigest(r.data);
      const validDigest = r.data.digest_sha256 === expectedDigest;
      const isStale =
        validDigest && isCommitStaleForProject(projectDir, r.data.repo_commit, currentGit.commit);
      const integrity = !validDigest ? "INVALID" : isStale ? "STALE" : "VALID";
      if (!validDigest) invalidCount++;
      receipts.push({ file: f, integrity, ...r.data });
    }
  }

  const matrixRes = readJsonSafe(path.join(projectDir, "verification-matrix.json"));
  const rawMatrix = matrixRes.ok ? matrixRes.data : createDefaultMatrix(plan?.game_id || "unknown", currentGit.commit);
  const matrix = annotateMatrixStaleness(rawMatrix, (recCommit) =>
    isCommitStaleForProject(projectDir, recCommit, currentGit.commit)
  );
  const doctorReceipt = receipts.find((r) => r.command === "doctor");
  const matchedPatterns = doctorReceipt?.matched_patterns || [];
  const locRes = readJsonSafe(path.join(projectDir, "localization.json"));
  const localization = locRes.ok
    ? (() => {
        const entries = locRes.data.entries || [];
        const chunks = locRes.data.chunks || [];
        const units = [...entries, ...chunks];
        const passDone = (p) => units.filter((u) => u.status?.[p] === "done").length;
        const represented = entries.length + chunks.reduce((n, c) => n + (Number(c.string_count) || 0), 0);
        const detected = locRes.data.extraction?.detected_strings ?? locRes.data.coverage?.detected_total ?? null;
        return {
          source_lang: locRes.data.source_lang,
          target_lang: locRes.data.target_lang,
          pass3_mode: locRes.data.pass3_mode || "pass3_layout_lqa",
          total_entries: entries.length,
          total_chunks: chunks.length,
          passes: { pass1: passDone("pass1"), pass2: passDone("pass2"), pass3: passDone("pass3"), total_units: units.length },
          coverage: detected === null
            ? { detected: null, represented, status: "unknown: no detected-string total declared" }
            : { detected, represented, status: represented >= detected ? "complete" : `incomplete: ${detected - represented} detected strings uncovered` },
          text_images: (locRes.data.text_images || []).length,
          human_signoff: locRes.data.human_signoff || { approved: false },
        };
      })()
    : null;
  const unmeasuredGates = Object.entries(matrix.gates || {})
    .filter(([, g]) => g.status === "not_run")
    .map(([name]) => name);

  const payload = {
    generated_at: new Date().toISOString(),
    portify_version: VERSION,
    plan,
    profile,
    controls,
    matrix,
    localization,
    unmeasured_gates: unmeasuredGates,
    provenance_problems: playableProvenanceProblems(matrix),
    matched_patterns: matchedPatterns,
    evidence_summary: summarizeEvidenceStore(projectDir),
    receipts,
  };

  const tpl = fs.readFileSync(tplPath, "utf8");
  const safeJson = JSON.stringify(payload)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
  const html = tpl.replace("/*__PORTIFY_DATA__*/null", () => safeJson);

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, html, "utf8");
  console.log(`[portify report] Interactive dashboard generated: ${outFile}`);
  if (invalidCount > 0) {
    console.warn(`[portify report] WARNING: ${invalidCount} receipt(s) failed SHA-256 digest verification and were flagged INVALID.`);
  }
}
