/** Shared evidence checks for doctor/verify/report (v3.9.0 phase 5). */
import fs from "node:fs";
import path from "node:path";
import { summarizeEvidenceStore, verifyEvidenceStore } from "./evidence.mjs";

export function parseRequiredEvidence(args) {
  const raw = args?.["require-evidence"];
  if (raw === undefined || raw === true) return [];
  return String(raw).split(",").map((s) => s.trim()).filter(Boolean);
}

export function evidenceChecks(projectDir, { requiredIds = [], artifactPath = null, requireSigned = false } = {}) {
  const hasStore = fs.existsSync(path.join(projectDir, "evidence", "index.json"));
  const summary = summarizeEvidenceStore(projectDir);
  const checks = [];
  if (!hasStore && requiredIds.length === 0) return { summary, checks, requiredChecks: [], conditional: false };
  const verified = verifyEvidenceStore(projectDir, { artifactPath, requireSigned });
  const byEvidenceId = new Map();
  for (const finding of summary.findings || []) byEvidenceId.set(finding.evidence_id, finding);
  let conditional = false;
  for (const id of requiredIds) {
    const finding = byEvidenceId.get(id);
    if (!finding) {
      checks.push({ id: "evidence.trust", status: "fail", message: `required evidence ${id} is missing from the evidence store` });
      conditional = true;
    } else if (finding.trust_level === "T0") {
      checks.push({ id: "evidence.trust", status: "fail", message: `required evidence ${id} is T0 and cannot support a claim` });
      conditional = true;
    } else if (finding.trust_level === "T1") {
      checks.push({ id: "evidence.trust", status: "warn", message: `required evidence ${id} is T1; imported evidence cannot alone satisfy a required prerequisite` });
      conditional = true;
    } else {
      checks.push({ id: "evidence.trust", status: "pass", message: `required evidence ${id} is T2 for prerequisite ${finding.prerequisite || "unspecified"}` });
    }
  }
  if (requiredIds.length === 0 && summary.bundles.length) {
    const worst = summary.bundles.some((b) => b.trust_level === "T0") ? "warn" : "pass";
    checks.push({
      id: "evidence.trust",
      status: worst,
      message: `evidence store contains ${summary.bundles.length} bundle(s): ${summary.bundles.map((b) => `${b.bundle_id.slice(0, 8)}=${b.trust_level}`).join(", ")}`,
    });
    if (summary.bundles.some((b) => b.trust_level !== "T2")) conditional = true;
  }
  const incompleteNegative = summary.bundles.some((b) =>
    (b.limitations || []).length > 0
  );
  checks.push({
    id: "evidence.complete",
    status: verified.ok ? "pass" : "fail",
    message: verified.ok
      ? `evidence bundles, assessments, and limitations verified${incompleteNegative ? " (limitations present and shown)" : ""}`
      : `evidence store verification failed: ${verified.checks.filter((c) => c.status === "fail").map((c) => c.message).join("; ")}`,
  });
  checks.push({
    id: "evidence.freshness",
    status: artifactPath ? (verified.ok ? "pass" : "fail") : "warn",
    message: artifactPath
      ? (verified.ok ? "evidence subject hash matches the supplied artifact" : "evidence is stale or tampered for the supplied artifact")
      : "evidence freshness was not rechecked against a subject artifact",
  });
  checks.push({
    id: "tools.provenance",
    status: summary.bundles.some((b) => b.trust_level === "T2") ? "pass" : "warn",
    message: summary.bundles.length
      ? `tool provenance recorded for ${summary.bundles.map((b) => `${b.producer.tool_id}@${b.producer.tool_version}/${b.producer.mode}`).join(", ")}`
      : "no tool evidence provenance recorded",
  });
  return {
    summary,
    checks,
    requiredChecks: requiredIds.length ? ["evidence.trust", "evidence.complete"] : [],
    conditional,
    verified,
  };
}

export function attachEvidenceRefs(rankedPaths, summary) {
  const refsByPath = new Map();
  for (const finding of summary?.findings || []) {
    {
      const bundle = { bundle_id: finding.bundle_id, trust_level: finding.trust_level };
      if (!finding.path_family) continue;
      const refs = refsByPath.get(finding.path_family) || [];
      refs.push({
        evidence_id: finding.evidence_id,
        bundle_id: bundle.bundle_id,
        trust_level: bundle.trust_level,
        prerequisite: finding.prerequisite || null,
      });
      refsByPath.set(finding.path_family, refs);
    }
  }
  return (rankedPaths || []).map((ranked) => ({
    ...ranked,
    evidence_refs: refsByPath.get(ranked.path || ranked.id) || [],
  }));
}
