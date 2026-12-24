/**
 * Compat-layer PERF adapters (v3.11.0).
 *
 * A Wine/Box64/VKD3D shell emits no PortifyHealth, so PERF used to be
 * either hand-rolled telemetry or a free not_applicable_reason. The
 * official adapters measure what they can and label provenance:
 * - gfxinfo framestats measures SurfaceFlinger-presented frames, NOT
 *   internal game frame time.
 * - log-fps parses FPS lines the compat layer itself logged; frame time
 *   is derived (1000/fps), not measured per frame.
 * Neither is equated with emitter frame_p99_ms in receipts or matrix
 * reasons. compat-layer + N/A without an adapter is INCOMPLETE.
 */

function percentile(sorted, q) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

function summarize(frameMs, provenance) {
  const valid = frameMs.filter((v) => Number.isFinite(v) && v > 0 && v < 10000).sort((a, b) => a - b);
  if (!valid.length) return { samples: 0, p99_ms: null, median_ms: null, provenance };
  const mid = Math.floor(valid.length / 2);
  const median = valid.length % 2 === 1 ? valid[mid] : (valid[mid - 1] + valid[mid]) / 2;
  return {
    samples: valid.length,
    p99_ms: Number(percentile(valid, 0.99).toFixed(2)),
    median_ms: Number(median.toFixed(2)),
    provenance,
  };
}

/**
 * Parse `dumpsys gfxinfo <pkg> framestats` PROFILEDATA rows.
 * Row format (ns timestamps): flags,IntendedVsync,Vsync,OldestInputEvent,
 * NewestInputEvent,HandleInputStart,AnimationStart,PerformTraversalsStart,
 * DrawStart,SyncQueued,SyncStart,IssueDrawCommandsStart,SwapBuffers,
 * FrameCompleted,... Frame duration = FrameCompleted - IntendedVsync.
 */
export function parseGfxinfoFramestats(text) {
  const frameMs = [];
  let inProfile = false;
  for (const line of String(text || "").split(/\r?\n/)) {
    if (line.includes("---PROFILEDATA---")) {
      inProfile = !inProfile;
      continue;
    }
    if (!inProfile) continue;
    const cols = line.trim().split(",").map((c) => Number(c));
    if (cols.length < 14 || cols.some((c) => !Number.isFinite(c))) continue;
    const intended = cols[1];
    const completed = cols[13];
    if (intended > 0 && completed > intended) frameMs.push((completed - intended) / 1e6);
  }
  return summarize(
    frameMs,
    "gfxinfo framestats (SurfaceFlinger-presented frames via dumpsys gfxinfo; not internal game frame time)"
  );
}

/** Parse FPS log lines: fps=60, FPS: 59, 60 fps, frame rate 60. */
export function parseFpsLog(text) {
  const frameMs = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const m =
      line.match(/\bfps\s*[=:]\s*([0-9]+(?:\.[0-9]+)?)/i) ||
      line.match(/\b([0-9]+(?:\.[0-9]+)?)\s*fps\b/i) ||
      line.match(/frame\s*rate\s*[=:]\s*([0-9]+(?:\.[0-9]+)?)/i);
    if (!m) continue;
    const fps = Number(m[1]);
    if (fps > 0 && fps <= 1000) frameMs.push(1000 / fps);
  }
  return summarize(
    frameMs,
    "log-fps adapter (compat-layer FPS log lines; frame time derived as 1000/fps, not per-frame measured)"
  );
}

/**
 * Evaluate adapter evidence against a p99 budget. Returns a check +
 * optional PERF gate update; insufficient samples fail closed.
 */
export function evaluatePerfAdapter(evidence, { p99MsMax, minSamples = 5 } = {}) {
  const label = evidence?.provenance || "perf adapter";
  if (!evidence || !evidence.samples || evidence.p99_ms === null) {
    return {
      check: {
        id: "health.perf-adapter",
        status: "fail",
        message: `PERF adapter produced no usable frame samples (provenance: ${label}); PERF cannot pass on an empty adapter`,
      },
      gateUpdate: { status: "fail", reason: `PERF adapter empty (${label})` },
    };
  }
  if (evidence.samples < minSamples) {
    return {
      check: {
        id: "health.perf-adapter",
        status: "fail",
        message: `PERF adapter insufficient samples (${evidence.samples} < min_samples=${minSamples}; provenance: ${label})`,
      },
      gateUpdate: { status: "fail", reason: `PERF adapter insufficient samples (${label})` },
    };
  }
  const detail = `adapter p99=${evidence.p99_ms} ms, median=${evidence.median_ms} ms, samples=${evidence.samples}, budget=${p99MsMax} ms; provenance: ${label}`;
  if (Number.isFinite(p99MsMax) && evidence.p99_ms > p99MsMax) {
    return {
      check: { id: "health.perf-adapter", status: "fail", message: `PERF adapter over budget: ${detail}` },
      gateUpdate: { status: "fail", reason: `PERF adapter over budget: ${detail}` },
    };
  }
  return {
    check: { id: "health.perf-adapter", status: "pass", message: `PERF adapter measured: ${detail}` },
    gateUpdate: { status: "pass", reason: `PERF via adapter: ${detail}` },
  };
}
