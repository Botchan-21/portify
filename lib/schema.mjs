/**
 * portify Zero-Dependency JSON Schema Draft 2020-12 Validator & Cross-Contract Semantic Engine (v1.0.0)
 */

import fs from "node:fs";
import path from "node:path";
import { loadPathRegistry, pathIds } from "./paths.mjs";

const schemaCache = new Map();

// Path ids come from patterns/path-registry.json, the single source of truth
// (see lib/paths.mjs). Do not hard-code a second list here.
export const VALID_PATHS = pathIds(loadPathRegistry());
export const VALID_TARGETS = [
  "android-arm64",
  "android-armv7-legacy",
  "windows-x64",
  "linux-x64",
  "linux-arm64",
  "macos-arm64",
  "web-wasm",
  "ios-arm64",
];
export const VALID_PACKAGING_MODES = ["decoupled-shell", "bundled-standalone"];
export const VALID_DISTRIBUTIONS = [
  "android-sideload-apk-arm64",
  "android-sideload-apk-armv7-legacy",
  "pc-portable",
  "pc-appimage",
  "pc-installer",
];
export const VALID_PORTABILITY = ["agnostic", "adapt", "platform_specific", "unknown"];
export const VALID_CONTROL_TYPES = [
  "stick",
  "dpad",
  "button",
  "drag-zone",
  "direct-touch",
  "radial",
  "zoom-reset",
  "keyboard-toggle",
];
export const VALID_INPUT_PARADIGMS = [
  "direct-touch",
  "trackpad-cursor",
  "hybrid",
  "virtual-gamepad",
  "gesture-only",
];

export function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return { ok: false, error: `Missing file: ${filePath}` };
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    return { ok: true, data: JSON.parse(raw), raw };
  } catch (err) {
    return { ok: false, error: `Invalid JSON in ${filePath}: ${err.message}` };
  }
}

export function loadSchema(portifyRoot, schemaFilename) {
  const full = path.join(portifyRoot, "schemas", schemaFilename);
  if (schemaCache.has(full)) return schemaCache.get(full);
  const parsed = JSON.parse(fs.readFileSync(full, "utf8"));
  schemaCache.set(full, parsed);
  return parsed;
}

function resolveRef(ref, rootSchema) {
  if (!ref.startsWith("#/")) throw new Error(`Unsupported external $ref: ${ref}`);
  const parts = ref
    .slice(2)
    .split("/")
    .map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
  let cur = rootSchema;
  for (const p of parts) {
    if (!cur || typeof cur !== "object" || !(p in cur)) {
      throw new Error(`Unresolved JSON Schema $ref: ${ref}`);
    }
    cur = cur[p];
  }
  return cur;
}

function matchesJsonType(val, typeName) {
  switch (typeName) {
    case "null":
      return val === null;
    case "boolean":
      return typeof val === "boolean";
    case "string":
      return typeof val === "string";
    case "number":
      return typeof val === "number" && Number.isFinite(val);
    case "integer":
      return typeof val === "number" && Number.isInteger(val);
    case "array":
      return Array.isArray(val);
    case "object":
      return typeof val === "object" && val !== null && !Array.isArray(val);
    default:
      return true;
  }
}

/**
 * Validate a JS value against a Draft 2020-12 JSON Schema subset used across `schemas/*.schema.json`.
 */
