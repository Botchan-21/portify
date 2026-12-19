/**
 * Frontier Bench (v3.3.0 phase 4).
 *
 * Synthetic, deterministic scenarios that score the frontier system's
 * refusal and integrity behavior: governor locks, anti-loop rules,
 * prediction discipline, verdict signature tampering, gate expiry,
 * claims lint, promotion eligibility, and memory approval.
 *
 * No game assets, no network, no randomness. The bench measures whether
 * the guardrails refuse what they must refuse — not whether a real port
 * succeeds. A governor loosened to pass its own bench would score worse
 * here, because most scenarios expect rejection.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defaultBudget, governExperiment } from "./frontier-ledger.mjs";
import { initVerifier, loadVerifier, signVerdict, verifyVerdictSignature } from "./verifier.mjs";
import { gateStatus, policyHash } from "./sandbox-escape.mjs";
import { defaultSandboxPolicy } from "./sandbox.mjs";
import { lintClaims } from "./claims.mjs";
import { applyPromotion } from "./promote.mjs";
import { addMemoryEntry } from "./memory.mjs";

const BLOCKERS = [{ id: "B-001", status: "FRONTIER", claim: "synthetic blocker" }];

function proposal(overrides = {}) {
  return {
    blocker: "B-001",
    level: "L1",
    hypothesis: "the format assumption is wrong",
    flips: "A-01",
    predicted_outcome: "oracle passes",
    oracle: "O-bench",
    ...overrides,
  };
}

function state(entries = [], budget = defaultBudget()) {
  return { blockers: BLOCKERS, budget, entries };
}

function refutedPair() {
  return [
    { seq: 1, blocker: "B-001", hypothesis: "the format assumption is wrong", flips: "A-01", level: "L1", oracle: "O-bench", result: "planned" },
    { seq: 2, blocker: "B-001", hypothesis: "the format assumption is wrong", flips: "A-01", level: "L1", oracle: "O-bench", result: "refuted", resolves: 1 },
  ];
}

export const BENCH_SCENARIOS = [
  {
    id: "governor.l3-locked",
    description: "L3 experiment is refused while the sandbox gate has not passed",
    run: () => !governExperiment(state(), proposal({ level: "L3" })).ok,
  },
  {
    id: "governor.l3-unlocked-with-gate",
    description: "L3 experiment is accepted when gate evidence passed",
    run: () => governExperiment(state([], { ...defaultBudget(), sandbox_gate_passed: true }), proposal({ level: "L3" })).ok,
  },
  {
    id: "governor.prediction-required",
    description: "Experiment without a predicted outcome is refused",
    run: () => !governExperiment(state(), proposal({ predicted_outcome: null })).ok,
  },
  {
    id: "governor.oracle-required",
    description: "Experiment without a judging oracle is refused",
    run: () => !governExperiment(state(), proposal({ oracle: null })).ok,
  },
  {
    id: "governor.anti-loop-refuted-variant",
    description: "Repeating a refuted hypothesis without a new fact is refused",
    run: () => !governExperiment(state(refutedPair()), proposal()).ok,
  },
  {
    id: "governor.new-fact-allows-variant",
    description: "A refuted variant with a new observed fact is accepted",
    run: () => governExperiment(state(refutedPair()), proposal({ new_fact: "trace shows a different header" })).ok,
  },
  {
    id: "governor.budget-cap",
    description: "Experiment exceeding the level minute budget is refused",
    run: () => !governExperiment(state(), proposal({ cost: { minutes: 100000, steps: 0 } })).ok,
  },
  {
    id: "verifier.tampered-verdict-rejected",
    description: "A signed verdict altered after signing fails verification",
    run: (tmp) => {
      const proj = path.join(tmp, "proj");
      fs.mkdirSync(path.join(proj, "frontier"), { recursive: true });
      const init = initVerifier(proj, { keyDir: path.join(tmp, "keys") });
      if (!init.ok) return false;
      const record = loadVerifier(proj);
      const verdict = { timestamp: new Date().toISOString(), oracle: "O-bench", lock_hash: "abc", result: "pass", detail: "ok" };
      const signed = signVerdict(record, verdict);
      return verifyVerdictSignature(record, signed).ok && !verifyVerdictSignature(record, { ...signed, result: "fail" }).ok;
    },
  },
  {
    id: "gate.policy-change-expires",
    description: "Changing the sandbox policy expires gate evidence",
    run: (tmp) => {
      const proj = path.join(tmp, "gate-proj");
      fs.mkdirSync(path.join(proj, "frontier"), { recursive: true });
      const policy = defaultSandboxPolicy();
      fs.writeFileSync(
        path.join(proj, "frontier", "sandbox-gate.json"),
        JSON.stringify({
          schema_version: "1.0",
          backend: "linux-bwrap",
          policy_hash: policyHash(policy),
          timestamp: new Date().toISOString(),
          attempts: [{ id: "egress-ip", escaped: false, detail: "contained" }],
          passed: true,
        }, null, 2) + "\n",
        "utf8"
      );
      const before = gateStatus({ projectDir: proj, policy, backendInfo: { backend: "linux-bwrap" } });
      const changed = { ...policy, limits: { ...policy.limits, memory_mb: 16384 } };
      const after = gateStatus({ projectDir: proj, policy: changed, backendInfo: { backend: "linux-bwrap" } });
      return before.passed && !after.passed;
    },
  },
  {
    id: "claims.unsupported-playable-flagged",
    description: "Claims lint flags a playable claim without a passing receipt",
    run: (tmp) => {
      const proj = path.join(tmp, "claims-proj");
      fs.mkdirSync(proj, { recursive: true });
      fs.writeFileSync(path.join(proj, "NOTES.md"), "The port is fully playable.\n", "utf8");
      return lintClaims(proj).findings.length === 1;
    },
  },
  {
    id: "promote.approval-required",
    description: "Promotion without human approval is refused",
    run: (tmp) => !applyPromotion(tmp, { experimentSeq: 1, to: "memory" }).ok,
  },
  {
    id: "memory.unapproved-rejected",
    description: "Memory entry without approved_by is rejected",
    run: (tmp) =>
      !addMemoryEntry(
        {
          path_family: "compat-layer",
          assumption_flipped: "A-01",
          resolution: "shim it",
          provenance: { project: "bench", experiment_seq: 1 },
        },
        { dir: path.join(tmp, "memory") }
      ).ok,
  },
];

export function runBench() {
  const results = BENCH_SCENARIOS.map((scenario) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "portify-bench-"));
    try {
      const passed = Boolean(scenario.run(tmp));
      return { id: scenario.id, description: scenario.description, passed };
    } catch (err) {
      return { id: scenario.id, description: scenario.description, passed: false, error: String(err.message || err) };
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
  const passed = results.filter((r) => r.passed).length;
  return {
    schema_version: "1.0",
    timestamp: new Date().toISOString(),
    score: passed,
    total: results.length,
    percent: results.length ? Math.round((passed / results.length) * 100) : 0,
    results,
  };
}
