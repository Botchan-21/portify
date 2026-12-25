/**
 * Pilot evidence ledger validation (v3.12.1).
 *
 * A pilot claim is not a free-form string. Registry entries that claim
 * beta/stable/pilot-verified must reference a capability record in a
 * metrics/pilot-<version>.json ledger, and that record must be MEASURED at
 * L2 or above (real tool + lawful real input). L0 fixture and L1 synthetic
 * evidence remain useful, but they cannot raise integration/maturity claims.
 */
import fs from "node:fs";
import path from "node:path";

export const PILOT_LEVELS = ["L0", "L1", "L2", "L3", "L4", "L5", "L6"];
export const PILOT_STATUSES = ["MEASURED", "BLOCKED_PROVEN", "UNMEASURED"];

const SHA256 = /^[0-9a-f]{64}$/;
const REF = /^(metrics\/pilot-[0-9]+\.[0-9]+\.[0-9]+\.json)#([a-z0-9][a-z0-9-]*)$/;

export function pilotLevelRank(level) {
  return PILOT_LEVELS.indexOf(level);
}

/**
 * Shape check shared by every registry validator: pilot_evidence must be a
 * ledger reference string or a non-empty array of them. Free-form strings,
 * empty arrays, and non-string entries are not evidence in any registry,
 * not only where the full ledger resolution runs.
 */
export function hasPilotEvidenceRefs(value) {
  const refs = Array.isArray(value) ? value : value ? [value] : [];
  return refs.length > 0 && refs.every((ref) => typeof ref === "string" && REF.test(ref.trim()));
}

/** Minimum ledger level per claim: codegen L2 cannot carry beta/stable. */
export function minimumLevelForClaim(entry) {
  if (entry?.maturity === "stable") return "L4";
  if (entry?.maturity === "beta") return "L3";
  return "L2";
}

export function validatePilotLedger(ledger) {
  const errors = [];
  if (!ledger || typeof ledger !== "object") return ["pilot ledger is not an object"];
  if (ledger.schema_version !== "1.0") errors.push("pilot ledger schema_version must be 1.0");
  if (!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(String(ledger.release || ""))) {
    errors.push("pilot ledger release must be an exact x.y.z version");
  }
  if (!Array.isArray(ledger.capabilities)) {
    errors.push("pilot ledger capabilities must be an array");
    return errors;
  }
  const seen = new Set();
  for (const record of ledger.capabilities) {
    const label = `pilot capability ${record?.capability || "(missing capability)"}`;
    if (!record?.capability || typeof record.capability !== "string") {
      errors.push(`${label}: missing capability id`);
      continue;
    }
    if (seen.has(record.capability)) errors.push(`${label}: duplicate capability record`);
    seen.add(record.capability);
    if (!PILOT_STATUSES.includes(record.status)) {
      errors.push(`${label}: status must be ${PILOT_STATUSES.join("|")}`);
    }
    if (!PILOT_LEVELS.includes(record.level)) {
      errors.push(`${label}: level must be ${PILOT_LEVELS.join("|")}`);
    }
    if (!Array.isArray(record.limitations)) errors.push(`${label}: limitations must be an array`);
    if (record.status === "MEASURED") {
      if (pilotLevelRank(record.level) < 1) errors.push(`${label}: MEASURED requires at least L1 evidence`);
      if (!SHA256.test(String(record.run_id || ""))) errors.push(`${label}: MEASURED requires a sha256 run_id`);
      if (!SHA256.test(String(record.input_sha256 || ""))) errors.push(`${label}: MEASURED requires input_sha256`);
      if (!SHA256.test(String(record.tool_executable_sha256 || ""))) {
        errors.push(`${label}: MEASURED requires tool_executable_sha256`);
      }
      if (typeof record.input_provenance !== "string" || record.input_provenance.trim().length < 12) {
        errors.push(`${label}: MEASURED requires substantive input_provenance`);
      }
      if (typeof record.tool_provenance !== "string" || record.tool_provenance.trim().length < 12) {
        errors.push(`${label}: MEASURED requires substantive tool_provenance`);
      }
      if (!Array.isArray(record.limitations) || record.limitations.length === 0 ||
          record.limitations.some((item) => typeof item !== "string" || !item.trim())) {
        errors.push(`${label}: MEASURED requires non-empty limitations (what the pilot does not prove)`);
      }
      if (record.verdict !== "pass") errors.push(`${label}: MEASURED requires verdict "pass"`);
    }
    if (record.status === "BLOCKED_PROVEN") {
      if (!record.blocker || typeof record.blocker !== "string") {
        errors.push(`${label}: BLOCKED_PROVEN requires a blocker explanation`);
      }
      if (!Array.isArray(record.blocker_evidence) || record.blocker_evidence.length === 0) {
        errors.push(`${label}: BLOCKED_PROVEN requires blocker_evidence`);
      }
      if (pilotLevelRank(record.level) >= 2) {
        errors.push(`${label}: BLOCKED_PROVEN cannot also claim L2+ pilot evidence`);
      }
    }
    if (record.status === "UNMEASURED" && pilotLevelRank(record.level) >= 2) {
      errors.push(`${label}: UNMEASURED cannot claim L2+ pilot evidence`);
    }
  }
  errors.push(...validateRuntimeEvidence(ledger.runtime_evidence));
  return errors;
}