export function validateAgainstJsonSchema(val, schema, rootSchema = schema, ptr = "$", errors = []) {
  if (!schema || typeof schema !== "object") return errors;

  if (schema.$ref) {
    const target = resolveRef(schema.$ref, rootSchema);
    validateAgainstJsonSchema(val, target, rootSchema, ptr, errors);
    return errors;
  }

  if (schema.type !== undefined) {
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!allowed.some((t) => matchesJsonType(val, t))) {
      errors.push(`${ptr}: expected type ${allowed.join("|")}, got ${val === null ? "null" : Array.isArray(val) ? "array" : typeof val}`);
      return errors;
    }
  }

  if (schema.const !== undefined && val !== schema.const) {
    errors.push(`${ptr}: must equal '${schema.const}'`);
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(val)) {
    errors.push(`${ptr}: '${val}' not in [${schema.enum.join(", ")}]`);
  }

  if (typeof val === "string") {
    if (schema.minLength !== undefined && val.length < schema.minLength) {
      errors.push(`${ptr}: string length ${val.length} < minLength ${schema.minLength}`);
    }
    if (schema.maxLength !== undefined && val.length > schema.maxLength) {
      errors.push(`${ptr}: string length ${val.length} > maxLength ${schema.maxLength}`);
    }
    if (schema.pattern !== undefined) {
      const re = new RegExp(schema.pattern);
      if (!re.test(val)) errors.push(`${ptr}: does not match pattern ${schema.pattern}`);
    }
  }

  if (typeof val === "number") {
    if (schema.minimum !== undefined && val < schema.minimum) {
      errors.push(`${ptr}: ${val} < minimum ${schema.minimum}`);
    }
    if (schema.maximum !== undefined && val > schema.maximum) {
      errors.push(`${ptr}: ${val} > maximum ${schema.maximum}`);
    }
    if (typeof schema.exclusiveMinimum === "number" && val <= schema.exclusiveMinimum) {
      errors.push(`${ptr}: ${val} <= exclusiveMinimum ${schema.exclusiveMinimum}`);
    }
    if (typeof schema.exclusiveMaximum === "number" && val >= schema.exclusiveMaximum) {
      errors.push(`${ptr}: ${val} >= exclusiveMaximum ${schema.exclusiveMaximum}`);
    }
  }

  if (Array.isArray(val)) {
    if (schema.minItems !== undefined && val.length < schema.minItems) {
      errors.push(`${ptr}: array length ${val.length} < minItems ${schema.minItems}`);
    }
    if (schema.maxItems !== undefined && val.length > schema.maxItems) {
      errors.push(`${ptr}: array length ${val.length} > maxItems ${schema.maxItems}`);
    }
    if (schema.items) {
      for (let i = 0; i < val.length; i++) {
        validateAgainstJsonSchema(val[i], schema.items, rootSchema, `${ptr}[${i}]`, errors);
      }
    }
  }

  if (typeof val === "object" && val !== null && !Array.isArray(val)) {
    const keys = Object.keys(val);
    if (schema.minProperties !== undefined && keys.length < schema.minProperties) {
      errors.push(`${ptr}: object has ${keys.length} properties, minProperties is ${schema.minProperties}`);
    }
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (!(reqKey in val) || val[reqKey] === undefined) {
          errors.push(`${ptr}: missing required property '${reqKey}'`);
        }
      }
    }
    const props = schema.properties || {};
    for (const k of keys) {
      if (k in props) {
        validateAgainstJsonSchema(val[k], props[k], rootSchema, `${ptr}.${k}`, errors);
      } else if (schema.additionalProperties === false) {
        errors.push(`${ptr}: unexpected property '${k}'`);
      } else if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        validateAgainstJsonSchema(val[k], schema.additionalProperties, rootSchema, `${ptr}.${k}`, errors);
      }
    }
  }

  return errors;
}

/**
 * Canonical control dimension resolver (`??` precedence, never `||`, so 0 is never coerced to 64).
 */
export function resolveControlDims(ctrl) {
  const w = Number(ctrl.width ?? ctrl.size ?? 64);
  const h = Number(ctrl.height ?? ctrl.size ?? 64);
  return { w, h };
}

/**
 * Validate all project contracts (`port-plan.json`, `port-profile.json`, `controls.json`, plus
 * optional `checkpoints.json`, `verification-matrix.json`, and `localization.json`) against
 * `schemas/*.schema.json` AND cross-field semantic rules.
 */
