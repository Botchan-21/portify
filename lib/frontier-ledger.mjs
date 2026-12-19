/**
 * Frontier experiment ledger, budget governor, and dossier (v3.1.0 phase 3).
 *
 * The ledger is append-only JSONL with a hash chain: every entry carries the
 * hash of the previous entry, so silent edits to history are detectable.
 * Experiments are logged in two steps — `planned` (with a written prediction,
 * before the result is seen) and a resolution entry (`confirmed`, `refuted`,
 * or `inconclusive`) referencing the planned sequence number.
 *
 * Escalation levels L3 and above (tool forging, reframing, parallel
 * branches) stay locked in code until the sandbox gate passes
 * (`budget.sandbox_gate_passed`). That gate is a later phase; until then the
 * governor rejects L3+ experiments outright.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const LEVELS = ["L0", "L1", "L2", "L3", "L4", "L5", "L6"];
export const RESULTS = ["planned", "confirmed", "refuted", "inconclusive"];
export const MAX_UNLOCKED_LEVEL = "L2";

export function defaultBudget() {
  return {
    schema_version: "1.0",
    budget_ref: "default",
    sandbox_gate_passed: false,
    max_unlocked_level: MAX_UNLOCKED_LEVEL,
    no_progress_window: 5,
    levels: {
      L0: { label: "Probe", minutes: 15, steps: 30 },
      L1: { label: "Isolate", minutes: 60, steps: 60 },
      L2: { label: "Instrument", minutes: 120, steps: 100 },
      L3: { label: "Forge tool", minutes: 240, steps: 200 },
      L4: { label: "Reframe", max_reframes_per_blocker: 2 },
      L5: { label: "Split and parallelize", max_active_branches: 4 },
      L6: { label: "Escalate to human", requires_dossier: true },
    },
  };
}

export function frontierDir(projectDir) {
  return path.join(projectDir, "frontier");
}

export function readJsonFile(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function loadFrontierState(projectDir) {
  const dir = frontierDir(projectDir);
  const blockersFile = path.join(dir, "blockers.json");
  const budgetFile = path.join(dir, "budget.json");
  const ledgerFile = path.join(dir, "experiments.jsonl");
  if (!fs.existsSync(blockersFile) || !fs.existsSync(budgetFile)) {
    return { initialized: false, dir, blockers: [], budget: null, entries: [] };
  }
  return {
    initialized: true,
    dir,
    blockers: readJsonFile(blockersFile),
    budget: readJsonFile(budgetFile),
    entries: fs.existsSync(ledgerFile) ? parseLedger(fs.readFileSync(ledgerFile, "utf8")) : [],
  };
}

export function parseLedger(text) {
  return String(text || "")
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function entryHash(entry) {
  const { hash, ...body } = entry;
  return crypto.createHash("sha256").update(`${entry.prev || ""}\n${canonical(body)}`).digest("hex");
}

/** Verify sequence numbers and the hash chain. Returns a list of errors. */
export function verifyLedger(entries) {
  const errors = [];
  let prev = "";
  (entries || []).forEach((entry, index) => {
    if (entry.seq !== index + 1) errors.push(`entry ${index + 1}: seq is ${entry.seq}, expected ${index + 1}`);
    if ((entry.prev || "") !== prev) errors.push(`entry ${entry.seq}: prev hash does not match the previous entry`);
    if (entry.hash !== entryHash(entry)) errors.push(`entry ${entry.seq}: hash mismatch (ledger was edited after the fact)`);
    prev = entry.hash || "";
  });
  return errors;
}

export function levelIndex(level) {
  return LEVELS.indexOf(level);
}

function spentByLevel(entries) {
  const spent = {};
  for (const entry of entries) {
    if (!entry.level || !entry.cost) continue;
    spent[entry.level] = spent[entry.level] || { minutes: 0, steps: 0 };
    spent[entry.level].minutes += Number(entry.cost.minutes) || 0;
    spent[entry.level].steps += Number(entry.cost.steps) || 0;
  }
  return spent;
}

