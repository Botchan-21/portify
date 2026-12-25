/**
 * Downstream recomp evidence chain validation (v3.12.1).
 *
 * Codegen evidence (L2) does not imply host build, boot, parity, or PERF.
 * This validator computes the highest defensible downstream level from a
 * chain receipt bound to a real tool-run receipt. Producer claims are
 * diagnostic only; stale generated code, hidden stubs, hybrid fallback
 * without dispatch accounting, undeclared parity tolerance, and host PERF
 * dressed as Android PERF are rejected.
 */

const SHA256 = /^[0-9a-f]{64}$/;
const STATUSES = ["measured", "blocked_proven", "unmeasured", "not_applicable"];
const STAGE_KEYS = ["L3_host_build", "L4_boot", "L5_parity", "L6_perf"];

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function stageErrors(stage, key) {
  const errors = [];
  if (!isObject(stage)) return [`${key} must be an object`];
  if (!STATUSES.includes(stage.status)) errors.push(`${key}.status must be ${STATUSES.join("|")}`);
  if (stage.status === "not_applicable" && !String(stage.reason || "").trim()) {
    errors.push(`${key} not_applicable requires a reason`);
  }
  if (stage.status === "blocked_proven") {
    if (!String(stage.blocker || "").trim()) errors.push(`${key} blocked_proven requires a blocker`);
    if (!Array.isArray(stage.blocker_evidence) || stage.blocker_evidence.length === 0) {
      errors.push(`${key} blocked_proven requires blocker_evidence`);
    }
  }
  return errors;
}

