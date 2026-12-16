/**
 * portify 8-Gate Verification Matrix, PortifyHealth Heartbeat, Stub Debt Ledger & Failure Patterns (v0.5.0)
 */

import fs from "node:fs";
import path from "node:path";

export const MATRIX_GATES = ["BOOT", "VISUAL", "INPUT", "AUDIO", "VIDEO", "LIFECYCLE", "PARITY", "SOAK"];
export const VALID_GATE_STATUSES = ["pass", "fail", "not_run", "not_applicable"];

/**
 * Create a default 8-gate matrix where every gate starts as 'not_run' and PLAYABLE_OK is false.
 */
export function createDefaultMatrix(gameId = "unknown") {
  const gates = {};
  for (const g of MATRIX_GATES) {
    gates[g] = { status: "not_run", reason: "Not yet executed", receipt: null, updated_at: null };
  }
  return {
    schema_version: "1.0",
    game_id: gameId,
    updated_at: new Date().toISOString(),
    gates,
    human_signoff: {
      approved: false,
      reviewer: "",
      date: "",
      notes: "CLI cannot auto-grant PLAYABLE_OK; human playtest signoff is required.",
    },
    playable_ok: false,
  };
}

/**
 * Recompute playable_ok: true ONLY if every gate is 'pass' or 'not_applicable' (with reason)
 * AND human_signoff.approved === true.
 */
export function recomputePlayableOk(matrix) {
  if (!matrix || !matrix.gates) return false;
  for (const g of MATRIX_GATES) {
    const entry = matrix.gates[g];
    if (!entry) return false;
    if (entry.status === "pass") continue;
    if (entry.status === "not_applicable" && entry.reason && entry.reason.trim().length > 0) continue;
    return false;
  }
  return matrix.human_signoff?.approved === true;
}

/**
 * Load or initialize verification-matrix.json inside projectDir, update specified gate entries,
 * recompute playable_ok, and save.
 */
export function updateMatrix(projectDir, gameId, updates = {}) {
  const matrixPath = path.join(projectDir, "verification-matrix.json");
  let matrix;
  if (fs.existsSync(matrixPath)) {
    try {
      matrix = JSON.parse(fs.readFileSync(matrixPath, "utf8"));
    } catch {
      matrix = createDefaultMatrix(gameId);
    }
  } else {
    matrix = createDefaultMatrix(gameId);
  }
  if (!matrix.gates) matrix.gates = createDefaultMatrix(gameId).gates;
  if (gameId && matrix.game_id === "unknown") matrix.game_id = gameId;

  const now = new Date().toISOString();
  for (const [gateName, entry] of Object.entries(updates)) {
    if (!MATRIX_GATES.includes(gateName)) continue;
    matrix.gates[gateName] = {
      status: VALID_GATE_STATUSES.includes(entry.status) ? entry.status : "not_run",
      reason: entry.reason || "",
      receipt: entry.receipt || null,
      updated_at: now,
    };
  }
  matrix.updated_at = now;
  matrix.playable_ok = recomputePlayableOk(matrix);
  fs.mkdirSync(projectDir, { recursive: true });
  fs.writeFileSync(matrixPath, JSON.stringify(matrix, null, 2) + "\n", "utf8");
  return { matrixPath, matrix };
}

/**
 * Parse PortifyHealth heartbeat lines:
 *   PortifyHealth: run=<nonce> frame=3600 draws=214 present_err=0 audio_frames=2880000 audio_peak=0.41 xrun=0 video_frames=0 state=battle
 */
export function parseHealthLog(rawLog) {
  const samples = [];
  for (const line of String(rawLog || "").split(/\r?\n/)) {
    if (!/PortifyHealth/i.test(line)) continue;
    const m = line.match(/PortifyHealth[^:]*:\s*(.+)$/i);
    if (!m) continue;
    const kv = {};
    for (const tok of m[1].trim().split(/\s+/)) {
      const eq = tok.indexOf("=");
      if (eq > 0) kv[tok.slice(0, eq).toLowerCase()] = tok.slice(eq + 1);
    }
    if (Object.keys(kv).length === 0) continue;
    samples.push({
      run: kv.run || null,
      frame: kv.frame !== undefined ? Number(kv.frame) : null,
      draws: kv.draws !== undefined ? Number(kv.draws) : null,
      present_err: kv.present_err !== undefined ? Number(kv.present_err) : 0,
      audio_frames: kv.audio_frames !== undefined ? Number(kv.audio_frames) : null,
      audio_peak: kv.audio_peak !== undefined ? Number(kv.audio_peak) : null,
      xrun: kv.xrun !== undefined ? Number(kv.xrun) : 0,
      video_frames: kv.video_frames !== undefined ? Number(kv.video_frames) : null,
      tex_bytes: kv.tex_bytes !== undefined ? Number(kv.tex_bytes) : null,
      frame_p99_ms: kv.frame_p99_ms !== undefined ? Number(kv.frame_p99_ms) : null,
      state: kv.state || null,
    });
  }
  return samples;
}