export function validateProjectContracts(portifyRoot, projectDir) {
  const checks = [];
  const planRes = readJsonSafe(path.join(projectDir, "port-plan.json"));
  const profileRes = readJsonSafe(path.join(projectDir, "port-profile.json"));
  const controlsRes = readJsonSafe(path.join(projectDir, "controls.json"));

  // 1. port-plan.json
  if (!planRes.ok) {
    checks.push({
      id: "schema.port-plan",
      status: "fail",
      message: planRes.error,
      repair_hint: "Run `portify init` or restore a valid port-plan.json.",
    });
  } else {
    const schema = loadSchema(portifyRoot, "port-plan.schema.json");
    const errs = validateAgainstJsonSchema(planRes.data, schema);
    const p = planRes.data;
    const dist = p.packaging?.distribution;
    if (p.target_platform === "android-arm64") {
      if (dist && dist !== "android-sideload-apk-arm64") {
        errs.push(`$.packaging.distribution '${dist}' incompatible with target_platform 'android-arm64'`);
      }
      if (p.packaging?.page_size_16kb === false && p.packaging?.constraint_relaxation?.approved_by_user !== true) {
        errs.push("$.packaging.page_size_16kb cannot be false on android-arm64 without packaging.constraint_relaxation.approved_by_user=true");
      }
    } else if (p.target_platform === "android-armv7-legacy") {
      if (dist && dist !== "android-sideload-apk-armv7-legacy") {
        errs.push(`$.packaging.distribution '${dist}' must be 'android-sideload-apk-armv7-legacy' for android-armv7-legacy`);
      }
    } else if (VALID_TARGETS.includes(p.target_platform)) {
      if (dist && dist.startsWith("android-")) {
        errs.push(`$.packaging.distribution '${dist}' is an Android target, but target_platform is '${p.target_platform}'`);
      }
    }
    checks.push({
      id: "schema.port-plan",
      status: errs.length ? "fail" : "pass",
      message: errs.length ? errs.join("; ") : "port-plan.json valid (JSON Schema + cross-field target rules)",
    });
  }

  // 2. port-profile.json
  if (!profileRes.ok) {
    checks.push({
      id: "schema.port-profile",
      status: "fail",
      message: profileRes.error,
      repair_hint: "Run `portify init` or create port-profile.json matching schemas/port-profile.schema.json.",
    });
  } else {
    const schema = loadSchema(portifyRoot, "port-profile.schema.json");
    const errs = validateAgainstJsonSchema(profileRes.data, schema);
    if (planRes.ok && profileRes.data.game?.id && planRes.data.game_id && profileRes.data.game.id !== planRes.data.game_id) {
      errs.push(`game.id ('${profileRes.data.game.id}') does not match port-plan.json game_id ('${planRes.data.game_id}')`);
    }
    checks.push({
      id: "schema.port-profile",
      status: errs.length ? "fail" : "pass",
      message: errs.length ? errs.join("; ") : "port-profile.json valid (JSON Schema + game_id match)",
    });
  }

  // 3. controls.json (structural & ergonomics validation separated cleanly from runtime hook verification)
  if (!controlsRes.ok) {
    checks.push({
      id: "schema.controls",
      status: "fail",
      message: controlsRes.error,
      repair_hint: "Create controls.json matching schemas/controls.schema.json.",
    });
  } else {
    const schema = loadSchema(portifyRoot, "controls.schema.json");
    const errs = validateAgainstJsonSchema(controlsRes.data, schema);
    const unverifiedStates = [];
    const c = controlsRes.data;
    const minDp = c.runtime_rules?.min_touch_target_dp ?? 48;
    const actionSet = new Set(Array.isArray(c.actions) ? c.actions : []);

    for (const bindAction of Object.keys(c.desktop_bindings || {})) {
      if (!actionSet.has(bindAction)) {
        errs.push(`$.desktop_bindings.${bindAction}: action '${bindAction}' not declared in actions[]`);
      }
    }
    for (const qm of c.hardware_quirk_mappings || []) {
      if (qm.mapped_action && !actionSet.has(qm.mapped_action)) {
        errs.push(`$.hardware_quirk_mappings: mapped_action '${qm.mapped_action}' not declared in actions[]`);
      }
    }

    for (const [stateName, stateDef] of Object.entries(c.states || {})) {
      if (!stateDef || typeof stateDef !== "object") continue;
      const paradigm = stateDef.input_paradigm || c.input_paradigm || "virtual-gamepad";
      const isTouchFirst = paradigm === "direct-touch" || paradigm === "trackpad-cursor" || paradigm === "gesture-only";
      if (isTouchFirst && stateDef.canvas_touch_enabled === false) {
        errs.push(`state '${stateName}' uses input_paradigm='${paradigm}' but sets canvas_touch_enabled=false`);
      }
      const vz = stateDef.viewport_zoom || c.viewport_zoom;
      if (vz && vz.min_scale !== undefined && vz.max_scale !== undefined && vz.min_scale > vz.max_scale) {
        errs.push(`viewport_zoom in '${stateName}' has min_scale (${vz.min_scale}) > max_scale (${vz.max_scale})`);
      }
      if (c.hook_policy !== "manual-layout-switcher" && stateDef.hook_verified !== true) {
        unverifiedStates.push(stateName);
      }
      const seenIds = new Set();
      const regionAnchors = new Set(["full-screen", "left-half", "right-half"]);
      const ctrlList = Array.isArray(stateDef.controls) ? stateDef.controls : [];
      if (!isTouchFirst && ctrlList.length === 0 && stateDef.canvas_touch_enabled !== true) {
        errs.push(`state '${stateName}' (${paradigm}) has no controls[] and canvas_touch_enabled is not true`);
      }
      for (const ctrl of ctrlList) {
        if (!ctrl || typeof ctrl !== "object") continue;
        if (seenIds.has(ctrl.id)) errs.push(`duplicate control id '${ctrl.id}' in state '${stateName}'`);
        seenIds.add(ctrl.id);
        if (ctrl.action && !actionSet.has(ctrl.action)) {
          errs.push(`control '${ctrl.id}' references undeclared action '${ctrl.action}'`);
        }
        const isZone = ctrl.type === "drag-zone" || ctrl.type === "direct-touch" || regionAnchors.has(ctrl.anchor);
        if (!isZone) {
          const { w, h } = resolveControlDims(ctrl);
          const dim = Math.min(w, h);
          if (!Number.isFinite(dim) || dim < minDp) {
            errs.push(`control '${ctrl.id}' in '${stateName}' is ${dim}dp (< ${minDp}dp minimum touch target)`);
          }
        }
      }
    }

    checks.push({
      id: "schema.controls",
      status: errs.length ? "fail" : "pass",
      message: errs.length
        ? errs.join("; ")
        : `controls.json valid (JSON Schema, all targets >= ${minDp}dp, all actions declared)`,
      ...(errs.length ? { repair_hint: `Fix controls.json violations (ensure every interactive control has size/width/height >= ${minDp}dp and valid actions).` } : {}),
    });

    checks.push({
      id: "controls.hook-verification",
      status: unverifiedStates.length ? "warn" : "pass",
      message: unverifiedStates.length
        ? `${unverifiedStates.length} state(s) not yet runtime-hook verified (${unverifiedStates.join(", ")}); use manual layout switcher until portify trace --approve passes`
        : c.hook_policy === "manual-layout-switcher"
        ? "Manual layout switcher policy explicitly configured"
        : "All control states have verified runtime hooks (hook_verified=true)",
    });
  }

  // 4. Optional project contracts (validated automatically whenever present on disk!)
  const optionalContracts = [
    ["checkpoints.json", "checkpoints.schema.json", "schema.checkpoints"],
    ["verification-matrix.json", "matrix.schema.json", "schema.matrix"],
    ["localization.json", "localization.schema.json", "schema.localization"],
    ["recipegame.json", "recipegame.schema.json", "schema.recipegame"],
    ["recomp-progress.json", "recomp-progress.schema.json", "schema.recomp-progress"],
  ];
  for (const [filename, schemaFile, checkId] of optionalContracts) {
    const fp = path.join(projectDir, filename);
    if (!fs.existsSync(fp)) continue;
    const res = readJsonSafe(fp);
    if (!res.ok) {
      checks.push({ id: checkId, status: "fail", message: res.error });
    } else {
      const errs = validateAgainstJsonSchema(res.data, loadSchema(portifyRoot, schemaFile));
      checks.push({
        id: checkId,
        status: errs.length ? "fail" : "pass",
        message: errs.length ? `${filename}: ${errs.join("; ")}` : `${filename} valid`,
      });
    }
  }

  return { checks, plan: planRes.data, profile: profileRes.data, controls: controlsRes.data };
}

export function validateReceiptObject(portifyRoot, receiptObj) {
  const schema = loadSchema(portifyRoot, "receipt.schema.json");
  return validateAgainstJsonSchema(receiptObj, schema);
}