export function validateRecompChain(chain, { toolRun = null } = {}) {
  const errors = [];
  if (!isObject(chain)) return { valid: false, errors: ["recomp chain is not an object"], level: null };
  if (chain.schema_version !== "1.0") errors.push("recomp chain schema_version must be 1.0");
  if (chain.kind !== "recomp-chain-evidence") errors.push("recomp chain kind must be recomp-chain-evidence");
  const scanForbidden = (value, trail) => {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if (["playable_ok", "maturity", "integration"].includes(key)) {
        errors.push(`recomp chain must not carry ${trail}${key}; matrix/registry own that claim`);
      }
      scanForbidden(child, `${trail}${key}.`);
    }
  };
  scanForbidden(chain, "");
  if (!String(chain.capability || "").trim()) errors.push("recomp chain capability is required");
  if (!String(chain.platform || "").trim()) errors.push("recomp chain platform is required");

  const ref = chain.codegen_ref || {};
  if (!SHA256.test(String(ref.run_id || ""))) errors.push("codegen_ref.run_id must be a sha256 digest");
  if (!SHA256.test(String(ref.input_sha256 || ""))) errors.push("codegen_ref.input_sha256 must be a sha256 digest");
  if (!SHA256.test(String(ref.output_inventory_sha256 || ""))) {
    errors.push("codegen_ref.output_inventory_sha256 must be a sha256 digest");
  }
  if (!["T1", "T2"].includes(ref.trust_level)) {
    errors.push("codegen_ref.trust_level must be T1 or T2; T0/failed runs cannot be chained");
  }

  const stages = chain.stages || {};
  for (const key of STAGE_KEYS) errors.push(...stageErrors(stages[key], key));
  const measured = Object.fromEntries(STAGE_KEYS.map((key) => [key, stages[key]?.status === "measured"]));
  const anyMeasured = Object.values(measured).some(Boolean);

  if (anyMeasured && !toolRun) {
    errors.push("measured downstream stages require the referenced tool-run receipt");
  }
  if (toolRun) {
    if (toolRun.run_id !== ref.run_id) errors.push("tool-run run_id does not match codegen_ref.run_id");
    if (!["T1", "T2"].includes(toolRun.trust_level)) errors.push("tool-run trust_level is not chainable");
    if (toolRun.failure) errors.push("tool-run has a failure and cannot be chained");
    if (toolRun.output_inventory?.valid !== true) errors.push("tool-run output_inventory is not valid");
    if (toolRun.output_inventory?.inventory_sha256 !== ref.output_inventory_sha256) {
      errors.push("codegen_ref.output_inventory_sha256 does not match the tool-run inventory");
    }
    if (toolRun.input?.sha256 && toolRun.input.sha256 !== ref.input_sha256) {
      errors.push("codegen_ref.input_sha256 does not match the tool-run input");
    }
    if (toolRun.trust_level !== ref.trust_level) {
      errors.push("codegen_ref.trust_level does not match the tool-run trust_level; the chain cannot raise trust");
    }
    if (toolRun.capability && chain.capability && toolRun.capability !== chain.capability) {
      errors.push("chain capability does not match the tool-run capability");
    }
    if (toolRun.tool_id && ref.tool_id && toolRun.tool_id !== ref.tool_id) {
      errors.push("codegen_ref.tool_id does not match the tool-run tool_id");
    }
  }

  const runtime = chain.runtime || {};
  if (anyMeasured) {
    if (!String(runtime.name || "").trim()) errors.push("runtime.name is required for measured stages");
    if (!String(runtime.commit || "").trim()) errors.push("runtime.commit is required for measured stages");
    for (const dep of runtime.dependencies || []) {
      if (!String(dep.resolved_commit || "").trim()) {
        errors.push(`runtime dependency ${dep.name || "(unnamed)"} requires resolved_commit`);
      }
    }
  }

  const l3 = stages.L3_host_build || {};
  let l3OpensBoot = false;
  if (measured.L3_host_build) {
    if (l3.generated_inventory_sha256 !== ref.output_inventory_sha256) {
      errors.push("L3 generated_inventory_sha256 is stale; it must equal codegen_ref.output_inventory_sha256");
    }
    if (!SHA256.test(String(l3.executable?.sha256 || ""))) {
      errors.push("L3 measured requires executable.sha256");
    }
    if (!Number.isInteger(l3.stub_count) || l3.stub_count < 0) errors.push("L3 measured requires stub_count");
    if (!Number.isInteger(l3.unresolved_symbol_count) || l3.unresolved_symbol_count < 0) {
      errors.push("L3 measured requires unresolved_symbol_count");
    }
    if (l3.label === "host-build" && (l3.stub_count > 0 || l3.unresolved_symbol_count > 0)) {
      errors.push("L3 label host-build is invalid with stubs/unresolved symbols; use host-build-with-stubs");
    }
    if (Array.isArray(l3.stubs)) {
      if (l3.stubs.length !== l3.stub_count) {
        errors.push(`L3 stub inventory lists ${l3.stubs.length} stub(s) but stub_count is ${l3.stub_count}; stubs cannot be hidden by count mismatch`);
      }
      if (l3.label === "host-build" && l3.stubs.length > 0) {
        errors.push("L3 label host-build is invalid with a non-empty stub inventory; use host-build-with-stubs");
      }
    }
    if (!["host-build", "host-build-with-stubs", "compile-only"].includes(l3.label)) {
      errors.push("L3 label must be host-build|host-build-with-stubs|compile-only");
    }
    l3OpensBoot = ["host-build", "host-build-with-stubs"].includes(l3.label);
  }

  const l4 = stages.L4_boot || {};
  if (measured.L4_boot) {
    if (!measured.L3_host_build || !l3OpensBoot) errors.push("L4 measured requires an L3 host build (compile-only does not open boot)");
    if (!["smoke", "boot", "hybrid-boot"].includes(l4.kind)) errors.push("L4 kind must be smoke|boot|hybrid-boot");
    if (!String(l4.milestone || "").trim()) errors.push("L4 measured requires a milestone");
    if (l4.milestone_declared_before_run !== true) errors.push("L4 milestone must be declared before the run");
    if (!Number.isInteger(l4.runs) || l4.runs < 3) errors.push("L4 measured requires at least 3 runs");
    if (!Number.isInteger(l4.runs_reached) || l4.runs_reached < 0 || l4.runs_reached > l4.runs) {
      errors.push("L4 runs_reached must be an integer within runs");
    }
    if (l4.runs_reached !== l4.runs) {
      errors.push("L4 measured requires the milestone reached on every run; partial reach is not a measured smoke/boot");
    }
    for (const field of ["log_sha256", "frame_sha256"]) {
      if (l4[field] !== undefined && l4[field] !== null && !SHA256.test(String(l4[field]))) {
        errors.push(`L4 ${field} must be a sha256 digest`);
      }
    }
    if (!String(l4.exit_classification || "").trim()) errors.push("L4 measured requires exit_classification");
    if (l4.kind === "boot" && !l4.frame_sha256 && !l4.log_sha256) {
      errors.push("L4 boot requires frame_sha256 or log_sha256 evidence; otherwise label it smoke");
    }
    if (runtime.hybrid?.emulator_fallback === true) {
      if (typeof l4.native_dispatch_ratio !== "number" || !Number.isInteger(l4.fallback_dispatch_count)) {
        errors.push("hybrid emulator fallback requires native_dispatch_ratio and fallback_dispatch_count");
      } else if (l4.native_dispatch_ratio < 0.5 && l4.kind !== "hybrid-boot") {
        errors.push("native_dispatch_ratio below 0.5 must be labeled hybrid-boot");
      }
    }
  }

  const l5 = stages.L5_parity || {};
  if (measured.L5_parity) {
    if (!measured.L4_boot) errors.push("L5 measured requires L4");
    if (!l5.oracle?.kind || !l5.oracle?.version || !SHA256.test(String(l5.oracle?.lock_hash || ""))) {
      errors.push("L5 measured requires oracle kind, version, and lock_hash");
    }
    if (!String(l5.scenario || "").trim()) errors.push("L5 measured requires a scenario");
    if (!SHA256.test(String(l5.input_sequence_sha256 || ""))) {
      errors.push("L5 measured requires input_sequence_sha256");
    }
    if (l5.tolerance?.declared_before_run !== true) {
      errors.push("L5 tolerance must be declared before the run");
    }
    if (!Array.isArray(l5.compared) || l5.compared.length === 0) {
      errors.push("L5 measured requires compared surfaces");
    }
    if (!l5.result || typeof l5.result !== "object" || Object.keys(l5.result).length === 0) {
      errors.push("L5 measured requires a non-empty result object");
    }
  }

  const l6 = stages.L6_perf || {};
  if (measured.L6_perf) {
    if (!measured.L4_boot) errors.push("L6 measured requires L4");
    if (!String(l6.workload || "").trim()) errors.push("L6 measured requires a workload");
    if (!Number.isInteger(l6.samples) || l6.samples < 300) errors.push("L6 measured requires at least 300 samples");
    const { frame_p50_ms: p50, frame_p95_ms: p95, frame_p99_ms: p99 } = l6;
    if (![p50, p95, p99].every((value) => typeof value === "number" && value > 0) || !(p50 <= p95 && p95 <= p99)) {
      errors.push("L6 frame percentiles must be positive and ordered p50 <= p95 <= p99");
    }
    if (!chain.host?.class) errors.push("L6 measured requires host.class");
    if (!Number.isInteger(l6.duration_ms) || l6.duration_ms <= 0) errors.push("L6 measured requires duration_ms");
    if (!Number.isInteger(l6.repetitions) || l6.repetitions < 1) errors.push("L6 measured requires repetitions");
    if (chain.host?.class !== "physical" && l6.claims_android_perf === true) {
      errors.push("non-physical host PERF cannot claim Android PERF");
    }
  }

  // Without the referenced tool-run receipt the codegen level itself is
  // unverified; an all-unmeasured skeleton must not compute to L2.
  let level = toolRun ? "L2" : "unverified";
  if (measured.L3_host_build && l3OpensBoot) level = "L3";
  else if (measured.L3_host_build) level = "L3-compile-only";
  if (measured.L4_boot && level === "L3") level = l4.kind === "smoke" ? "L4-smoke" : "L4";
  if (measured.L5_parity && String(level).startsWith("L4")) level = "L5";
  if (measured.L6_perf && String(level).startsWith("L4")) level = "L6";
  if (measured.L5_parity && measured.L6_perf && level === "L6") level = "L5+L6";
  if (chain.level_claimed && chain.level_claimed !== level) {
    errors.push(`level_claimed ${chain.level_claimed} does not match validator-computed level ${level}`);
  }
  return { valid: errors.length === 0, errors, level };
}