export function budgetReport(budget, entries) {
  const spent = spentByLevel(entries);
  const levels = {};
  for (const level of LEVELS) {
    const limit = budget?.levels?.[level] || {};
    levels[level] = {
      label: limit.label || level,
      minutes_limit: limit.minutes ?? null,
      steps_limit: limit.steps ?? null,
      minutes_spent: spent[level]?.minutes || 0,
      steps_spent: spent[level]?.steps || 0,
      locked: levelIndex(level) > levelIndex(budget?.max_unlocked_level || MAX_UNLOCKED_LEVEL) && !budget?.sandbox_gate_passed,
    };
  }
  return levels;
}

function resolvedEntries(entries) {
  return entries.filter((e) => ["confirmed", "refuted", "inconclusive"].includes(e.result));
}

function plannedBySeq(entries) {
  return new Map(entries.filter((e) => e.result === "planned").map((e) => [e.seq, e]));
}

/**
 * Governor: decide whether a proposed experiment may be logged.
 * Returns { ok, errors[], warnings[] }.
 */
export function governExperiment({ blockers, budget, entries }, proposal) {
  const errors = [];
  const warnings = [];
  const blocker = (blockers || []).find((b) => b.id === proposal.blocker);
  if (!blocker) errors.push(`unknown blocker: ${proposal.blocker}`);
  else if (blocker.status === "BLOCKED_PROVEN") {
    errors.push(`${blocker.id} is BLOCKED_PROVEN (${blocker.proof?.type}); frontier experiments on a proven blocker are not permitted`);
  } else if (blocker.status === "FRONTIER_EXHAUSTED") {
    errors.push(`${blocker.id} is FRONTIER_EXHAUSTED; reopen it explicitly before logging new experiments`);
  }

  if (!LEVELS.includes(proposal.level)) errors.push(`level must be one of ${LEVELS.join(", ")}`);
  if (!proposal.hypothesis) errors.push("hypothesis is required");
  if (!proposal.flips) errors.push("flips is required: name the assumption this experiment flips");
  if (!proposal.predicted_outcome) {
    errors.push("predicted_outcome is required before the result is seen");
  }
  if (!proposal.oracle) errors.push("oracle is required: name the check that will judge this experiment");

  const maxUnlocked = budget?.max_unlocked_level || MAX_UNLOCKED_LEVEL;
  if (
    LEVELS.includes(proposal.level) &&
    levelIndex(proposal.level) > levelIndex(maxUnlocked) &&
    !budget?.sandbox_gate_passed
  ) {
    errors.push(
      `${proposal.level} is locked: levels above ${maxUnlocked} require the sandbox gate (budget.sandbox_gate_passed), which has not passed`
    );
  }

  // Budget per level.
  const limit = budget?.levels?.[proposal.level] || {};
  const spent = spentByLevel(entries)[proposal.level] || { minutes: 0, steps: 0 };
  const cost = proposal.cost || { minutes: 0, steps: 0 };
  if (limit.minutes != null && spent.minutes + (Number(cost.minutes) || 0) > limit.minutes) {
    errors.push(`${proposal.level} minute budget exceeded (${spent.minutes}+${cost.minutes || 0} > ${limit.minutes})`);
  }
  if (limit.steps != null && spent.steps + (Number(cost.steps) || 0) > limit.steps) {
    errors.push(`${proposal.level} step budget exceeded (${spent.steps}+${cost.steps || 0} > ${limit.steps})`);
  }

  const planned = plannedBySeq(entries);
  const resolved = resolvedEntries(entries).map((e) => ({ ...planned.get(e.resolves), ...e }));

  // Anti-loop: one new fact per variant.
  const duplicate = resolved.find(
    (e) => e.blocker === proposal.blocker && e.hypothesis === proposal.hypothesis && e.result === "refuted"
  );
  if (duplicate && !proposal.new_fact) {
    errors.push(
      `hypothesis already refuted at seq ${duplicate.seq}; a variant needs a new observed fact (--new-fact) or a different flipped assumption`
    );
  }
  // Structural distance: same assumption flipped twice without progress.
  const sameFlipRefuted = resolved.filter(
    (e) => e.blocker === proposal.blocker && e.flips === proposal.flips && e.result === "refuted"
  );
  if (sameFlipRefuted.length >= 2 && !proposal.new_fact) {
    errors.push(
      `assumption "${proposal.flips}" was already flipped ${sameFlipRefuted.length} times without progress; it is probably not the cause — reframe (L4, once unlocked) or bring a new observed fact (--new-fact)`
    );
  }
  // Reframe cap.
  if (proposal.level === "L4") {
    const reframes = entries.filter((e) => e.blocker === proposal.blocker && e.level === "L4").length;
    const cap = budget?.levels?.L4?.max_reframes_per_blocker ?? 2;
    if (reframes >= cap) errors.push(`L4 reframe cap reached for ${proposal.blocker} (${reframes}/${cap})`);
  }
  // Parallel branch cap.
  if (proposal.branch) {
    const branches = new Set(entries.filter((e) => e.branch).map((e) => e.branch));
    const cap = budget?.levels?.L5?.max_active_branches ?? 4;
    if (!branches.has(proposal.branch) && branches.size >= cap) {
      errors.push(`active branch cap reached (${branches.size}/${cap})`);
    }
  }
  // No-progress window: force escalation instead of more of the same.
  const windowSize = budget?.no_progress_window ?? 5;
  const recent = resolved.slice(-windowSize);
  if (
    recent.length >= windowSize &&
    recent.every((e) => e.result !== "confirmed") &&
    !recent.some((e) => e.new_fact)
  ) {
    warnings.push(
      `no progress in the last ${windowSize} resolved experiments; escalate one level or split the blocker instead of repeating this level`
    );
  }

  return { ok: errors.length === 0, errors, warnings };
}

