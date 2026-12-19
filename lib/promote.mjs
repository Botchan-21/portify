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
