/**
 * portify 9-Gate Verification Matrix (incl. PERF, v3.6.0; device
 * provenance per gate, v3.11.0), Per-Run PortifyHealth Heartbeat, Stub
 * Debt Ledger & Failure Patterns
 */

import fs from "node:fs";
import path from "node:path";

export const MATRIX_GATES = ["BOOT", "VISUAL", "INPUT", "AUDIO", "VIDEO", "LIFECYCLE", "PARITY", "SOAK", "PERF"];
export const MATRIX_SCHEMA_VERSION = "1.2";
export const VALID_GATE_STATUSES = ["pass", "fail", "not_run", "not_applicable"];

/**
 * Create a default 9-gate matrix where every gate starts as 'not_run' and PLAYABLE_OK is false.
 */
export function createDefaultMatrix(gameId = "unknown", repoCommit = "untracked") {
  const gates = {};
  for (const g of MATRIX_GATES) {
    gates[g] = {
      status: "not_run",
      reason: "Not yet executed",
      receipt: null,
      updated_at: null,
      repo_commit: null,
      apk_sha256: null,
      device_class: "unknown",
      fingerprint_sha256: null,
    };
  }
  return {
    schema_version: MATRIX_SCHEMA_VERSION,
    game_id: gameId,
    updated_at: new Date().toISOString(),
    repo_commit: repoCommit,
    apk_sha256: null,
    gates,
    human_signoff: {
      approved: false,
      reviewer: "",
      date: "",
      notes: "CLI cannot auto-grant PLAYABLE_OK; human playtest signoff is required.",
      repo_commit: "",
      apk_sha256: null,
    },
    playable_ok: false,
  };
}

/**
 * Gates whose pass must carry physical-device provenance for playable_ok
 * (v3.11.0, approved default): BOOT and PERF on a real phone; other gates
 * may be proven on an AVD. A not_applicable gate with a written reason is
 * exempt. Legacy matrices without device_class are "unknown", never
 * silently physical — playable_ok lapses until BOOT+PERF are re-proven.
 */
export const PHYSICAL_PROVENANCE_GATES = ["BOOT", "PERF"];

export function playableProvenanceProblems(matrix) {
  const problems = [];
  for (const g of PHYSICAL_PROVENANCE_GATES) {
    const entry = matrix?.gates?.[g];
    if (!entry || entry.status !== "pass") continue;
    if (entry.device_class !== "physical") {
      problems.push(`${g} pass provenance is '${entry.device_class || "unknown"}', playable_ok requires a physical device`);
    }
  }
  return problems;
}

/**
 * Recompute playable_ok: true ONLY if every gate is 'pass' (and NOT stale) or 'not_applicable' (with reason),
 * BOOT+PERF passes carry physical provenance, AND human_signoff.approved
 * === true (and NOT stale).
 */
export function recomputePlayableOk(matrix) {
  if (!matrix || !matrix.gates) return false;
  for (const g of MATRIX_GATES) {
    const entry = matrix.gates[g];
    if (!entry) return false;
    if (entry.stale === true) return false;
    if (entry.status === "pass") continue;
    if (entry.status === "not_applicable" && entry.reason && entry.reason.trim().length > 0) continue;
    return false;
  }
  if (playableProvenanceProblems(matrix).length > 0) return false;
  if (matrix.human_signoff?.stale === true) return false;
  return matrix.human_signoff?.approved === true;
}

/**
 * Annotate gate & signoff staleness against current non-receipt git diff / APK SHA-256.
 */