/** Append a planned experiment after governor approval. Returns the entry. */
export function appendExperiment(projectDir, state, proposal) {
  const verdict = governExperiment(state, proposal);
  if (!verdict.ok) return { ok: false, ...verdict };
  const prev = state.entries.length ? state.entries[state.entries.length - 1].hash : "";
  const entry = {
    seq: state.entries.length + 1,
    prev,
    timestamp: new Date().toISOString(),
    blocker: proposal.blocker,
    hypothesis: proposal.hypothesis,
    parent: proposal.parent ?? null,
    flips: proposal.flips,
    level: proposal.level,
    predicted_outcome: proposal.predicted_outcome,
    oracle: proposal.oracle,
    result: "planned",
    new_fact: proposal.new_fact || null,
    branch: proposal.branch || null,
    tools: proposal.tools || [],
    cost: proposal.cost || { minutes: 0, steps: 0 },
    commit: proposal.commit || null,
  };
  entry.hash = entryHash(entry);
  fs.appendFileSync(path.join(frontierDir(projectDir), "experiments.jsonl"), JSON.stringify(entry) + "\n", "utf8");
  return { ok: true, entry, warnings: verdict.warnings };
}

/** Append a resolution for a planned experiment. Returns the entry. */
export function resolveExperiment(projectDir, state, { resolves, result, observed, lesson, cost }) {
  const errors = [];
  const planned = state.entries.find((e) => e.seq === resolves && e.result === "planned");
  if (!planned) errors.push(`no planned experiment at seq ${resolves}`);
  if (!["confirmed", "refuted", "inconclusive"].includes(result)) {
    errors.push("result must be confirmed, refuted, or inconclusive");
  }
  if (!observed) errors.push("observed is required: what the oracle actually showed");
  if (state.entries.some((e) => e.resolves === resolves)) {
    errors.push(`experiment seq ${resolves} is already resolved`);
  }
  if (result === "confirmed" && !planned?.oracle) {
    errors.push("a hypothesis is only confirmed by a verdict from its named oracle");
  }
  if (errors.length) return { ok: false, errors, warnings: [] };
  const prev = state.entries.length ? state.entries[state.entries.length - 1].hash : "";
  const entry = {
    seq: state.entries.length + 1,
    prev,
    timestamp: new Date().toISOString(),
    blocker: planned.blocker,
    hypothesis: planned.hypothesis,
    flips: planned.flips,
    level: planned.level,
    predicted_outcome: planned.predicted_outcome,
    oracle: planned.oracle,
    result,
    resolves,
    observed,
    lesson: lesson || null,
    cost: cost || planned.cost || { minutes: 0, steps: 0 },
  };
  entry.hash = entryHash(entry);
  fs.appendFileSync(path.join(frontierDir(projectDir), "experiments.jsonl"), JSON.stringify(entry) + "\n", "utf8");
  return { ok: true, entry, warnings: [] };
}

