/**
 * Performance budget resolution (v3.6.0 phase 3).
 *
 * The PERF gate budget is a function of game x SoC tier, not tier alone: a
 * 30 FPS title on a flagship must not be failed by a 60 FPS budget, and a
 * turn-based title may declare its own target. Resolution precedence, per
 * field: CLI override > plan.performance > target tier perf_budget
 * (patterns/soc-tiers.json) > tier-4gb-mid default. The returned `source`
 * names where p99MsMax came from so gate messages can say so honestly;
 * `default-tier` means no tier was declared and the budget is a guess.
 * Enforce is the default mode; there is no mode "off" — opting out requires
 * a written notApplicableReason.
 */

import { loadSocTiers } from "./runtime.mjs";

export const DEFAULT_PERF_TIER_ID = "tier-4gb-mid";
export const PERF_TIER_IDS = ["tier-1gb-handheld", "tier-2gb-entry", "tier-4gb-mid", "tier-8gb-flagship"];

function positiveNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function positiveInt(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * Resolve the effective PERF budget for a port plan.
 *
 * @param {string} portifyRoot repo root containing patterns/soc-tiers.json
 * @param {object|null} plan parsed port-plan.json (may be null/legacy)
 * @param {object} cliOverrides { p99MsMax, minSamples, targetFps, mode, targetTier }
 * @returns {{p99MsMax:number, minSamples:number, targetFps:number|null,
 *   mode:string, notApplicableReason:string|null, tierId:string|null,
 *   tierDeclared:boolean, source:string, provisional:boolean}}
 */
export function resolvePerfBudget(portifyRoot, plan, cliOverrides = {}) {
  const perf = (plan && typeof plan === "object" && plan.performance) || {};
  const { tiers = [] } = loadSocTiers(portifyRoot);

  const declaredTierId = cliOverrides.targetTier || perf.target_tier || null;
  const declaredTier = declaredTierId ? tiers.find((t) => t.id === declaredTierId) || null : null;
  const fallbackTier = tiers.find((t) => t.id === DEFAULT_PERF_TIER_ID) || tiers[0] || null;
  const tier = declaredTier || fallbackTier;
  const tierBudget = (tier && tier.perf_budget) || {};

  const targetFps =
    positiveNumber(cliOverrides.targetFps) ?? positiveNumber(perf.target_fps) ?? positiveNumber(tierBudget.target_fps);

  // p99 budget: explicit value wins; a declared game target derives 1.5 frame
  // intervals (30 FPS -> 50 ms, 60 FPS -> 25 ms); otherwise the tier budget.
  let p99MsMax = positiveNumber(cliOverrides.p99MsMax);
  let source = "cli";
  if (p99MsMax === null) {
    p99MsMax = positiveNumber(perf.p99_ms_max);
    source = "plan";
  }
  if (p99MsMax === null && positiveNumber(perf.target_fps) !== null) {
    p99MsMax = Math.round(1500 / positiveNumber(perf.target_fps));
    source = "plan";
  }
  if (p99MsMax === null) {
    p99MsMax = positiveNumber(tierBudget.p99_ms_max) ?? 50;
    source = declaredTier ? "tier" : "default-tier";
  }

  const minSamples =
    positiveInt(cliOverrides.minSamples) ?? positiveInt(perf.min_samples) ?? positiveInt(tierBudget.min_samples) ?? 5;

  const rawMode = cliOverrides.mode || perf.mode || "enforce";
  const mode = rawMode === "warn" ? "warn" : rawMode === "enforce" ? "enforce" : String(rawMode);

  const reason = typeof perf.not_applicable_reason === "string" ? perf.not_applicable_reason : null;

  return {
    p99MsMax,
    minSamples,
    targetFps,
    mode,
    notApplicableReason: reason,
    tierId: tier ? tier.id : declaredTierId,
    tierDeclared: Boolean(declaredTier),
    source,
    provisional: source === "tier" || source === "default-tier" ? tierBudget.provisional !== false : false,
  };
}
