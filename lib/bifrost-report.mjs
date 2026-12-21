/**
 * Bifrost device-report consumption (v3.8.0).
 *
 * Portify reads the Bifrost device report (schema v1,
 * kind "bifrost-device-report") as device evidence for doctor/verify.
 * The contract mirrors Bifrost's own validator (profiles/schema/
 * device-report.schema.json in Botchan-21/bifrost) and is stricter where
 * Portify relies on a field: unknown schema versions or kinds are refused,
 * never silently ignored, and privacy fields Bifrost forbids are rejected.
 *
 * A device report describes one GPU/driver/Bifrost combination. It never
 * proves a game runs, so consumers must not let it upgrade a verdict.
 */
import fs from "node:fs";

export const BIFROST_REPORT_KIND = "bifrost-device-report";
export const BIFROST_REPORT_SCHEMA_VERSION = 1;

const FORBIDDEN_FIELDS = [
  "user_name", "username", "device_serial", "serial", "android_id", "imei",
  "ip_address", "location", "installed_apps", "home_dir", "file_paths",
];
const HEX_RE = /^0x[0-9a-fA-F]+$/;
const API_RE = /^[0-9]+\.[0-9]+\.[0-9]+$/;
const MICRO_TEST_STATUSES = ["passed", "failed", "crashed", "timeout", "not_applicable"];

/**
 * Capability classes for the features a device report can speak about,
 * mirroring the Bifrost 1.5.1 registry (src/registry.c). Native hardware
 * support always wins over the registry class. This table is evidence
 * labelling only; it does not reimplement Bifrost advertising.
 */
const REGISTRY_CLASSES = [
  { id: "texture_compression_bc", registry_class: "approx", feature: "textureCompressionBC" },
  { id: "dual_src_blend", registry_class: "approx", feature: "dualSrcBlend" },
  { id: "fill_mode_non_solid", registry_class: "stub", feature: "fillModeNonSolid" },
  { id: "depth_clamp", registry_class: "stub", feature: "depthClamp" },
  { id: "logic_op", registry_class: "stub", feature: "logicOp" },
  { id: "timeline_semaphore", registry_class: "variant", extension: "VK_KHR_timeline_semaphore" },
  { id: "dynamic_rendering", registry_class: "variant", extension: "VK_KHR_dynamic_rendering" },
  { id: "extended_dynamic_state", registry_class: "variant", extension: "VK_EXT_extended_dynamic_state" },
  { id: "synchronization2", registry_class: "variant", extension: "VK_KHR_synchronization2" },
  { id: "copy_commands2", registry_class: "variant", extension: "VK_KHR_copy_commands2" },
  { id: "custom_border_color", registry_class: "stub", extension: "VK_EXT_custom_border_color" },
  { id: "transform_feedback", registry_class: "impossible", extension: "VK_EXT_transform_feedback" },
  { id: "buffer_device_address", registry_class: "impossible", extension: "VK_KHR_buffer_device_address" },
  { id: "governor", registry_class: "variant" },
];

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** Strict schema-v1 validation. Returns an array of error strings. */
export function validateBifrostDeviceReport(data) {
  const errors = [];
  if (!isPlainObject(data)) return ["device report is not a JSON object"];
  if (data.schema_version !== BIFROST_REPORT_SCHEMA_VERSION) {
    errors.push(
      `schema_version must be ${BIFROST_REPORT_SCHEMA_VERSION} (got ${JSON.stringify(data.schema_version ?? null)}); unknown Bifrost report schemas are refused, not guessed`
    );
  }
  if (data.kind !== BIFROST_REPORT_KIND) {
    errors.push(`kind must be "${BIFROST_REPORT_KIND}" (got ${JSON.stringify(data.kind ?? null)})`);
  }
  for (const f of ["version", "gpu_name"]) {
    if (typeof data[f] !== "string" || !data[f].trim()) errors.push(`${f} must be a non-empty string`);
  }
  for (const f of ["vendor_id", "device_id", "driver_version_raw"]) {
    if (typeof data[f] !== "string" || !HEX_RE.test(data[f])) errors.push(`${f} must be a hex string like "0x13b5"`);
  }
  if (typeof data.api_version !== "string" || !API_RE.test(data.api_version)) {
    errors.push('api_version must look like "1.1.177"');
  }
  if (data.synthetic !== undefined && typeof data.synthetic !== "boolean") {
    errors.push("synthetic must be a boolean when present");
  }
  if (!Array.isArray(data.native_extensions) || data.native_extensions.some((e) => typeof e !== "string" || !e)) {
    errors.push("native_extensions must be an array of extension name strings");
  } else if (new Set(data.native_extensions).size !== data.native_extensions.length) {
    errors.push("native_extensions contains duplicates");
  }
  if (!isPlainObject(data.native_features) || Object.values(data.native_features).some((v) => typeof v !== "boolean")) {
    errors.push("native_features must be an object of booleans");
  }
  if (!isPlainObject(data.formats) || Object.values(data.formats).some((v) => typeof v !== "string" || !HEX_RE.test(v))) {
    errors.push("formats must be an object of hex feature-flag strings");
  }
  if (data.limits !== undefined && !isPlainObject(data.limits)) errors.push("limits must be an object when present");
  if (!Array.isArray(data.micro_tests)) {
    errors.push("micro_tests must be an array");
  } else {
    for (const mt of data.micro_tests) {
      if (!isPlainObject(mt) || typeof mt.group !== "string" || !mt.group || !MICRO_TEST_STATUSES.includes(mt.status)) {
        errors.push(`micro_tests entry invalid: ${JSON.stringify(mt)}`);
      }
    }
  }
  for (const side of ["stock", "bifrost"]) {
    if (data[side] === undefined) continue;
    if (!isPlainObject(data[side])) {
      errors.push(`${side} must be an object when present`);
      continue;
    }
    if (data[side].extension_count !== undefined &&
        (!Number.isInteger(data[side].extension_count) || data[side].extension_count < 0)) {
      errors.push(`${side}.extension_count must be a non-negative integer`);
    }
    for (const [k, v] of Object.entries(data[side])) {
      if (k === "extension_count") continue;
      if (typeof v !== "boolean" && !(typeof v === "string" && HEX_RE.test(v))) {
        errors.push(`${side}.${k} must be a boolean or hex string`);
      }
    }
  }
  for (const f of FORBIDDEN_FIELDS) {
    if (f in data) errors.push(`forbidden privacy field present: ${f}`);
  }
  return errors;
}