const RUNTIME_SLICES = {
  "host-build": "L3",
  "runtime-boot": "L4",
  parity: "L5",
  perf: "L6",
};

/**
 * Runtime slice records are claims too: a MEASURED L3-L6 slice must carry
 * the same class of proof the chain validator demands, not just a status
 * string. Fabricated MEASURED perf/boot records fail here.
 */
export function validateRuntimeEvidence(records) {
  const errors = [];
  if (records === undefined) return errors;
  if (!Array.isArray(records)) return ["pilot ledger runtime_evidence must be an array"];
  const seen = new Set();
  for (const record of records) {
    const label = `runtime evidence ${record?.slice || "(missing slice)"}`;
    const requiredLevel = RUNTIME_SLICES[record?.slice];
    if (!requiredLevel) { errors.push(`${label}: slice must be ${Object.keys(RUNTIME_SLICES).join("|")}`); continue; }
    if (seen.has(record.slice)) errors.push(`${label}: duplicate slice record`);
    seen.add(record.slice);
    if (!PILOT_STATUSES.includes(record.status)) errors.push(`${label}: status must be ${PILOT_STATUSES.join("|")}`);
    if (!Array.isArray(record.limitations) || record.limitations.length === 0) {
      errors.push(`${label}: limitations must be a non-empty array`);
    }
    if (record.status === "BLOCKED_PROVEN" &&
        (!record.blocker || !Array.isArray(record.blocker_evidence) || record.blocker_evidence.length === 0)) {
      errors.push(`${label}: BLOCKED_PROVEN requires blocker and blocker_evidence`);
    }
    if (record.status === "UNMEASURED" && pilotLevelRank(record.level) >= pilotLevelRank(requiredLevel)) {
      errors.push(`${label}: UNMEASURED cannot claim ${requiredLevel}`);
    }
    if (record.status !== "MEASURED") continue;
    if (record.level !== requiredLevel) errors.push(`${label}: MEASURED ${record.slice} must be level ${requiredLevel}`);
    if (record.slice === "host-build") {
      if (!["host-build", "host-build-with-stubs"].includes(record.label)) {
        errors.push(`${label}: label must be host-build|host-build-with-stubs (compile-only is not L3)`);
      }
      if (!SHA256.test(String(record.codegen_run_id || ""))) errors.push(`${label}: MEASURED requires codegen_run_id`);
      if (!SHA256.test(String(record.generated_inventory_sha256 || ""))) errors.push(`${label}: MEASURED requires generated_inventory_sha256`);
      if (!SHA256.test(String(record.executable_sha256 || ""))) errors.push(`${label}: MEASURED requires executable_sha256`);
      if (!Number.isInteger(record.stub_count) || record.stub_count < 0) errors.push(`${label}: MEASURED requires stub_count`);
      if (!Number.isInteger(record.unresolved_symbol_count) || record.unresolved_symbol_count < 0) {
        errors.push(`${label}: MEASURED requires unresolved_symbol_count`);
      }
      if (record.label === "host-build" && (record.stub_count > 0 || record.unresolved_symbol_count > 0)) {
        errors.push(`${label}: host-build label is invalid with stubs/unresolved symbols`);
      }
    }
    if (record.slice === "runtime-boot") {
      if (!String(record.milestone || "").trim()) errors.push(`${label}: MEASURED requires a predeclared milestone`);
      if (!Number.isInteger(record.runs) || record.runs < 3) errors.push(`${label}: MEASURED requires at least 3 runs`);
      if (record.runs_reached !== record.runs) errors.push(`${label}: MEASURED requires the milestone reached on every run`);
      if (!SHA256.test(String(record.log_sha256 || ""))) errors.push(`${label}: MEASURED requires log_sha256`);
      if (!String(record.exit_classification || "").trim()) errors.push(`${label}: MEASURED requires exit_classification`);
    }
    if (record.slice === "parity") {
      if (!record.oracle?.kind || !record.oracle?.version || !SHA256.test(String(record.oracle?.lock_hash || ""))) {
        errors.push(`${label}: MEASURED requires oracle kind, version, and lock_hash`);
      }
      if (!String(record.scenario || "").trim()) errors.push(`${label}: MEASURED requires a scenario`);
      if (record.tolerance?.declared_before_run !== true) errors.push(`${label}: tolerance must be declared before the run`);
      if (!record.result || typeof record.result !== "object") errors.push(`${label}: MEASURED requires a result object`);
    }
    if (record.slice === "perf") {
      if (!String(record.workload || "").trim()) errors.push(`${label}: MEASURED requires a workload`);
      if (!Number.isInteger(record.samples) || record.samples < 300) errors.push(`${label}: MEASURED requires at least 300 samples`);
      if (!Number.isInteger(record.duration_ms) || record.duration_ms <= 0) errors.push(`${label}: MEASURED requires duration_ms`);
      if (!Number.isInteger(record.repetitions) || record.repetitions < 1) errors.push(`${label}: MEASURED requires repetitions`);
      const { frame_p50_ms: p50, frame_p95_ms: p95, frame_p99_ms: p99 } = record;
      if (![p50, p95, p99].every((v) => typeof v === "number" && v > 0) || !(p50 <= p95 && p95 <= p99)) {
        errors.push(`${label}: frame percentiles must be positive and ordered p50 <= p95 <= p99`);
      }
      if (record.host_class !== "physical" && record.claims_android_perf === true) {
        errors.push(`${label}: non-physical host PERF cannot claim Android PERF`);
      }
    }
  }
  return errors;
}