/**
 * Evaluate PortifyHealth samples against BOOT / RENDER / AUDIO / VIDEO expectations.
 */
export function evaluateHealthSamples(samples, opts = {}) {
  const expectsAudio = opts.expectsAudio !== false;
  const expectsVideo = opts.expectsVideo === true;
  const maxXruns = opts.maxXruns ?? 3;
  const minAudioPeak = opts.minAudioPeak ?? 0.001;

  const checks = [];
  const gateUpdates = {};

  if (!samples || samples.length === 0) {
    checks.push({
      id: "health.heartbeat",
      status: "fail",
      message: "No PortifyHealth heartbeat lines observed (cannot prove game thread, render, or audio health)",
    });
    gateUpdates.BOOT = { status: "fail", reason: "No PortifyHealth heartbeat observed" };
    return { checks, gateUpdates };
  }

  const first = samples[0];
  const last = samples[samples.length - 1];
  const frameDelta =
    samples.length >= 2 && first.frame !== null && last.frame !== null
      ? last.frame - first.frame
      : last.frame ?? 0;
  const maxDraws = Math.max(...samples.map((s) => s.draws ?? 0));
  const totalPresentErr = Math.max(...samples.map((s) => s.present_err ?? 0));

  // 1. Game thread & render heartbeat
  if (frameDelta <= 0) {
    checks.push({
      id: "health.heartbeat",
      status: "fail",
      message: `Game thread stalled: PortifyHealth frame did not advance (first=${first.frame}, last=${last.frame})`,
    });
    gateUpdates.BOOT = { status: "fail", reason: "Game thread frame counter stalled" };
  } else if (maxDraws <= 0) {
    checks.push({
      id: "health.heartbeat",
      status: "fail",
      message: `Game thread advanced (${frameDelta} frames) but draws=0 across all samples (nothing rendered)`,
    });
    gateUpdates.VISUAL = { status: "fail", reason: "draws=0 across all PortifyHealth samples" };
  } else if (totalPresentErr > 0) {
    checks.push({
      id: "health.heartbeat",
      status: "fail",
      message: `Swapchain present errors detected (present_err=${totalPresentErr})`,
    });
    gateUpdates.VISUAL = { status: "fail", reason: `present_err=${totalPresentErr}` };
  } else {
    checks.push({
      id: "health.heartbeat",
      status: "pass",
      message: `PortifyHealth active: ${samples.length} sample(s), frame_delta=${frameDelta}, max_draws=${maxDraws}, present_err=0`,
    });
  }

  // 2. AUDIO health check (zero underruns != working audio; must have advancing frames AND non-zero peak)
  if (expectsAudio) {
    const audioFramesDelta =
      samples.length >= 2 && first.audio_frames !== null && last.audio_frames !== null
        ? last.audio_frames - first.audio_frames
        : last.audio_frames ?? 0;
    const maxPeak = Math.max(...samples.map((s) => s.audio_peak ?? 0));
    const maxXrun = Math.max(...samples.map((s) => s.xrun ?? 0));

    if (audioFramesDelta <= 0) {
      checks.push({
        id: "health.audio",
        status: "fail",
        message: `AUDIO failed: audio_frames did not advance (first=${first.audio_frames}, last=${last.audio_frames})`,
      });
      gateUpdates.AUDIO = { status: "fail", reason: "audio_frames stalled (no audio output)" };
    } else if (maxPeak < minAudioPeak) {
      checks.push({
        id: "health.audio",
        status: "fail",
        message: `AUDIO failed: silent signal detected (max audio_peak=${maxPeak} < ${minAudioPeak}; 0 XRuns does not prove audible output)`,
      });
      gateUpdates.AUDIO = { status: "fail", reason: `Silent audio output (audio_peak=${maxPeak})` };
    } else if (maxXrun > maxXruns) {
      checks.push({
        id: "health.audio",
        status: "fail",
        message: `AUDIO failed: AAudio/Oboe XRun count ${maxXrun} exceeds threshold ${maxXruns}`,
      });
      gateUpdates.AUDIO = { status: "fail", reason: `Audio XRun count ${maxXrun} > ${maxXruns}` };
    } else {
      checks.push({
        id: "health.audio",
        status: "pass",
        message: `AUDIO healthy: audio_frames_delta=${audioFramesDelta}, max_peak=${maxPeak}, xrun=${maxXrun}`,
      });
      gateUpdates.AUDIO = { status: "pass", reason: `audio_frames_delta=${audioFramesDelta}, peak=${maxPeak}, xrun=${maxXrun}` };
    }
  }

  // 3. VIDEO health check (when checkpoint/scenario expects video playback)
  if (expectsVideo) {
    const videoDelta =
      samples.length >= 2 && first.video_frames !== null && last.video_frames !== null
        ? last.video_frames - first.video_frames
        : last.video_frames ?? 0;
    if (videoDelta <= 0) {
      checks.push({
        id: "health.video",
        status: "fail",
        message: `VIDEO failed: video_frames did not advance during video scenario (first=${first.video_frames}, last=${last.video_frames})`,
      });
      gateUpdates.VIDEO = { status: "fail", reason: "video_frames did not advance" };
    } else {
      checks.push({
        id: "health.video",
        status: "pass",
        message: `VIDEO healthy: decoded ${videoDelta} video frame(s)`,
      });
      gateUpdates.VIDEO = { status: "pass", reason: `video_frames_delta=${videoDelta}` };
    }
  }

  return { checks, gateUpdates };
}

