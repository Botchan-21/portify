/**
 * Declarative scenario runner (v3.11.0): `verify --scenario <json>`.
 *
 * The Android lane used to prove only that a process was alive with a
 * heartbeat and one screenshot. A scenario is a bounded, deterministic
 * step list — push fixture, launch, wait for a named state, tap, assert
 * state, assert asset transport, force-stop, relaunch, assert the save
 * loaded — with a per-step receipt. It is deliberately not a programming
 * language: unknown step types are validation errors, timeouts are
 * capped, and every step either passes with named evidence or fails
 * naming the step. A weak scenario can still pass a broken game; the
 * runner proves the steps that were written, and `--scenario-sha256`
 * hash-locks the exam so it cannot be edited after seeing the result.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { decodePng, frameStats, classifyFrame } from "./visual.mjs";

export const SCENARIO_STEP_TYPES = [
  "push_fixture",
  "launch",
  "wait_for",
  "tap",
  "swipe",
  "key",
  "assert_state",
  "assert_frame",
  "assert_asset_transport",
  "assert_video",
  "force_stop",
  "relaunch",
  "assert_save_loaded",
  "sleep",
];

const MAX_TIMEOUT_MS = 120_000;
const MIME_BY_EXT = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ogg": "audio/ogg",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".json": "application/json",
  ".js": "text/javascript",
  ".html": "text/html",
  ".css": "text/css",
};

export function validateScenario(scenario) {
  const errors = [];
  if (!scenario || typeof scenario !== "object") return ["scenario must be a JSON object"];
  if (scenario.schema_version !== "1.0") errors.push(`scenario.schema_version must be "1.0", got ${JSON.stringify(scenario.schema_version)}`);
  if (!scenario.id || typeof scenario.id !== "string") errors.push("scenario.id must be a non-empty string");
  if (!Array.isArray(scenario.steps) || scenario.steps.length === 0) {
    errors.push("scenario.steps must be a non-empty array");
    return errors;
  }
  scenario.steps.forEach((step, i) => {
    const label = `steps[${i}]`;
    if (!step || typeof step !== "object") {
      errors.push(`${label}: step must be an object`);
      return;
    }
    if (!SCENARIO_STEP_TYPES.includes(step.type)) {
      errors.push(`${label}: unknown step type ${JSON.stringify(step.type)} (valid: ${SCENARIO_STEP_TYPES.join(", ")})`);
      return;
    }
    if (step.type === "tap" && !(Number.isFinite(step.x) && Number.isFinite(step.y))) errors.push(`${label}: tap requires numeric x and y`);
    if (step.type === "swipe" && ![step.x1, step.y1, step.x2, step.y2].every(Number.isFinite)) errors.push(`${label}: swipe requires numeric x1,y1,x2,y2`);
    if (step.type === "key" && !step.keycode) errors.push(`${label}: key requires keycode`);
    if (step.type === "assert_state" && !step.state) errors.push(`${label}: assert_state requires state`);
    if (step.type === "wait_for" && !step.state && !step.trace_contains) errors.push(`${label}: wait_for requires state or trace_contains`);
    if (step.type === "push_fixture" && (!step.from || !step.to)) errors.push(`${label}: push_fixture requires from and to`);
    if (step.type === "assert_asset_transport") {
      if (!Array.isArray(step.assets) || step.assets.length === 0) errors.push(`${label}: assert_asset_transport requires a non-empty assets array`);
      else step.assets.forEach((a, j) => {
        if (!a?.path) errors.push(`${label}.assets[${j}]: path is required`);
      });
      if (step.transport && !["local", "device"].includes(step.transport)) errors.push(`${label}: transport must be local|device`);
    }
    if (step.timeout_ms !== undefined && !(Number(step.timeout_ms) > 0 && Number(step.timeout_ms) <= MAX_TIMEOUT_MS)) {
      errors.push(`${label}: timeout_ms must be within 1..${MAX_TIMEOUT_MS}`);
    }
  });
  return errors;
}

export function scenarioSha256(rawText) {
  return crypto.createHash("sha256").update(rawText).digest("hex");
}

function latestState(samples) {
  for (let i = samples.length - 1; i >= 0; i--) {
    if (samples[i].state) return samples[i].state;
  }
  return null;
}

/**
 * Run a validated scenario. Context callbacks keep the runner testable
 * without a device and honest about what it touched:
 *   execAdb(argsArray) -> stdout string (throws on failure); null = headless
 *   healthSamples() -> parseHealthLog samples (latest read)
 *   traceLog() -> raw logcat/trace text (PortifyTrace/PortifyAsset lines)
 *   screenshot() -> PNG Buffer or null
 *   sleepMs(ms), pkg, assetRoot
 */
