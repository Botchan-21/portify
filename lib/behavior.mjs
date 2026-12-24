/**
 * Behavior gates & anti-gaming (v3.11.0).
 *
 * Field failure this closes: a shell released its video wait with a
 * 30-second watchdog while the video was STUCK, and the gameplay/save
 * gates still passed because nothing looked for the bypass and VIDEO was
 * only evaluated when the porter remembered --expects-video.
 *
 * Rules:
 * - expects_video/expects_audio derive from the plan
 *   (runtime_expectations) and detected assets in the project, not only
 *   from porter flags. Flags may add an expectation; subtracting one
 *   requires --expectation-reason, recorded in the receipt.
 * - A watchdog/skip trace (GATE_BYPASS) fails VIDEO even when later
 *   frames are non-black and video_frames advanced.
 * - VIDEO duration: when the plan declares video_min_seconds, the
 *   video_frames delta must cover it (nominal 30fps derivation, labeled).
 */
import fs from "node:fs";
import path from "node:path";

const BYPASS_PATTERNS = [
  { id: "gate-bypass-token", regex: /\bGATE_BYPASS\b/ },
  { id: "video-skipped", regex: /video_skipped\s*=\s*[1-9]|video skipped|skipping video/i },
  { id: "video-watchdog", regex: /watchdog[^\n]*(skip|released|timeout|stuck)|video[^\n]*watchdog/i },
  { id: "video-ready-timeout", regex: /VideoPlayer\.isReady[^\n]*timeout|isReady timeout/i },
  { id: "video-stuck-rs0", regex: /\bSTUCK\s+rs=0\b/ },
];

export function detectGateBypass(rawLog) {
  const hits = [];
  for (const line of String(rawLog || "").split(/\r?\n/)) {
    for (const pattern of BYPASS_PATTERNS) {
      if (pattern.regex.test(line)) {
        hits.push({ id: pattern.id, line: line.trim().slice(0, 240) });
        break;
      }
    }
  }
  return hits;
}

const VIDEO_EXT = new Set([".mp4", ".webm", ".mkv", ".ogv", ".mov", ".bik", ".bk2"]);
const AUDIO_EXT = new Set([".ogg", ".mp3", ".wav", ".flac", ".m4a"]);
const SKIP_DIRS = new Set([".git", "node_modules", "receipts", "build", "dist", ".gradle"]);

/** Bounded asset scan of the project tree (depth 4) for expectation derivation. */
export function detectMediaAssets(projectDir) {
  const found = { video: [], audio: [] };
  if (!projectDir || !fs.existsSync(projectDir)) return found;
  const walk = (dir, depth) => {
    if (depth > 4) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name), depth + 1);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (VIDEO_EXT.has(ext) && found.video.length < 20) found.video.push(entry.name);
        if (AUDIO_EXT.has(ext) && found.audio.length < 20) found.audio.push(entry.name);
      }
    }
  };
  walk(projectDir, 0);
  return found;
}

export function deriveExpectations({ plan = null, args = {}, detected = { video: [], audio: [] } } = {}) {
  const declared = plan?.runtime_expectations || {};
  const sources = [];
  let expectsVideo = declared.expects_video;
  if (expectsVideo === undefined && detected.video.length > 0) {
    expectsVideo = true;
    sources.push(`video assets detected in project (${detected.video.slice(0, 3).join(", ")})`);
  }
  if (declared.expects_video !== undefined) sources.push("plan.runtime_expectations.expects_video");
  expectsVideo = Boolean(expectsVideo);
  let expectsAudio = declared.expects_audio;
  if (declared.expects_audio !== undefined) sources.push("plan.runtime_expectations.expects_audio");
  expectsAudio = expectsAudio === undefined ? true : Boolean(expectsAudio);

  const violations = [];
  const overrides = [];
  const reason = typeof args["expectation-reason"] === "string" ? args["expectation-reason"].trim() : "";
  const subtract = (flag, label, current, set) => {
    if (!args[flag] || !current) return;
    if (!reason) {
      violations.push(`--${flag} tries to subtract the ${label} expectation derived from ${sources.join("; ") || "defaults"} without --expectation-reason; expectation kept (flags may add, not silently subtract)`);
    } else {
      set(false);
      overrides.push(`${label} expectation removed by --${flag}: ${reason}`);
    }
  };
  if (args["expects-video"]) { expectsVideo = true; sources.push("--expects-video"); }
  if (args["expects-audio"]) { expectsAudio = true; sources.push("--expects-audio"); }
  subtract("no-video", "VIDEO", expectsVideo, (v) => { expectsVideo = v; });
  subtract("no-audio", "AUDIO", expectsAudio, (v) => { expectsAudio = v; });

  return {
    expectsVideo,
    expectsAudio,
    videoMinSeconds: Number(declared.video_min_seconds) > 0 ? Number(declared.video_min_seconds) : null,
    sources,
    violations,
    overrides,
    detected_video_assets: detected.video,
    detected_audio_assets: detected.audio,
  };
}