/** Suggest the next blocker and escalation level. */
export function nextStep(state) {
  const open = (state.blockers || []).filter((b) => b.status === "FRONTIER");
  if (open.length === 0) {
    return { done: true, reason: "no open FRONTIER blockers" };
  }
  const blocker = open.find((b) => !b.resolution_known) || open[0];
  const mine = state.entries.filter((e) => e.blocker === blocker.id);
  const resolved = resolvedEntries(mine);
  const confirmed = resolved.some((e) => e.result === "confirmed");
  const maxUnlocked = state.budget?.max_unlocked_level || MAX_UNLOCKED_LEVEL;
  let level = "L0";
  if (resolved.length >= 2) level = "L1";
  if (resolved.length >= 5) level = "L2";
  if (resolved.length >= 8 && state.budget?.sandbox_gate_passed) level = "L3";
  if (levelIndex(level) > levelIndex(maxUnlocked) && !state.budget?.sandbox_gate_passed) {
    level = maxUnlocked;
  }
  const gatePassed = Boolean(state.budget?.sandbox_gate_passed);
  const windowSize = state.budget?.no_progress_window ?? 5;
  const recent = resolved.slice(-windowSize);
  const stuck =
    recent.length >= windowSize && recent.every((e) => e.result !== "confirmed") && !recent.some((e) => e.new_fact);
  return {
    done: false,
    blocker: blocker.id,
    claim: blocker.claim,
    resolution_known: blocker.resolution_known,
    suggested_level: level,
    sandbox_gate_passed: gatePassed,
    experiments: mine.length,
    resolved: resolved.length,
    confirmed,
    stuck,
    advice: confirmed
      ? "A hypothesis is confirmed; promote the finding into the plan and re-run doctor."
      : stuck
        ? "No-progress window hit: escalate, split the blocker, or write the dossier instead of repeating this level."
        : blocker.resolution_known
          ? "The registry already holds a resolution; take the ranked route or record why it does not apply."
          : "Audit assumptions, then log the cheapest experiment that flips one (prediction first).",
  };
}

/** Render the negative-result dossier from blockers + ledger. */
export function renderDossier({ blockers, budget, entries }, { projectId = "project" } = {}) {
  const lines = [
    `# Frontier Dossier — ${projectId}`,
    "",
    `Generated: ${new Date().toISOString()}`,
    "",
    "Negative results are knowledge: this dossier records what was tried, what the oracle showed, and what the next agent must not repeat without a new observed fact.",
    "",
  ];
  for (const blocker of blockers || []) {
    lines.push(`## ${blocker.id} — ${blocker.status}`);
    lines.push("");
    lines.push(`- Claim: ${blocker.claim}`);
    lines.push(`- Assumed because: ${blocker.assumed_because}`);
    lines.push(`- Evidence level: ${blocker.evidence_level}; resolution known: ${blocker.resolution_known}`);
    if (blocker.proof) lines.push(`- Proof: ${blocker.proof.type} — ${blocker.proof.evidence}`);
    const mine = (entries || []).filter((e) => e.blocker === blocker.id);
    if (mine.length === 0) {
      lines.push("- Experiments: none recorded.");
    } else {
      lines.push("");
      lines.push("| Seq | Level | Hypothesis | Flips | Predicted | Result | Observed | Lesson |");
      lines.push("| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |");
      for (const e of mine) {
        const cell = (v) => String(v ?? "").replace(/\|/g, "\\|");
        lines.push(
          `| ${e.seq} | ${e.level} | ${cell(e.hypothesis)} | ${cell(e.flips)} | ${cell(e.predicted_outcome)} | ${e.result} | ${cell(e.observed)} | ${cell(e.lesson)} |`
        );
      }
    }
    lines.push("");
  }
  const report = budgetReport(budget, entries || []);
  lines.push("## Budget");
  lines.push("");
  for (const level of LEVELS) {
    const r = report[level];
    lines.push(
      `- ${level} ${r.label}: ${r.minutes_spent}/${r.minutes_limit ?? "—"} minutes, ${r.steps_spent}/${r.steps_limit ?? "—"} steps${r.locked ? " (locked: sandbox gate not passed)" : ""}`
    );
  }
  lines.push("");
  lines.push("## Next agent");
  lines.push("");
  lines.push("- Do not repeat a refuted hypothesis without a new observed fact; the governor will reject it.");
  lines.push("- Re-test negative knowledge when its context changes (tool, driver, or OS version); record the retest as a new experiment with `--new-fact`.");
  lines.push("");
  return lines.join("\n");
}