export function annotateMatrixStaleness(matrix, isCommitStaleFn, currentApkSha = null) {
  if (!matrix || !matrix.gates) return matrix;
  const copy = JSON.parse(JSON.stringify(matrix));
  for (const g of MATRIX_GATES) {
    const e = copy.gates[g];
    if (!e || (e.status !== "pass" && e.status !== "fail")) continue;
    const commitStale = Boolean(e.repo_commit && isCommitStaleFn && isCommitStaleFn(e.repo_commit));
    const apkStale = Boolean(currentApkSha && e.apk_sha256 && e.apk_sha256 !== currentApkSha);
    if (commitStale || apkStale) {
      e.stale = true;
    } else {
      delete e.stale;
    }
  }
  if (copy.human_signoff?.approved) {
    const hsCommitStale = Boolean(
      copy.human_signoff.repo_commit && isCommitStaleFn && isCommitStaleFn(copy.human_signoff.repo_commit)
    );
    const hsApkStale = Boolean(
      currentApkSha && copy.human_signoff.apk_sha256 && copy.human_signoff.apk_sha256 !== currentApkSha
    );
    if (hsCommitStale || hsApkStale) {
      copy.human_signoff.stale = true;
    } else {
      delete copy.human_signoff.stale;
    }
  }
  copy.playable_ok = recomputePlayableOk(copy);
  return copy;
}

/**
 * Load or initialize verification-matrix.json inside projectDir, update specified gate entries
 * (binding each gate pass/fail to repoCommit and apkSha256), recompute playable_ok, and save.
 */
export function updateMatrix(projectDir, gameId, updates = {}, meta = {}) {
  const matrixPath = path.join(projectDir, "verification-matrix.json");
  const repoCommit = meta.repoCommit || null;
  const apkSha256 = meta.apkSha256 || null;

  let matrix;
  if (fs.existsSync(matrixPath)) {
    try {
      matrix = JSON.parse(fs.readFileSync(matrixPath, "utf8"));
    } catch {
      matrix = createDefaultMatrix(gameId, repoCommit || "untracked");
    }
  } else {
    matrix = createDefaultMatrix(gameId, repoCommit || "untracked");
  }
  if (!matrix.gates) matrix.gates = createDefaultMatrix(gameId).gates;
  // Legacy 1.0 matrices predate the PERF gate: fill any missing gate as
  // not_run (never an invented pass) and stamp the current schema on write.
  for (const g of MATRIX_GATES) {
    if (!matrix.gates[g]) {
      matrix.gates[g] = {
        status: "not_run",
        reason: "Not yet executed (added by matrix schema 1.1)",
        receipt: null,
        updated_at: null,
        repo_commit: null,
        apk_sha256: null,
        device_class: "unknown",
        fingerprint_sha256: null,
      };
    }
  }
  matrix.schema_version = MATRIX_SCHEMA_VERSION;
  if (gameId && matrix.game_id === "unknown") matrix.game_id = gameId;

  const now = new Date().toISOString();
  for (const [gateName, entry] of Object.entries(updates)) {
    if (!MATRIX_GATES.includes(gateName)) continue;
    matrix.gates[gateName] = {
      status: VALID_GATE_STATUSES.includes(entry.status) ? entry.status : "not_run",
      reason: entry.reason || "",
      receipt: entry.receipt || null,
      updated_at: now,
      repo_commit: entry.repo_commit ?? repoCommit ?? matrix.gates[gateName]?.repo_commit ?? null,
      apk_sha256: entry.apk_sha256 ?? apkSha256 ?? matrix.gates[gateName]?.apk_sha256 ?? null,
      // Provenance binds to THIS run's device. It is never inherited from
      // a previous pass: re-running on an AVD must not keep a stale
      // physical label, and a manual update without a device is unknown.
      device_class: entry.device_class ?? meta.deviceClass ?? "unknown",
      fingerprint_sha256: entry.fingerprint_sha256 ?? meta.fingerprintSha256 ?? null,
    };
  }
  if (repoCommit) matrix.repo_commit = repoCommit;
  if (apkSha256) matrix.apk_sha256 = apkSha256;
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
    const quoted = line.match(/"PortifyHealth:\s*([^"]+)"/i);
    const m = quoted ? [null, quoted[1]] : line.match(/PortifyHealth[^:]*:\s*(.+)$/i);
    if (!m) continue;
    const kv = {};
    for (const tok of m[1].trim().split(/\s+/)) {
      const eq = tok.indexOf("=");
      if (eq > 0) kv[tok.slice(0, eq).toLowerCase()] = tok.slice(eq + 1).replace(/^["']|["',;]+$/g, "");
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
      frame_avg_ms: kv.frame_avg_ms !== undefined ? Number(kv.frame_avg_ms) : null,
      state: kv.state || null,
    });
  }
  return samples;
}

