/**
 * Promotion candidates (v3.3.0 phase 1).
 *
 * Cross-port memory is only as trustworthy as what enters it. A finding
 * becomes a promotion candidate only when an experiment was confirmed by a
 * locked oracle — signed when a verifier exists. This module is read-only:
 * it assesses eligibility and explains ineligibility. Writing memory is a
 * later phase and requires explicit human approval.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadFrontierState } from "./frontier-ledger.mjs";
import { loadOracles, getOracle, loadVerdicts } from "./oracle.mjs";
import { loadVerifier, verifyVerdictSignature } from "./verifier.mjs";
import { addMemoryEntry, validateMemoryEntry } from "./memory.mjs";

export function promotionHash({ flips, hypothesis }) {
  return crypto
    .createHash("sha256")
    .update(`${flips || ""}\n${hypothesis || ""}`)
    .digest("hex");
}

function projectPathFamily(projectDir) {
  try {
    const profile = JSON.parse(fs.readFileSync(path.join(projectDir, "port-profile.json"), "utf8"));
    return profile.plan?.selected_path || profile.selected_path || null;
  } catch {
    return null;
  }
}

function projectId(projectDir) {
  try {
    const profile = JSON.parse(fs.readFileSync(path.join(projectDir, "port-profile.json"), "utf8"));
    return profile.id || profile.game?.id || path.basename(path.resolve(projectDir));
  } catch {
    return path.basename(path.resolve(projectDir));
  }
}

/**
 * Assess every resolved experiment for promotion eligibility.
 * Returns { candidates, ineligible } with reasons for the latter.
 */
export function promotionCandidates(projectDir) {
  const state = loadFrontierState(projectDir);
  const entries = state.entries || [];
  const registry = loadOracles(projectDir);
  const verdicts = loadVerdicts(projectDir);
  const verifier = loadVerifier(projectDir);
  const pathFamily = projectPathFamily(projectDir);
  const blockerList = Array.isArray(state.blockers) ? state.blockers : state.blockers?.blockers || [];
  const blockers = new Map(blockerList.map((b) => [b.id, b]));

  const planned = new Map();
  for (const entry of entries) {
    if (entry.type === "experiment" || entry.hypothesis) planned.set(entry.seq, entry);
  }

  const candidates = [];
  const ineligible = [];

  for (const entry of entries) {
    const isResolution = entry.type === "resolution" || entry.resolves !== undefined;
    if (!isResolution) continue;
    const experiment = planned.get(entry.resolves);
    const base = {
      experiment_seq: entry.resolves,
      result: entry.result,
    };
    if (!experiment) {
      ineligible.push({ ...base, reason: "resolution references an unknown experiment" });
      continue;
    }
    if (entry.result !== "confirmed") {
      ineligible.push({ ...base, reason: `result is ${entry.result}; only confirmed findings promote` });
      continue;
    }
    const oracle = getOracle(registry, experiment.oracle);
    if (!oracle?.locked) {
      ineligible.push({ ...base, reason: `oracle ${experiment.oracle} is not locked` });
      continue;
    }
    const passing = verdicts.filter(
      (v) =>
        v.oracle === oracle.id &&
        v.lock_hash === oracle.lock_hash &&
        v.result === "pass" &&
        (!experiment.timestamp || v.timestamp >= experiment.timestamp)
    );
    if (passing.length === 0) {
      ineligible.push({ ...base, reason: `no passing verdict from locked oracle ${oracle.id} after the experiment was planned` });
      continue;
    }
    let signedVerdict = null;
    if (verifier) {
      signedVerdict = passing.find((v) => verifyVerdictSignature(verifier, v).ok) || null;
      if (!signedVerdict) {
        ineligible.push({ ...base, reason: "verifier exists but no passing verdict carries a valid signature" });
        continue;
      }
    }
    const blocker = blockers.get(experiment.blocker);
    candidates.push({
      experiment_seq: entry.resolves,
      promotion_hash: promotionHash(experiment),
      blocker: experiment.blocker,
      blocker_class: blocker?.class || blocker?.kind || null,
      path_family: pathFamily,
      level: experiment.level,
      assumption_flipped: experiment.flips,
      hypothesis: experiment.hypothesis,
      predicted_outcome: experiment.predicted_outcome || null,
      observed: entry.observed || null,
      lesson: entry.lesson || null,
      oracle: oracle.id,
      oracle_lock_hash: oracle.lock_hash,
      signed: Boolean(signedVerdict),
      signer_fingerprint: signedVerdict?.signer_fingerprint || null,
      provenance: {
        project: projectId(projectDir),
        experiment_seq: entry.resolves,
        planned_at: experiment.timestamp || null,
        resolved_at: entry.timestamp || null,
      },
    });
  }

  return { candidates, ineligible };
}