function effectiveClass(entry, report) {
  if (entry.extension && report.native_extensions.includes(entry.extension)) return "native";
  if (entry.feature && report.native_features[entry.feature] === true) return "native";
  return entry.registry_class;
}

/**
 * Evidence summary embedded in receipts. Assumes a valid report.
 * stub_advertised names stub-class features Bifrost claims the device
 * gained (bifrost side true, stock side false): honest Bifrost never
 * advertises stubs, so their presence means compat mode or a bad report.
 */
export function summarizeBifrostReport(report) {
  const stock = report.stock || {};
  const bifrost = report.bifrost || {};
  const featureDelta = {};
  for (const key of ["textureCompressionBC", "textureCompressionETC2", "fillModeNonSolid", "dualSrcBlend", "logicOp"]) {
    if (typeof stock[key] === "boolean" || typeof bifrost[key] === "boolean") {
      featureDelta[key] = { stock: stock[key] ?? null, bifrost: bifrost[key] ?? null };
    }
  }
  const stubAdvertised = REGISTRY_CLASSES
    .filter((e) => e.registry_class === "stub" && e.feature)
    .filter((e) => bifrost[e.feature] === true && stock[e.feature] !== true && report.native_features[e.feature] !== true)
    .map((e) => e.id);
  const micro = { passed: 0, failed: 0, crashed: 0, timeout: 0, not_applicable: 0 };
  for (const mt of report.micro_tests) micro[mt.status] += 1;
  return {
    kind: report.kind,
    schema_version: report.schema_version,
    bifrost_version: report.version,
    synthetic: report.synthetic === true,
    gpu_name: report.gpu_name,
    vendor_id: report.vendor_id,
    device_id: report.device_id,
    driver_version_raw: report.driver_version_raw,
    api_version: report.api_version,
    native_extension_count: report.native_extensions.length,
    stock_extension_count: stock.extension_count ?? null,
    bifrost_extension_count: bifrost.extension_count ?? null,
    extension_delta:
      Number.isInteger(stock.extension_count) && Number.isInteger(bifrost.extension_count)
        ? bifrost.extension_count - stock.extension_count
        : null,
    feature_delta: featureDelta,
    bc_available: bifrost.textureCompressionBC === true || report.native_features.textureCompressionBC === true,
    stub_advertised: stubAdvertised,
    micro_tests: micro,
    capabilities: REGISTRY_CLASSES.map((e) => ({
      id: e.id,
      class: effectiveClass(e, report),
      registry_class: e.registry_class,
    })),
  };
}

/** Load + validate a report file. Never throws on bad input. */
export function loadBifrostReport(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    return { ok: false, errors: [`cannot read Bifrost report '${filePath}': ${err.message}`] };
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    return { ok: false, errors: [`Bifrost report '${filePath}' is not valid JSON: ${err.message}`] };
  }
  const errors = validateBifrostDeviceReport(data);
  if (errors.length > 0) return { ok: false, errors, report: data };
  return { ok: true, errors: [], report: data, summary: summarizeBifrostReport(data) };
}

export function describeBifrostSummary(summary) {
  const delta =
    summary.extension_delta === null
      ? `${summary.native_extension_count} native extensions`
      : `extensions ${summary.stock_extension_count} stock -> ${summary.bifrost_extension_count} with Bifrost (+${summary.extension_delta})`;
  const bc = summary.feature_delta.textureCompressionBC;
  const bcText = bc ? `, textureCompressionBC ${bc.stock} -> ${bc.bifrost}` : "";
  const classes = summary.capabilities.map((c) => `${c.id}=${c.class}`).join(", ");
  return `${summary.gpu_name} (vendor ${summary.vendor_id}, device ${summary.device_id}, driver ${summary.driver_version_raw}, Vulkan ${summary.api_version}, Bifrost ${summary.bifrost_version}): ${delta}${bcText}. Capability classes: ${classes}.`;
}
