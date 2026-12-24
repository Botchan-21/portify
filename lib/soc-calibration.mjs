/**
 * SoC tier calibration entries (v3.11.0 format only).
 *
 * patterns/soc-tiers.json perf budgets stay `provisional: true` until
 * real-device data exists. This module defines the provenance-bound
 * entry format so field reports can be recorded without code changes —
 * and rejects entries that would launder an anecdote into a budget:
 * every entry must name the device, its fingerprint hash, and the run
 * receipt digest it came from. Recording an entry never flips
 * provisional by itself; that is a reviewed data change.
 */

export function validateCalibrationEntry(entry, tiers = []) {
  const errors = [];
  if (!entry || typeof entry !== "object") return ["calibration entry must be an object"];
  if (!entry.tier_id) errors.push("tier_id is required");
  else if (tiers.length && !tiers.some((t) => t.id === entry.tier_id)) {
    errors.push(`tier_id '${entry.tier_id}' is not a known SoC tier`);
  }
  if (!entry.device_model) errors.push("device_model is required (calibration without a named device is an anecdote)");
  if (!/^[0-9a-f]{64}$/i.test(entry.fingerprint_sha256 || "")) {
    errors.push("fingerprint_sha256 must be the 64-hex device fingerprint hash from the run receipt");
  }
  if (!/^[0-9a-f]{64}$/i.test(entry.receipt_digest_sha256 || "")) {
    errors.push("receipt_digest_sha256 must be the 64-hex digest of the verify receipt that measured this");
  }
  if (!(Number(entry.measured_p99_ms) > 0)) errors.push("measured_p99_ms must be a positive number");
  if (!entry.measured_at || Number.isNaN(Date.parse(entry.measured_at))) {
    errors.push("measured_at must be an ISO date/time");
  }
  if (entry.device_class !== undefined && entry.device_class !== "physical") {
    errors.push("calibration entries must come from a physical device (device_class: physical); AVD numbers do not calibrate SoC tiers");
  }
  return errors;
}

export function validateCalibrationEntries(data) {
  const errors = [];
  const tiers = data?.tiers || [];
  for (const [i, entry] of (data?.calibration_entries || []).entries()) {
    for (const err of validateCalibrationEntry(entry, tiers)) {
      errors.push(`calibration_entries[${i}]: ${err}`);
    }
  }
  return errors;
}
