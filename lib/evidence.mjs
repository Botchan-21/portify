/**
 * Evidence bundles with Portify-computed T0/T1/T2 trust (v3.9.0).
 *
 * A producer may describe what it observed, but it may not award itself a
 * trust level, signature, gate result, or pass. Portify recomputes the
 * bundle id, re-hashes the subject artifact, checks completeness for
 * negative claims, spot-checks key findings, and only grants T2 when a
 * stored auditable tool-run proves Portify executed a pinned tool.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { canonicalJson, canonicalDigest } from "./canonical-json.mjs";
import { loadSchema, validateAgainstJsonSchema } from "./schema.mjs";
import { loadVerifier, verifyPayload } from "./verifier.mjs";

export const EVIDENCE_SCHEMA_VERSION = "1.0";
export const MAX_EVIDENCE_BUNDLE_BYTES = 5 * 1024 * 1024;
const PORTIFY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FORGED_FIELDS = ["trust_level", "signature", "gate_status", "passed", "playable_ok"];

export function sha256Bytes(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function isInside(child, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function safeJoin(base, rel) {
  if (!rel || path.isAbsolute(rel)) return null;
  const full = path.resolve(base, rel);
  return isInside(full, base) ? full : null;
}

export function hashArtifact(artifactPath) {
  const resolved = path.resolve(artifactPath);
  const stat = fs.lstatSync(resolved);
  if (stat.isSymbolicLink()) throw new Error(`artifact is a symlink; refusing to hash through it: ${resolved}`);
  if (stat.isFile()) {
    const hash = crypto.createHash("sha256");
    const fd = fs.openSync(resolved, "r");
    try {
      const buf = Buffer.alloc(64 * 1024);
      let n;
      while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n));
    } finally {
      fs.closeSync(fd);
    }
    return { kind: "file", name: path.basename(resolved), sha256: hash.digest("hex"), size_bytes: stat.size };
  }
  if (!stat.isDirectory()) throw new Error(`artifact is neither a file nor a directory: ${resolved}`);
  const entries = [];
  let total = 0;
  const walk = (dir, relBase) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) throw new Error(`artifact directory contains a symlink; refusing ambiguous evidence: ${rel}`);
      if (entry.isDirectory()) walk(full, rel);
      else if (entry.isFile()) {
        const data = fs.readFileSync(full);
        total += data.length;
        entries.push({ path: rel, size_bytes: data.length, sha256: sha256Bytes(data) });
      }
    }
  };
  walk(resolved, "");
  return {
    kind: "directory",
    name: path.basename(resolved),
    sha256: canonicalDigest({ kind: "directory", entries }),
    size_bytes: total,
    entries,
  };
}

export function bundleIdentityPayload(bundle) {
  const payload = structuredClone(bundle || {});
  delete payload.bundle_id;
  for (const field of FORGED_FIELDS) delete payload[field];
  delete payload.imported_at;
  delete payload.local_path;
  return payload;
}

export function computeBundleId(bundle) {
  return canonicalDigest(bundleIdentityPayload(bundle));
}

export function validateEvidenceBundle(bundle) {
  const errors = [];
  if (!bundle || typeof bundle !== "object" || Array.isArray(bundle)) return ["evidence bundle is not an object"];
  let bytes = 0;
  try {
    bytes = Buffer.byteLength(canonicalJson(bundle), "utf8");
  } catch (err) {
    errors.push(`bundle is not canonical JSON: ${err.message}`);
  }
  if (bytes > MAX_EVIDENCE_BUNDLE_BYTES) errors.push(`bundle is ${bytes} bytes; limit is ${MAX_EVIDENCE_BUNDLE_BYTES}`);
  for (const field of FORGED_FIELDS) {
    if (field in bundle) errors.push(`producer-supplied ${field} is forged trust metadata and is refused`);
  }
  try {
    errors.push(...validateAgainstJsonSchema(bundle, loadSchema(PORTIFY_ROOT, "evidence-bundle.schema.json")));
  } catch (err) {
    errors.push(`evidence schema unavailable: ${err.message}`);
  }
  if (bundle.schema_version && bundle.schema_version !== EVIDENCE_SCHEMA_VERSION) {
    errors.push(`schema_version ${bundle.schema_version} is newer or unsupported; this CLI understands ${EVIDENCE_SCHEMA_VERSION}`);
  }
  const ids = new Set();
  for (const finding of bundle.findings || []) {
    if (ids.has(finding.evidence_id)) errors.push(`duplicate evidence_id ${finding.evidence_id}`);
    ids.add(finding.evidence_id);
  }
  if (bundle.bundle_id && bundle.bundle_id !== computeBundleId(bundle)) {
    errors.push("bundle_id does not match the canonical bundle contents");
  }
  return [...new Set(errors)];
}

function spotCheckBase(artifactPath) {
  const resolved = path.resolve(artifactPath);
  const stat = fs.lstatSync(resolved);
  return stat.isDirectory() ? resolved : path.dirname(resolved);
}

function runSpotCheck(check, artifactPath) {
  if (!check) return { ok: false, reason: "no spot_check declared" };
  const base = spotCheckBase(artifactPath);
  if (check.kind === "sha256") {
    const actual = hashArtifact(artifactPath).sha256;
    return { ok: actual === check.expected, reason: actual === check.expected ? "subject sha256 matches" : "subject sha256 spot-check mismatch" };
  }
  const full = safeJoin(base, check.path || "");
  if (!full) return { ok: false, reason: `spot-check path escapes the artifact root: ${check.path}` };
  if (!fs.existsSync(full)) return { ok: false, reason: `spot-check path does not exist: ${check.path}` };
  const realBase = fs.realpathSync(base);
  const realFull = fs.realpathSync(full);
  if (!isInside(realFull, realBase)) return { ok: false, reason: `spot-check symlink escapes the artifact root: ${check.path}` };
  if (check.kind === "file-exists") return { ok: true, reason: `spot-check path exists: ${check.path}` };
  const stat = fs.statSync(full);
  if (!stat.isFile()) return { ok: false, reason: `spot-check path is not a file: ${check.path}` };
  if (stat.size > 16 * 1024 * 1024) return { ok: false, reason: `spot-check file is too large: ${check.path}` };
  const text = fs.readFileSync(full, "utf8");
  if (check.kind === "file-contains") {
    const ok = typeof check.pattern === "string" && check.pattern.length > 0 && text.includes(check.pattern);
    return { ok, reason: ok ? `spot-check pattern found in ${check.path}` : `spot-check pattern absent from ${check.path}` };
  }
  if (check.kind === "json-field") {
    try {
      let cur = JSON.parse(text);
      for (const part of String(check.field || "").split(".").filter(Boolean)) cur = cur?.[part];
      const ok = cur === check.expected;
      return { ok, reason: ok ? `spot-check JSON field ${check.field} matches` : `spot-check JSON field ${check.field} mismatch` };
    } catch (err) {
      return { ok: false, reason: `spot-check JSON is unreadable: ${err.message}` };
    }
  }
  return { ok: false, reason: `unknown spot-check kind ${check.kind}` };
}

export function toolRunDigest(run) {
  const payload = structuredClone(run || {});
  delete payload.run_id;
  delete payload.started_at;
  delete payload.duration_ms;
  if (payload.signature) delete payload.signature.signed_at;
  return canonicalDigest(payload);
}

export function validateToolRun(run) {
  const errors = [];
  if (!run || typeof run !== "object" || Array.isArray(run)) return ["tool-run is not an object"];
  try {
    errors.push(...validateAgainstJsonSchema(run, loadSchema(PORTIFY_ROOT, "tool-run.schema.json")));
  } catch (err) {
    errors.push(`tool-run schema unavailable: ${err.message}`);
  }
  if (run.schema_version && run.schema_version !== EVIDENCE_SCHEMA_VERSION) {
    errors.push(`tool-run schema_version ${run.schema_version} is unsupported`);
  }
  if (run.run_id && run.run_id !== toolRunDigest(run)) errors.push("tool-run run_id does not match its canonical contents");
  return [...new Set(errors)];
}

function loadToolRun(projectDir, ref) {
  if (!projectDir || !ref) return null;
  const file = path.join(projectDir, "evidence", "tool-runs", `${ref}.json`);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function trustRank(level) {
  return { T0: 0, T1: 1, T2: 2 }[level] ?? 0;
}

export function assessEvidenceBundle(bundle, { artifactPath = null, projectDir = null, toolRun = null, capTrust = null, requireSigned = false } = {}) {
  const reasons = [];
  const checks = [];
  const errors = validateEvidenceBundle(bundle);
  const bundleId = bundle && typeof bundle === "object" ? computeBundleId(bundle) : null;
  if (errors.length) {
    reasons.push(...errors);
    checks.push({ id: "evidence.schema", status: "fail", message: errors.join("; ") });
    return { bundle_id: bundleId, trust_level: "T0", reasons, checks, artifact: null };
  }
  checks.push({ id: "evidence.schema", status: "pass", message: "Evidence bundle schema and canonical id are valid" });

  let artifact = null;
  if (!artifactPath) {
    reasons.push("subject artifact was not supplied for re-hashing");
    checks.push({ id: "evidence.freshness", status: "fail", message: "Subject artifact was not supplied for re-hashing" });
    return { bundle_id: bundleId, trust_level: "T0", reasons, checks, artifact };
  }
  try {
    artifact = hashArtifact(artifactPath);
  } catch (err) {
    reasons.push(err.message);
    checks.push({ id: "evidence.freshness", status: "fail", message: err.message });
    return { bundle_id: bundleId, trust_level: "T0", reasons, checks, artifact };
  }
  const hashOk = artifact.sha256 === bundle.subject.sha256 && artifact.size_bytes === bundle.subject.size_bytes && artifact.kind === bundle.subject.kind;
  checks.push({
    id: "evidence.freshness",
    status: hashOk ? "pass" : "fail",
    message: hashOk ? "Subject artifact hash and size match the bundle" : "Subject artifact hash, size, or kind does not match the bundle",
  });
  if (!hashOk) {
    reasons.push("subject artifact hash/size/kind mismatch");
    return { bundle_id: bundleId, trust_level: "T0", reasons, checks, artifact };
  }

  const negative = bundle.findings.filter((f) => f.claim_type === "negative");
  const completenessOk =
    negative.length === 0 ||
    (bundle.completeness.complete === true &&
      bundle.completeness.scope.trim().length > 0 &&
      bundle.completeness.included.length > 0 &&
      bundle.completeness.excluded.every((x) => x.reason.trim().length > 0));
  checks.push({
    id: "evidence.complete",
    status: completenessOk ? "pass" : "fail",
    message: completenessOk ? "Completeness bounds support the claims made" : "Negative claim lacks a complete search bound",
  });
  if (!completenessOk) {
    reasons.push("negative claim without complete search bound");
    return { bundle_id: bundleId, trust_level: "T0", reasons, checks, artifact };
  }

  let spotPassed = 0;
  const spotFailures = [];
  for (const finding of bundle.findings) {
    if (!finding.spot_check) continue;
    const result = runSpotCheck(finding.spot_check, artifactPath);
    if (result.ok) spotPassed++;
    else spotFailures.push(`${finding.evidence_id}: ${result.reason}`);
  }
  checks.push({
    id: "evidence.spot-check",
    status: spotFailures.length ? "fail" : spotPassed ? "pass" : "warn",
    message: spotFailures.length ? spotFailures.join("; ") : spotPassed ? `${spotPassed} spot-check(s) passed` : "No spot-check declared",
  });
  if (spotFailures.length) {
    reasons.push(...spotFailures);
    return { bundle_id: bundleId, trust_level: "T0", reasons, checks, artifact };
  }
  if (!spotPassed) {
    reasons.push("no key claim was independently spot-checked");
    return { bundle_id: bundleId, trust_level: "T0", reasons, checks, artifact };
  }

  const run = toolRun || loadToolRun(projectDir, bundle.tool_run_ref);
  let trust = "T1";
  if (bundle.producer.mode === "M2" || bundle.tool_run_ref) {
    const runErrors = run ? validateToolRun(run) : ["tool-run referenced by the bundle is missing"];
    const runMatches =
      run &&
      runErrors.length === 0 &&
      run.tool_id === bundle.producer.tool_id &&
      run.tool_version === bundle.producer.tool_version &&
      run.input.sha256 === bundle.subject.sha256 &&
      run.input.unchanged === true &&
      run.exit_code === 0 &&
      // The adapter trust ceiling is binding downstream: a T1-capped or
      // failed run (e.g. exit 0 but output contract rejected) can never be
      // promoted to T2 by wrapping it in an evidence bundle.
      run.trust_level === "T2" &&
      !run.failure &&
      run.output_inventory?.valid !== false &&
      (!run.bundle_id || run.bundle_id === bundleId);
    if (runMatches) {
      trust = "T2";
      checks.push({ id: "tools.provenance", status: "pass", message: `Auditable tool-run ${run.run_id.slice(0, 16)}... proves pinned execution` });
      if (requireSigned) {
        let signatureValid = false;
        if (run.signature.status === "signed" && run.signature.value && projectDir) {
          const record = loadVerifier(projectDir);
          if (record?.public_key_pem) {
            const payload = { ...run };
            delete payload.run_id;
            delete payload.signature;
            try { signatureValid = verifyPayload(record.public_key_pem, payload, run.signature.value); } catch { signatureValid = false; }
          }
        }
        if (!signatureValid) {
          trust = "T1";
          reasons.push("signed T2 was required but the tool-run signature did not verify");
          checks.push({ id: "evidence.signature", status: "warn", message: "Signed T2 required; signature missing or invalid, capped at T1" });
        }
      }
    } else {
      reasons.push(`M2/tool-run provenance did not verify: ${runErrors.join("; ") || "tool, version, input, exit, or bundle linkage mismatch"}`);
      checks.push({ id: "tools.provenance", status: "warn", message: "Tool-run provenance did not verify; capped at T1" });
    }
  } else {
    checks.push({ id: "tools.provenance", status: "warn", message: "Agent/imported evidence is capped at T1" });
  }
  if (capTrust && trustRank(trust) > trustRank(capTrust)) {
    reasons.push(`trust capped at ${capTrust} by adapter policy`);
    trust = capTrust;
  }
  checks.push({ id: "evidence.trust", status: trust === "T2" ? "pass" : "warn", message: `Computed trust level ${trust}` });
  return { bundle_id: bundleId, trust_level: trust, reasons, checks, artifact, tool_run_ref: bundle.tool_run_ref || run?.run_id || null };
}

function evidenceDirs(projectDir) {
  const base = path.join(projectDir, "evidence");
  return {
    base,
    bundles: path.join(base, "bundles"),
    imports: path.join(base, "imports"),
    toolRuns: path.join(base, "tool-runs"),
    index: path.join(base, "index.json"),
  };
}

function readIndex(projectDir) {
  const { index } = evidenceDirs(projectDir);
  if (!fs.existsSync(index)) return { schema_version: EVIDENCE_SCHEMA_VERSION, bundles: [] };
  const parsed = JSON.parse(fs.readFileSync(index, "utf8"));
  if (!Array.isArray(parsed.bundles)) parsed.bundles = [];
  return parsed;
}

function assessmentDigest(assessment) {
  const payload = structuredClone(assessment);
  delete payload.assessment_digest;
  delete payload.assessed_at;
  return canonicalDigest(payload);
}

export function importEvidenceBundle(projectDir, bundle, { artifactPath = null, toolRun = null, capTrust = null, requireSigned = false } = {}) {
  const assessmentCore = assessEvidenceBundle(bundle, { artifactPath, projectDir, toolRun, capTrust, requireSigned });
  const dirs = evidenceDirs(projectDir);
  fs.mkdirSync(dirs.bundles, { recursive: true });
  fs.mkdirSync(dirs.imports, { recursive: true });
  fs.mkdirSync(dirs.toolRuns, { recursive: true });
  const bundleId = assessmentCore.bundle_id;
  if (!bundleId) throw new Error("cannot import a bundle without a computable id");
  const storedBundle = { ...structuredClone(bundle), bundle_id: bundleId };
  const bundleFile = path.join(dirs.bundles, `${bundleId}.json`);
  if (fs.existsSync(bundleFile)) {
    const existing = JSON.parse(fs.readFileSync(bundleFile, "utf8"));
    if (canonicalJson(existing) !== canonicalJson(storedBundle)) {
      throw new Error(`evidence bundle id collision with different contents: ${bundleId}`);
    }
  } else {
    fs.writeFileSync(bundleFile, JSON.stringify(storedBundle, null, 2) + "\n", "utf8");
  }
  const assessment = {
    schema_version: EVIDENCE_SCHEMA_VERSION,
    bundle_id: bundleId,
    trust_level: assessmentCore.trust_level,
    reasons: assessmentCore.reasons,
    checks: assessmentCore.checks,
    subject: storedBundle.subject,
    producer: storedBundle.producer,
    evidence_ids: (storedBundle.findings || []).map((f) => f.evidence_id),
    tool_run_ref: assessmentCore.tool_run_ref || storedBundle.tool_run_ref || null,
    assessed_at: new Date().toISOString(),
  };
  assessment.assessment_digest = assessmentDigest(assessment);
  fs.writeFileSync(path.join(dirs.imports, `${bundleId}.json`), JSON.stringify(assessment, null, 2) + "\n", "utf8");
  const index = readIndex(projectDir);
  index.schema_version = EVIDENCE_SCHEMA_VERSION;
  index.bundles = index.bundles.filter((b) => b.bundle_id !== bundleId);
  index.bundles.push({
    bundle_id: bundleId,
    trust_level: assessment.trust_level,
    subject_sha256: storedBundle.subject.sha256,
    producer: storedBundle.producer,
    evidence_ids: assessment.evidence_ids,
    bundle_file: `evidence/bundles/${bundleId}.json`,
    assessment_file: `evidence/imports/${bundleId}.json`,
    tool_run_ref: assessment.tool_run_ref,
    imported_at: assessment.assessed_at,
  });
  index.bundles.sort((a, b) => a.bundle_id.localeCompare(b.bundle_id));
  fs.writeFileSync(dirs.index, JSON.stringify(index, null, 2) + "\n", "utf8");
  return { bundle: storedBundle, assessment, index };
}

export function listEvidence(projectDir) {
  return readIndex(projectDir);
}

export function showEvidence(projectDir, bundleId) {
  const dirs = evidenceDirs(projectDir);
  const bundleFile = path.join(dirs.bundles, `${bundleId}.json`);
  const assessmentFile = path.join(dirs.imports, `${bundleId}.json`);
  if (!fs.existsSync(bundleFile)) return null;
  return {
    bundle: JSON.parse(fs.readFileSync(bundleFile, "utf8")),
    assessment: fs.existsSync(assessmentFile) ? JSON.parse(fs.readFileSync(assessmentFile, "utf8")) : null,
  };
}

export function verifyEvidenceStore(projectDir, { artifactPath = null, bundleId = null, requireSigned = false } = {}) {
  const dirs = evidenceDirs(projectDir);
  const checks = [];
  const errors = [];
  if (!fs.existsSync(dirs.index)) {
    return { ok: false, checks: [{ id: "evidence.complete", status: "fail", message: "No evidence/index.json in project" }], bundles: [], errors: ["missing evidence index"] };
  }
  let index;
  try {
    index = readIndex(projectDir);
  } catch (err) {
    return { ok: false, checks: [{ id: "evidence.complete", status: "fail", message: err.message }], bundles: [], errors: [err.message] };
  }
  if (index.schema_version !== EVIDENCE_SCHEMA_VERSION) errors.push(`evidence index schema ${index.schema_version} is unsupported`);
  const selected = bundleId ? index.bundles.filter((b) => b.bundle_id === bundleId) : index.bundles;
  if (bundleId && selected.length === 0) errors.push(`evidence bundle not found: ${bundleId}`);
  const bundles = [];
  for (const entry of selected) {
    const shown = showEvidence(projectDir, entry.bundle_id);
    if (!shown) {
      errors.push(`stored bundle missing: ${entry.bundle_id}`);
      continue;
    }
    const { bundle, assessment } = shown;
    const computed = computeBundleId(bundle);
    if (computed !== entry.bundle_id || bundle.bundle_id !== entry.bundle_id) {
      errors.push(`stored bundle was edited after import: ${entry.bundle_id}`);
    }
    if (!assessment) errors.push(`stored assessment missing: ${entry.bundle_id}`);
    else if (assessment.assessment_digest !== assessmentDigest(assessment)) {
      errors.push(`stored assessment was edited after import: ${entry.bundle_id}`);
    }
    let trust = assessment?.trust_level || "T0";
    if (artifactPath) {
      const reassessed = assessEvidenceBundle(bundle, { artifactPath, projectDir, requireSigned });
      if (reassessed.trust_level === "T0" && trust !== "T0") {
        errors.push(`evidence is stale or contradicted for ${entry.bundle_id}: ${reassessed.reasons.join("; ")}`);
        trust = "T0";
      }
    }
    bundles.push({ bundle_id: entry.bundle_id, trust_level: trust, evidence_ids: entry.evidence_ids || [], producer: bundle.producer, subject: bundle.subject, limitations: bundle.limitations, unknowns: bundle.unknowns });
  }
  checks.push({ id: "evidence.complete", status: errors.length ? "fail" : "pass", message: errors.length ? errors.join("; ") : `${bundles.length} evidence bundle(s) verified` });
  checks.push({ id: "evidence.freshness", status: errors.length ? "fail" : artifactPath ? "pass" : "warn", message: artifactPath ? "Subject artifact re-hashed during verification" : "Bundle integrity verified; subject artifact was not re-hashed" });
  const minTrust = bundles.length ? bundles.map((b) => b.trust_level).sort((a, b) => trustRank(a) - trustRank(b))[0] : "T0";
  checks.push({ id: "evidence.trust", status: minTrust === "T2" ? "pass" : minTrust === "T1" ? "warn" : "fail", message: `Lowest computed trust level ${minTrust}` });
  return { ok: errors.length === 0, checks, bundles, errors };
}

export function summarizeEvidenceStore(projectDir, { requiredEvidenceIds = [] } = {}) {
  const dirs = evidenceDirs(projectDir);
  if (!fs.existsSync(dirs.index)) {
    return { present: false, bundles: [], findings: [], required: requiredEvidenceIds, missing: requiredEvidenceIds };
  }
  const index = readIndex(projectDir);
  const bundles = [];
  const findings = [];
  for (const entry of index.bundles) {
    const shown = showEvidence(projectDir, entry.bundle_id);
    if (!shown) continue;
    const trust = shown.assessment?.trust_level || "T0";
    bundles.push({
      bundle_id: entry.bundle_id,
      trust_level: trust,
      producer: shown.bundle.producer,
      subject: shown.bundle.subject,
      evidence_ids: entry.evidence_ids || [],
      limitations: shown.bundle.limitations,
      unknowns: shown.bundle.unknowns,
      tool_run_ref: entry.tool_run_ref || null,
    });
    for (const finding of shown.bundle.findings || []) {
      findings.push({ ...finding, bundle_id: entry.bundle_id, trust_level: trust });
    }
  }
  const presentIds = new Set(findings.map((f) => f.evidence_id));
  return {
    present: true,
    bundles,
    findings,
    required: requiredEvidenceIds,
    missing: requiredEvidenceIds.filter((id) => !presentIds.has(id)),
  };
}
