/** `portify verify` health-lane (split from commands/verify.mjs in v3.11.1 Phase C; behavior unchanged). */
import { evaluateHealthSamples } from "../../lib/matrix.mjs";
import { resolvePerfBudget } from "../../lib/perf.mjs";
import { deriveExpectations, detectMediaAssets, evaluateBehavior } from "../../lib/behavior.mjs";
import { PORTIFY_ROOT } from "../_shared.mjs";

/**
 * Shared PortifyHealth + PERF evaluation for verify lanes (v3.6.0).
 * Android lanes always enforce PERF; the PC lane only when the plan declares
 * performance or --require-perf is passed (SoC budgets do not apply to PC by
 * default). An opt-out reason keeps health.perf out of `required`.
 */
export function evaluateHealthLane({ samples, args, plan, checks, required, matrixUpdates, receiptName, perfRequired, projectDir = null, rawLog = "" }) {
  required.push("health.heartbeat");
  // v3.11.0: expectations derive from plan + detected media assets;
  // flags may add, subtracting requires a recorded reason.
  const expectations = deriveExpectations({
    plan,
    args,
    detected: projectDir ? detectMediaAssets(projectDir) : { video: [], audio: [] },
  });
  const expectsAudio = expectations.expectsAudio;
  const expectsVideo = expectations.expectsVideo;
  if (expectsAudio) required.push("health.audio");
  if (expectsVideo) required.push("health.video", "health.gate-bypass");
  if (expectsVideo && expectations.videoMinSeconds) required.push("health.video-duration");
  if (expectations.violations.length || expectations.overrides.length) required.push("verify.expectation-override");
  const perfBudget =
    perfRequired || args["require-perf"] || plan?.performance
      ? resolvePerfBudget(PORTIFY_ROOT, plan, { p99MsMax: args["perf-p99-ms"], mode: args["perf-mode"] })
      : null;
  if (perfBudget && !(perfBudget.notApplicableReason || "").trim()) required.push("health.perf");
  const hEval = evaluateHealthSamples(samples, {
    expectsAudio,
    expectsVideo,
    ...(perfBudget ? { perfBudget } : {}),
  });
  checks.push(...hEval.checks);
  Object.assign(matrixUpdates, hEval.gateUpdates);
  // Behavior evaluation after counters: a watchdog/skip bypass overrides
  // any VIDEO pass the frame counters suggested.
  const behavior = evaluateBehavior({ samples, rawLog, expectations });
  checks.push(...behavior.checks);
  Object.assign(matrixUpdates, behavior.gateUpdates);
  if (matrixUpdates.PERF) matrixUpdates.PERF.receipt = receiptName;
  if (matrixUpdates.VIDEO) matrixUpdates.VIDEO.receipt = receiptName;
  return { ...hEval, expectations, behavior };
}


/**
 * Load + hash-lock-check + run a scenario file (v3.11.0). Pushes exactly
 * one required check, verify.scenario; per-step detail rides in the
 * receipt's scenario field. Invalid scenario = FAILED, never ignored.
 */
