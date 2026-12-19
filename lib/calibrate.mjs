/**
 * Budget calibration from ledger data (v3.3.0 phase 5).
 *
 * The governor's budget numbers started as design guesses. This module
 * measures what actually happened — cost per level, outcome ratios,
 * where experiments cluster — and suggests adjustments with the data
 * behind them. It never writes budget.json: a calibration that loosens
 * its own budget is a governor surrendering to itself. Changing the
 * budget stays a human decision.
 */
import { loadFrontierState, LEVELS } from "./frontier-ledger.mjs";

export const MIN_RESOLVED_FOR_CALIBRATION = 10;

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function calibrateBudget(projectDir) {
  const state = loadFrontierState(projectDir);
  const entries = state.entries || [];
  const resolved = entries.filter((e) => e.resolves !== undefined);
  const budget = state.budget;

  const byLevel = {};
  for (const level of LEVELS) {
    const levelResolved = resolved.filter((e) => e.level === level);
    if (!levelResolved.length) continue;
    const minutes = levelResolved.map((e) => Number(e.cost?.minutes) || 0);
    const steps = levelResolved.map((e) => Number(e.cost?.steps) || 0);
    byLevel[level] = {
      resolved: levelResolved.length,
      confirmed: levelResolved.filter((e) => e.result === "confirmed").length,
      refuted: levelResolved.filter((e) => e.result === "refuted").length,
      inconclusive: levelResolved.filter((e) => e.result === "inconclusive").length,
      minutes_total: minutes.reduce((a, b) => a + b, 0),
      minutes_median: median(minutes),
      steps_total: steps.reduce((a, b) => a + b, 0),
      steps_median: median(steps),
      budget_minutes: budget?.levels?.[level]?.minutes ?? null,
      budget_steps: budget?.levels?.[level]?.steps ?? null,
    };
  }

  const totals = {
    planned: entries.filter((e) => e.result === "planned").length,
    resolved: resolved.length,
    confirmed: resolved.filter((e) => e.result === "confirmed").length,
    refuted: resolved.filter((e) => e.result === "refuted").length,
    inconclusive: resolved.filter((e) => e.result === "inconclusive").length,
  };
  totals.confirmation_rate = totals.resolved ? totals.confirmed / totals.resolved : null;

  const report = {
    schema_version: "1.0",
    timestamp: new Date().toISOString(),
    totals,
    by_level: byLevel,
    sufficient_data: totals.resolved >= MIN_RESOLVED_FOR_CALIBRATION,
    suggestions: [],
  };

  if (!report.sufficient_data) {
    report.note = `only ${totals.resolved} resolved experiments; calibration needs at least ${MIN_RESOLVED_FOR_CALIBRATION} before suggestions mean anything`;
    return report;
  }

  for (const [level, stats] of Object.entries(byLevel)) {
    if (stats.budget_minutes != null && stats.minutes_total > stats.budget_minutes * 0.9) {
      report.suggestions.push({
        level,
        field: "minutes",
        current: stats.budget_minutes,
        suggested: Math.ceil(stats.minutes_total * 1.5),
        basis: `${level} consumed ${stats.minutes_total}/${stats.budget_minutes} minutes across ${stats.resolved} resolved experiments (median ${stats.minutes_median})`,
      });
    }
    if (stats.budget_steps != null && stats.steps_total > stats.budget_steps * 0.9) {
      report.suggestions.push({
        level,
        field: "steps",
        current: stats.budget_steps,
        suggested: Math.ceil(stats.steps_total * 1.5),
        basis: `${level} consumed ${stats.steps_total}/${stats.budget_steps} steps across ${stats.resolved} resolved experiments (median ${stats.steps_median})`,
      });
    }
    if (stats.resolved >= 5 && stats.confirmed === 0) {
      report.suggestions.push({
        level,
        field: "strategy",
        current: null,
        suggested: "escalate or reframe instead of raising this level's budget",
        basis: `${level} resolved ${stats.resolved} experiments with zero confirmations; more budget at this level is not the missing ingredient`,
      });
    }
  }
  if (report.suggestions.length === 0) {
    report.note = "current budget fits observed consumption; no change suggested";
  }
  return report;
}