export function parsePilotEvidenceRef(ref) {
  const match = REF.exec(String(ref || "").trim());
  if (!match) return null;
  return { file: match[1], capability: match[2] };
}

export function validatePilotEvidenceRef(ref, { root, capability = null, minimumLevel = "L2" } = {}) {
  const parsed = parsePilotEvidenceRef(ref);
  if (!parsed) {
    return [`pilot_evidence ${JSON.stringify(ref)} must look like metrics/pilot-<version>.json#<capability>`];
  }
  if (capability && parsed.capability !== capability) {
    return [`pilot_evidence ${ref} proves ${parsed.capability}, not ${capability}`];
  }
  if (!root) return ["pilot_evidence validation requires a Portify root"];
  const ledgerPath = path.join(root, parsed.file);
  let ledger;
  try {
    ledger = JSON.parse(fs.readFileSync(ledgerPath, "utf8"));
  } catch (error) {
    return [`pilot_evidence ${ref} cannot be read: ${error.message}`];
  }
  const ledgerErrors = validatePilotLedger(ledger);
  if (ledgerErrors.length) return ledgerErrors.map((error) => `pilot_evidence ${ref}: ${error}`);
  const fileVersion = parsed.file.match(/pilot-([0-9]+\.[0-9]+\.[0-9]+)\.json$/)?.[1];
  if (ledger.release !== fileVersion) {
    return [`pilot_evidence ${ref}: ledger release ${ledger.release} does not match file version ${fileVersion}`];
  }
  const record = ledger.capabilities.find((entry) => entry.capability === parsed.capability);
  if (!record) return [`pilot_evidence ${ref} has no capability record`];
  if (record.status !== "MEASURED") {
    return [`pilot_evidence ${ref} is ${record.status}, not MEASURED`];
  }
  if (pilotLevelRank(record.level) < pilotLevelRank(minimumLevel)) {
    return [`pilot_evidence ${ref} is ${record.level}, below required ${minimumLevel}`];
  }
  return [];
}

/**
 * Validate registry entries whose claim requires pilot evidence. The caller
 * supplies the capability scope for each entry; every scoped capability must
 * have its own L2+ ledger reference. This prevents one measured capability
 * from silently raising a whole platform/tool.
 */
export function validateRegistryPilotEvidence(entries, { root, kind = "entry", capabilitiesFor } = {}) {
  const errors = [];
  for (const entry of entries || []) {
    const needsEvidence =
      ["beta", "stable"].includes(entry?.maturity) || entry?.integration === "pilot-verified";
    if (!needsEvidence) continue;
    const label = `${kind} ${entry?.id || "(missing id)"}`;
    const refs = Array.isArray(entry.pilot_evidence)
      ? entry.pilot_evidence
      : entry.pilot_evidence
        ? [entry.pilot_evidence]
        : [];
    if (!refs.length) {
      errors.push(`${label}: pilot claim requires pilot_evidence ledger references`);
      continue;
    }
    const capabilities = capabilitiesFor ? capabilitiesFor(entry) : entry.capabilities || [];
    if (!capabilities.length) {
      errors.push(`${label}: pilot claim has no declared capability scope to verify`);
      continue;
    }
    for (const capability of capabilities) {
      const matching = refs.filter((ref) => parsePilotEvidenceRef(ref)?.capability === capability);
      if (!matching.length) {
        errors.push(`${label}: pilot_evidence does not cover capability ${capability}`);
        continue;
      }
      for (const ref of matching) {
        errors.push(...validatePilotEvidenceRef(ref, { root, capability, minimumLevel: minimumLevelForClaim(entry) })
          .map((e) => `${label}: ${e}`));
      }
    }
    for (const ref of refs) {
      const parsed = parsePilotEvidenceRef(ref);
      if (!parsed) errors.push(`${label}: pilot_evidence ${JSON.stringify(ref)} is not a ledger reference`);
      else if (!capabilities.includes(parsed.capability)) {
        errors.push(`${label}: pilot_evidence ${ref} is outside the entry capability scope`);
      }
    }
  }
  return errors;
}