/**
 * Promote one eligible candidate into memory (T3) or a repo pattern
 * proposal (T2). Human approval is mandatory and recorded in provenance;
 * there is no automatic promotion path.
 */
export function applyPromotion(projectDir, { experimentSeq, to = "memory", approvedBy = null, memoryDir = undefined } = {}) {
  if (!approvedBy) {
    return { ok: false, errors: ["promotion requires explicit human approval: pass --approved-by <name>"] };
  }
  if (!["memory", "pattern"].includes(to)) {
    return { ok: false, errors: ["--to must be memory or pattern"] };
  }
  const { candidates, ineligible } = promotionCandidates(projectDir);
  const candidate = candidates.find((c) => c.experiment_seq === experimentSeq);
  if (!candidate) {
    const why = ineligible.find((i) => i.experiment_seq === experimentSeq);
    return {
      ok: false,
      errors: [why ? `experiment ${experimentSeq} is not promotable: ${why.reason}` : `no resolved experiment ${experimentSeq} in this project`],
    };
  }
  const entry = {
    tier: to === "memory" ? "T3" : "T2",
    path_family: candidate.path_family,
    blocker: candidate.blocker,
    blocker_class: candidate.blocker_class,
    level: candidate.level,
    assumption_flipped: candidate.assumption_flipped,
    hypothesis: candidate.hypothesis,
    resolution: candidate.lesson || candidate.observed || candidate.hypothesis,
    promotion_hash: candidate.promotion_hash,
    provenance: {
      ...candidate.provenance,
      approved_by: approvedBy,
      oracle: candidate.oracle,
      oracle_lock_hash: candidate.oracle_lock_hash,
      signer_fingerprint: candidate.signer_fingerprint,
    },
  };
  if (to === "memory") {
    const result = addMemoryEntry(entry, memoryDir ? { dir: memoryDir } : {});
    if (!result.ok) return result;
    return { ok: true, entry: result.entry, destination: "memory" };
  }
  // T2 pattern proposal inside the project, to be reviewed via normal PR.
  const full = {
    schema_version: "1.0",
    status: "active",
    created_at: new Date().toISOString(),
    ...entry,
  };
  const errors = validateMemoryEntry(full);
  if (errors.length) return { ok: false, errors };
  const patternsDir = path.join(projectDir, "patterns");
  const file = path.join(patternsDir, "promoted.json");
  let registry = { schema_version: "1.0", patterns: [] };
  if (fs.existsSync(file)) {
    try { registry = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
  }
  if ((registry.patterns || []).some((p) => p.promotion_hash === full.promotion_hash)) {
    return { ok: false, errors: [`duplicate pattern: promotion_hash ${full.promotion_hash.slice(0, 16)}... already proposed`] };
  }
  registry.patterns = [...(registry.patterns || []), full];
  fs.mkdirSync(patternsDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(registry, null, 2) + "\n", "utf8");
  return { ok: true, entry: full, destination: "pattern", file: "patterns/promoted.json" };
}