/**
 * Evaluate bypass + video-duration behavior over health samples and raw
 * log text. Returns checks/gateUpdates to merge after evaluateHealthSamples;
 * a bypass overrides any VIDEO pass the frame counters suggested.
 */
export function evaluateBehavior({ samples = [], rawLog = "", expectations, scenarioResult = null } = {}) {
  const checks = [];
  const gateUpdates = {};
  const bypass = detectGateBypass(rawLog);
  if (expectations.violations.length) {
    checks.push({
      id: "verify.expectation-override",
      status: "fail",
      message: expectations.violations.join("; "),
      repair_hint: "Pass --expectation-reason \"...\" to record why the expectation does not apply, or fix the plan declaration.",
    });
  }
  if (expectations.overrides.length) {
    checks.push({
      id: "verify.expectation-override",
      status: "pass",
      message: `Expectation override recorded: ${expectations.overrides.join("; ")}`,
    });
  }
  if (expectations.expectsVideo && bypass.length) {
    checks.push({
      id: "health.gate-bypass",
      status: "fail",
      message: `GATE_BYPASS detected (${bypass.map((b) => b.id).join(", ")}): ${bypass[0].line} — a watchdog/skip release cannot pass VIDEO even if later frames are non-black`,
      repair_hint: "Fix the video transport/decode path so the video actually plays; removing the watchdog without fixing playback will fail VIDEO on frame counters instead.",
    });
    gateUpdates.VIDEO = { status: "fail", reason: `GATE_BYPASS: ${bypass.map((b) => b.id).join(", ")}` };
  } else if (expectations.expectsVideo) {
    checks.push({
      id: "health.gate-bypass",
      status: "pass",
      message: "No watchdog/skip bypass trace found for the expected video",
    });
    if (expectations.videoMinSeconds) {
      const withVideo = samples.filter((s) => s.video_frames !== null && s.video_frames !== undefined);
      const delta = withVideo.length >= 2 ? withVideo[withVideo.length - 1].video_frames - withVideo[0].video_frames : 0;
      const approxSeconds = delta / 30;
      const scenarioVideo = Boolean(scenarioResult?.gate_evidence?.video);
      if (!scenarioVideo && approxSeconds < expectations.videoMinSeconds) {
        checks.push({
          id: "health.video-duration",
          status: "fail",
          message: `VIDEO duration insufficient: video_frames delta=${delta} (~${approxSeconds.toFixed(1)}s at nominal 30fps) below plan video_min_seconds=${expectations.videoMinSeconds}`,
        });
        gateUpdates.VIDEO = { status: "fail", reason: `video duration ~${approxSeconds.toFixed(1)}s < ${expectations.videoMinSeconds}s declared` };
      } else {
        checks.push({
          id: "health.video-duration",
          status: "pass",
          message: `VIDEO duration covered: video_frames delta=${delta} (~${approxSeconds.toFixed(1)}s at nominal 30fps) >= ${expectations.videoMinSeconds}s declared${scenarioVideo ? " (scenario assert_video evidence)" : ""}`,
        });
      }
    }
  }
  return { checks, gateUpdates, bypass };
}