/**
 * Evaluate PortifyHealth samples against BOOT / RENDER / AUDIO / VIDEO expectations.
 * Isolates samples by `run` nonce (evaluating ONLY the latest active run) so stale logcat runs
 * can never mask a stalled or frozen new run!
 */
const PERF_EXCLUDED_STATES = new Set(["boot", "loading", "splash"]);

function fmtMs(n) {
  return String(Math.round(Number(n) * 100) / 100);
}

/**
 * PERF gate (v3.6.0): median frame_p99_ms across gameplay heartbeats of the
 * active run must fit the resolved budget. Enforce is the default and fails
 * closed on missing/invalid telemetry or too few samples; explicit warn mode
 * downgrades failures to warn and never writes the PERF gate. A written
 * notApplicableReason yields skip + PERF not_applicable. SOAK is never touched.
 */
function evaluatePerfSamples(runSamples, perfBudget, runLabel) {
  const reason = typeof perfBudget.notApplicableReason === "string" ? perfBudget.notApplicableReason.trim() : "";
  if (reason) {
    return {
      check: {
        id: "health.perf",
        status: "skip",
        message: `PERF not applicable (run '${runLabel}'): ${reason}`,
      },
      gateUpdate: { status: "not_applicable", reason: `PERF not applicable: ${reason}` },
    };
  }
  const warnOnly = perfBudget.mode === "warn";
  const fail = (message) => ({
    check: { id: "health.perf", status: warnOnly ? "warn" : "fail", message },
    gateUpdate: warnOnly ? undefined : { status: "fail", reason: message },
  });
  const p99MsMax = Number(perfBudget.p99MsMax);
  const minSamples = Number.isInteger(perfBudget.minSamples) && perfBudget.minSamples > 0 ? perfBudget.minSamples : 5;
  const budgetParts = [
    perfBudget.tierId || null,
    perfBudget.source ? `source=${perfBudget.source}` : null,
    perfBudget.tierDeclared === false ? "tier not declared" : null,
  ].filter(Boolean);
  const budgetNote = `budget ${fmtMs(p99MsMax)} ms` + (budgetParts.length ? ` (${budgetParts.join(", ")})` : "");
  if (!Number.isFinite(p99MsMax) || p99MsMax <= 0) {
    return fail(`PERF failed (run '${runLabel}'): invalid perf budget p99MsMax=${perfBudget.p99MsMax}`);
  }
  const gameplay = runSamples.filter((s) => !PERF_EXCLUDED_STATES.has(String(s.state || "").toLowerCase()));
  const invalid = gameplay.filter((s) => s.frame_p99_ms !== null && s.frame_p99_ms !== undefined &&
    (!Number.isFinite(s.frame_p99_ms) || s.frame_p99_ms <= 0));
  if (invalid.length > 0) {
    return fail(
      `PERF failed (run '${runLabel}'): invalid frame_p99_ms telemetry in ${invalid.length} gameplay heartbeat(s) ` +
        `(non-numeric or <= 0); update portify_pal.h and call portify_record_frame() per present`
    );
  }
  const measured = gameplay.filter((s) => s.frame_p99_ms !== null && s.frame_p99_ms !== undefined);
  if (measured.length === 0) {
    return fail(
      `PERF failed (run '${runLabel}'): missing frame_p99_ms telemetry in ${gameplay.length} gameplay heartbeat(s) ` +
        `against ${budgetNote}; update portify_pal.h and call portify_record_frame() per present, ` +
        `or declare performance.not_applicable_reason in port-plan.json`
    );
  }
  if (measured.length < minSamples) {
    return fail(
      `PERF failed (run '${runLabel}'): insufficient gameplay heartbeats with frame_p99_ms ` +
        `(${measured.length} < min_samples=${minSamples}) against ${budgetNote}`
    );
  }
  const sorted = measured.map((s) => s.frame_p99_ms).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const worst = sorted[sorted.length - 1];
  const detail =
    `median frame_p99_ms=${fmtMs(median)} ms, worst=${fmtMs(worst)} ms, samples=${measured.length}, ${budgetNote}`;
  if (median > p99MsMax) {
    return fail(`PERF failed (run '${runLabel}'): ${detail} — median exceeds the frame-time budget`);
  }
  return {
    check: { id: "health.perf", status: "pass", message: `PERF healthy (run '${runLabel}'): ${detail}` },
    gateUpdate: warnOnly ? undefined : { status: "pass", reason: detail },
  };
}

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
    if (opts.perfBudget) {
      const perf = evaluatePerfSamples([], opts.perfBudget, "none");
      checks.push(perf.check);
      if (perf.gateUpdate) gateUpdates.PERF = perf.gateUpdate;
    }
    return { checks, gateUpdates, activeRun: null, runCount: 0 };
  }

  // Group samples by `run` nonce in order of appearance and evaluate the LATEST run
  const runOrder = [];
  const byRun = new Map();
  for (const s of samples) {
    const rk = s.run || "__default__";
    if (!byRun.has(rk)) {
      byRun.set(rk, []);
      runOrder.push(rk);
    }
    byRun.get(rk).push(s);
  }
  const activeRunKey = runOrder[runOrder.length - 1];
  const runSamples = byRun.get(activeRunKey);
  const runLabel = activeRunKey === "__default__" ? "default" : activeRunKey;

  const first = runSamples[0];
  const last = runSamples[runSamples.length - 1];
  // Require monotonic frame progress when >=2 samples exist, or single-sample non-zero frame only if 1 sample
  const frameDelta =
    runSamples.length >= 2 && first.frame !== null && last.frame !== null
      ? last.frame - first.frame
      : runSamples.length === 1
      ? (last.frame ?? 0)
      : 0;
  const maxDraws = Math.max(...runSamples.map((s) => s.draws ?? 0));
  const totalPresentErr = Math.max(...runSamples.map((s) => s.present_err ?? 0));

  // 1. Game thread & render heartbeat
  if (frameDelta <= 0) {
    checks.push({
      id: "health.heartbeat",
      status: "fail",
      message: `Game thread stalled in run '${runLabel}': PortifyHealth frame did not advance (first=${first.frame}, last=${last.frame}, samples=${runSamples.length})`,
    });
    gateUpdates.BOOT = { status: "fail", reason: `Game thread frame counter stalled (run=${runLabel})` };
  } else if (maxDraws <= 0) {
    checks.push({
      id: "health.heartbeat",
      status: "fail",
      message: `Game thread advanced (${frameDelta} frames in run '${runLabel}') but draws=0 across all samples (nothing rendered)`,
    });
    gateUpdates.VISUAL = { status: "fail", reason: "draws=0 across all PortifyHealth samples" };
  } else if (totalPresentErr > 0) {
    checks.push({
      id: "health.heartbeat",
      status: "fail",
      message: `Swapchain present errors detected in run '${runLabel}' (present_err=${totalPresentErr})`,
    });
    gateUpdates.VISUAL = { status: "fail", reason: `present_err=${totalPresentErr}` };
  } else {
    const multiRunNote = runOrder.length > 1 ? ` (isolated latest run '${runLabel}' out of ${runOrder.length} runs)` : "";
    checks.push({
      id: "health.heartbeat",
      status: "pass",
      message: `PortifyHealth active${multiRunNote}: ${runSamples.length} sample(s), frame_delta=${frameDelta}, max_draws=${maxDraws}, present_err=0`,
    });
  }

  // 2. AUDIO health check
  if (expectsAudio) {
    const audioFramesDelta =
      runSamples.length >= 2 && first.audio_frames !== null && last.audio_frames !== null
        ? last.audio_frames - first.audio_frames
        : runSamples.length === 1
        ? (last.audio_frames ?? 0)
        : 0;
    const maxPeak = Math.max(...runSamples.map((s) => s.audio_peak ?? 0));
    const maxXrun = Math.max(...runSamples.map((s) => s.xrun ?? 0));

    if (audioFramesDelta <= 0) {
      checks.push({
        id: "health.audio",
        status: "fail",
        message: `AUDIO failed (run '${runLabel}'): audio_frames did not advance (first=${first.audio_frames}, last=${last.audio_frames})`,
      });
      gateUpdates.AUDIO = { status: "fail", reason: "audio_frames stalled (no audio output)" };
    } else if (maxPeak < minAudioPeak) {
      checks.push({
        id: "health.audio",
        status: "fail",
        message: `AUDIO failed (run '${runLabel}'): silent signal detected (max audio_peak=${maxPeak} < ${minAudioPeak}; 0 XRuns does not prove audible output)`,
      });
      gateUpdates.AUDIO = { status: "fail", reason: `Silent audio output (audio_peak=${maxPeak})` };
    } else if (maxXrun > maxXruns) {
      checks.push({
        id: "health.audio",
        status: "fail",
        message: `AUDIO failed (run '${runLabel}'): AAudio/Oboe XRun count ${maxXrun} exceeds threshold ${maxXruns}`,
      });
      gateUpdates.AUDIO = { status: "fail", reason: `Audio XRun count ${maxXrun} > ${maxXruns}` };
    } else {
      checks.push({
        id: "health.audio",
        status: "pass",
        message: `AUDIO healthy (run '${runLabel}'): audio_frames_delta=${audioFramesDelta}, max_peak=${maxPeak}, xrun=${maxXrun}`,
      });
      gateUpdates.AUDIO = { status: "pass", reason: `audio_frames_delta=${audioFramesDelta}, peak=${maxPeak}, xrun=${maxXrun}` };
    }
  }

  // 3. VIDEO health check
  if (expectsVideo) {
    const videoDelta =
      runSamples.length >= 2 && first.video_frames !== null && last.video_frames !== null
        ? last.video_frames - first.video_frames
        : runSamples.length === 1
        ? (last.video_frames ?? 0)
        : 0;
    if (videoDelta <= 0) {
      checks.push({
        id: "health.video",
        status: "fail",
        message: `VIDEO failed (run '${runLabel}'): video_frames did not advance during video scenario (first=${first.video_frames}, last=${last.video_frames})`,
      });
      gateUpdates.VIDEO = { status: "fail", reason: "video_frames did not advance" };
    } else {
      checks.push({
        id: "health.video",
        status: "pass",
        message: `VIDEO healthy (run '${runLabel}'): decoded ${videoDelta} video frame(s)`,
      });
      gateUpdates.VIDEO = { status: "pass", reason: `video_frames_delta=${videoDelta}` };
    }
  }

  // 4. PERF health check (only when a budget was resolved for this lane)
  if (opts.perfBudget) {
    const perf = evaluatePerfSamples(runSamples, opts.perfBudget, runLabel);
    checks.push(perf.check);
    if (perf.gateUpdate) gateUpdates.PERF = perf.gateUpdate;
  }

  return { checks, gateUpdates, activeRun: runLabel, runCount: runOrder.length };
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
      const fnM = sm[1].match(/fn=([^\s"']+)/i);
      const cntM = sm[1].match(/count=(\d+)/i);
      if (fnM) {
        const fn = fnM[1];
        const cnt = cntM ? Number(cntM[1]) : 1;
        stubs.set(fn, (stubs.get(fn) || 0) + cnt);
      }
    }
    const fm = line.match(/PortifyFallback[^:]*:\s*(.+)$/i);
    if (fm) {
      const addrM = fm[1].match(/addr=([^\s"']+)/i);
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
    const platHit = Boolean(sourcePlatform && (pat.source_platforms || []).includes(sourcePlatform));
    const pathHit = Boolean(chosenPath && (pat.paths || []).includes(chosenPath));
    const engHit = (pat.engine_tags || []).some((t) => engineStr.includes(t.toLowerCase()));
    if (engHit || (platHit && pathHit)) {
      matches.push(pat);
    }
  }
  return matches;
}