/**
 * Parse Stub Debt & Interpreter Fallback logs:
 *   PortifyStub: fn=__sceSasConcatenateATRAC3 count=14
 *   PortifyFallback: addr=0x08F30010 count=420
 */
export function parseStubDebt(rawLog) {
  const stubs = new Map();
  const fallbacks = new Map();
  for (const line of String(rawLog || "").split(/\r?\n/)) {
    const sm = line.match(/PortifyStub[^:]*:\s*(.+)$/i);
    if (sm) {
      const fnM = sm[1].match(/fn=([^\s]+)/i);
      const cntM = sm[1].match(/count=(\d+)/i);
      if (fnM) {
        const fn = fnM[1];
        const cnt = cntM ? Number(cntM[1]) : 1;
        stubs.set(fn, (stubs.get(fn) || 0) + cnt);
      }
    }
    const fm = line.match(/PortifyFallback[^:]*:\s*(.+)$/i);
    if (fm) {
      const addrM = fm[1].match(/addr=([^\s]+)/i);
      const cntM = fm[1].match(/count=(\d+)/i);
      if (addrM) {
        const addr = addrM[1];
        const cnt = cntM ? Number(cntM[1]) : 1;
        fallbacks.set(addr, (fallbacks.get(addr) || 0) + cnt);
      }
    }
  }
  const stubList = [...stubs.entries()].map(([fn, count]) => ({ fn, count })).sort((a, b) => b.count - a.count);
  const fallbackList = [...fallbacks.entries()].map(([addr, count]) => ({ addr, count })).sort((a, b) => b.count - a.count);
  return {
    total_stub_calls: stubList.reduce((acc, x) => acc + x.count, 0),
    unique_stubs: stubList.length,
    stubs: stubList,
    total_fallback_calls: fallbackList.reduce((acc, x) => acc + x.count, 0),
    unique_fallbacks: fallbackList.length,
    fallbacks: fallbackList,
  };
}

/**
 * Match known Failure Patterns from patterns/failure-patterns.json against plan/source metadata.
 */
export function matchFailurePatterns(portifyRoot, { sourcePlatform, chosenPath, detectedEngines = [] }) {
  const pPath = path.join(portifyRoot, "patterns", "failure-patterns.json");
  if (!fs.existsSync(pPath)) return [];
  let lib;
  try {
    lib = JSON.parse(fs.readFileSync(pPath, "utf8"));
  } catch {
    return [];
  }
  const engineStr = detectedEngines.join(" ").toLowerCase();
  const matches = [];
  for (const pat of lib.patterns || []) {
    const platHit = !sourcePlatform || (pat.source_platforms || []).includes(sourcePlatform);
    const pathHit = !chosenPath || (pat.paths || []).includes(chosenPath);
    const engHit = (pat.engine_tags || []).some((t) => engineStr.includes(t.toLowerCase()));
    if (engHit || (platHit && pathHit)) {
      matches.push(pat);
    }
  }
  return matches;
}