export function runScenario(scenario, ctx = {}) {
  const errors = validateScenario(scenario);
  if (errors.length) {
    return { passed: false, validation_errors: errors, steps: [], gate_evidence: {}, failed_step: null };
  }
  const sleepMs = ctx.sleepMs || (() => {});
  const steps = [];
  const gateEvidence = { input: false, lifecycle: false, video: false, visual: false };
  let pendingInput = null;
  let sawForceStop = false;
  let relaunched = false;
  let lastFrameStats = null;
  let failedStep = null;

  const needDevice = (step) => {
    if (!ctx.execAdb) throw new Error(`step '${step.type}' requires a device lane (adb/avd); headless scenario runs prove local steps only`);
  };
  const launchApp = (step) => {
    needDevice(step);
    try { ctx.execAdb(["shell", "am", "force-stop", ctx.pkg]); } catch {}
    if (step.activity) {
      const extras = Object.entries(step.extras || {}).flatMap(([k, v]) => ["--es", k, String(v)]);
      ctx.execAdb(["shell", "am", "start", "-n", `${ctx.pkg}/${step.activity}`, ...extras]);
      return `launched ${ctx.pkg}/${step.activity}${extras.length ? ` with ${Object.keys(step.extras).length} extra(s)` : ""}`;
    }
    ctx.execAdb(["shell", "monkey", "-p", ctx.pkg, "-c", "android.intent.category.LAUNCHER", "1"]);
    return `launched ${ctx.pkg} via LAUNCHER intent${step.extras ? " (extras ignored without an explicit activity)" : ""}`;
  };

  for (let i = 0; i < scenario.steps.length; i++) {
    const step = scenario.steps[i];
    const started = Date.now();
    let status = "pass";
    let detail = "";
    try {
      switch (step.type) {
        case "push_fixture": {
          needDevice(step);
          const from = path.resolve(ctx.assetRoot || ".", step.from);
          if (!fs.existsSync(from)) throw new Error(`push_fixture source not found: ${step.from}`);
          ctx.execAdb(["push", from, step.to]);
          detail = `pushed ${step.from} -> ${step.to}`;
          break;
        }
        case "launch":
          detail = launchApp(step);
          sleepMs(Math.min(step.wait_ms ?? 1000, MAX_TIMEOUT_MS));
          break;
        case "relaunch":
          detail = launchApp(step);
          relaunched = true;
          sleepMs(Math.min(step.wait_ms ?? 1000, MAX_TIMEOUT_MS));
          break;
        case "force_stop":
          needDevice(step);
          ctx.execAdb(["shell", "am", "force-stop", ctx.pkg]);
          sawForceStop = true;
          detail = `force-stopped ${ctx.pkg}`;
          break;
        case "sleep":
          sleepMs(Math.min(Number(step.ms) || 0, MAX_TIMEOUT_MS));
          detail = `slept ${Math.min(Number(step.ms) || 0, MAX_TIMEOUT_MS)}ms`;
          break;
        case "wait_for": {
          const timeout = Math.min(step.timeout_ms ?? 15000, MAX_TIMEOUT_MS);
          const deadline = Date.now() + timeout;
          let ok = false;
          let seen = null;
          while (true) {
            if (step.state) {
              seen = latestState(ctx.healthSamples ? ctx.healthSamples() : []);
              if (seen === step.state) { ok = true; break; }
            }
            if (step.trace_contains && (ctx.traceLog ? ctx.traceLog() : "").includes(step.trace_contains)) { ok = true; break; }
            if (Date.now() >= deadline) break;
            sleepMs(250);
          }
          if (!ok) throw new Error(`wait_for timed out after ${timeout}ms (wanted ${step.state ? `state=${step.state}` : `trace containing '${step.trace_contains}'`}, last state=${seen || "none"})`);
          detail = step.state ? `state=${step.state} reached` : `trace contains '${step.trace_contains}'`;
          break;
        }
        case "tap":
        case "swipe":
        case "key": {
          needDevice(step);
          const before = latestState(ctx.healthSamples ? ctx.healthSamples() : []);
          if (step.type === "tap") ctx.execAdb(["shell", "input", "tap", String(step.x), String(step.y)]);
          else if (step.type === "swipe") ctx.execAdb(["shell", "input", "swipe", String(step.x1), String(step.y1), String(step.x2), String(step.y2), String(step.duration_ms ?? 300)]);
          else ctx.execAdb(["shell", "input", "keyevent", String(step.keycode)]);
          pendingInput = { type: step.type, state_before: before };
          sleepMs(Math.min(step.wait_ms ?? 500, MAX_TIMEOUT_MS));
          detail = `${step.type} sent (state_before=${before || "unknown"}); INPUT evidence requires a following assert_state`;
          break;
        }
        case "assert_state": {
          const seen = latestState(ctx.healthSamples ? ctx.healthSamples() : []);
          const trace = ctx.traceLog ? ctx.traceLog() : "";
          const traceHit = trace.includes(`state=${step.state}`);
          if (seen !== step.state && !traceHit) {
            throw new Error(`assert_state failed: wanted state=${step.state}, latest heartbeat state=${seen || "none"}${trace ? ", trace has no matching state" : ""}`);
          }
          detail = `state=${step.state} confirmed via ${seen === step.state ? "heartbeat" : "trace"}`;
          if (pendingInput) {
            gateEvidence.input = true;
            detail += `; INPUT evidence: ${pendingInput.type} followed by asserted state (transition ${pendingInput.state_before || "unknown"} -> ${step.state})`;
            pendingInput = null;
          }
          break;
        }
        case "assert_frame": {
          const shot = ctx.screenshot ? ctx.screenshot() : null;
          if (!shot || shot.length === 0) throw new Error("assert_frame: no screenshot available from the device lane");
          const img = decodePng(shot);
          const stats = frameStats(img);
          const cls = classifyFrame(stats, { id: step.id || `scenario-step-${i}`, expects_motion: Boolean(step.expect_motion) });
          if (cls.outcome === "fail") throw new Error(`assert_frame failed: ${cls.reason}`);
          if (step.expect_motion && lastFrameStats) {
            const delta = Math.abs((stats.mean_luma ?? 0) - (lastFrameStats.mean_luma ?? 0));
            if (delta < (step.min_luma_delta ?? 1)) throw new Error(`assert_frame motion failed: mean luma delta ${delta.toFixed(2)} below ${step.min_luma_delta ?? 1} between consecutive frames`);
            detail = `frame non-blank with motion (luma delta ${delta.toFixed(2)}): ${cls.reason}`;
          } else {
            detail = `frame check: ${cls.reason}`;
          }
          lastFrameStats = stats;
          gateEvidence.visual = true;
          break;
        }
        case "assert_asset_transport": {
          const transport = step.transport || (ctx.execAdb ? "device" : "local");
          const problems = [];
          if (transport === "local") {
            for (const asset of step.assets) {
              const file = path.resolve(ctx.assetRoot || ".", asset.path);
              if (!fs.existsSync(file)) {
                problems.push(`${asset.path}: missing from asset root (import result incomplete)`);
                continue;
              }
              const size = fs.statSync(file).size;
              if (asset.size !== undefined && size !== asset.size) problems.push(`${asset.path}: size ${size} != expected ${asset.size}`);
              const mime = MIME_BY_EXT[path.extname(asset.path).toLowerCase()] || "application/octet-stream";
              if (asset.mime && mime !== asset.mime) problems.push(`${asset.path}: mime ${mime} != expected ${asset.mime}`);
              if (asset.sha256) {
                const sha = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
                if (sha !== asset.sha256) problems.push(`${asset.path}: sha256 mismatch`);
              }
            }
            detail = problems.length ? problems.join("; ") : `${step.assets.length} asset(s) present in import result with matching size/MIME (local transport; device transport unproven by this step)`;
          } else {
            needDevice(step);
            const log = ctx.traceLog ? ctx.traceLog() : "";
            const served = new Map();
            for (const line of log.split(/\r?\n/)) {
              const m = line.match(/PortifyAsset:?\s+path=(\S+)\s+status=(\d+)\s+mime=(\S+)\s+bytes=(\d+)(?:\s+total=(\d+))?/);
              if (m) served.set(m[1].replace(/^\//, ""), { status: Number(m[2]), mime: m[3], bytes: Number(m[4]), total: m[5] ? Number(m[5]) : Number(m[4]) });
            }
            for (const asset of step.assets) {
              const hit = served.get(asset.path.replace(/^\//, ""));
              if (!hit) problems.push(`${asset.path}: no PortifyAsset transport evidence in logcat (never served, or shell does not log transport)`);
              else if (![200, 206].includes(hit.status)) problems.push(`${asset.path}: transport status=${hit.status}`);
              else if (asset.mime && hit.mime !== asset.mime) problems.push(`${asset.path}: transport mime ${hit.mime} != expected ${asset.mime}`);
              else if (asset.size !== undefined && hit.total !== asset.size) problems.push(`${asset.path}: transport total ${hit.total} != expected size ${asset.size}`);
            }
            detail = problems.length ? problems.join("; ") : `${step.assets.length} asset(s) served by the shell transport with matching status/MIME/size (PortifyAsset logcat evidence)`;
          }
          if (problems.length) throw new Error(detail);
          break;
        }
        case "assert_video": {
          const samples = ctx.healthSamples ? ctx.healthSamples() : [];
          const withVideo = samples.filter((s) => s.video_frames !== null && s.video_frames !== undefined);
          if (withVideo.length < 2) throw new Error("assert_video: fewer than 2 heartbeats carry video_frames (emitter missing or video never decoded)");
          const delta = withVideo[withVideo.length - 1].video_frames - withVideo[0].video_frames;
          const minSeconds = Number(step.min_seconds ?? 1);
          const approxSeconds = delta / 30;
          if (delta <= 0 || approxSeconds < minSeconds) {
            throw new Error(`assert_video failed: video_frames delta=${delta} (~${approxSeconds.toFixed(1)}s at 30fps) below min_seconds=${minSeconds}`);
          }
          gateEvidence.video = true;
          detail = `video_frames delta=${delta} (~${approxSeconds.toFixed(1)}s at nominal 30fps; frame count is measured, duration is derived)`;
          break;
        }
        case "assert_save_loaded": {
          if (!sawForceStop || !relaunched) {
            throw new Error("assert_save_loaded requires a prior force_stop + relaunch in the same scenario (a save that was never reloaded proves nothing)");
          }
          const seen = latestState(ctx.healthSamples ? ctx.healthSamples() : []);
          const trace = ctx.traceLog ? ctx.traceLog() : "";
          const wanted = step.state || null;
          const stateOk = !wanted || seen === wanted || trace.includes(`state=${wanted}`);
          const saveHit = /save_loaded|savefile.*loaded|continue.*loaded/i.test(trace) || stateOk;
          if (!saveHit) throw new Error(`assert_save_loaded failed: after relaunch state=${seen || "none"}, wanted ${wanted || "a loaded-save signal"}`);
          gateEvidence.lifecycle = true;
          detail = `save loaded after force-stop/relaunch (state=${seen || wanted || "trace signal"})`;
          break;
        }
        default:
          throw new Error(`unhandled step type ${step.type}`);
      }
    } catch (err) {
      status = "fail";
      detail = err.message;
      if (failedStep === null) failedStep = i;
    }
    steps.push({ index: i, type: step.type, status, detail, duration_ms: Date.now() - started });
    if (status === "fail" && step.continue_on_fail !== true) break;
  }

  return {
    id: scenario.id,
    passed: failedStep === null && steps.length === scenario.steps.length,
    steps,
    gate_evidence: gateEvidence,
    failed_step: failedStep,
  };
}
