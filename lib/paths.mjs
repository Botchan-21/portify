/**
 * Path registry: single source of truth for porting path families and modifiers.
 *
 * `patterns/path-registry.json` defines every path id, its kind (`family` or
 * `modifier`), axes, maturity, preconditions, required evidence, known
 * blockers, reference repos, oracle requirements, and cost model. Schema
 * enums, CLI `--path` validation, and the path documentation must agree with
 * this registry; `portify selftest` fails when they drift.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hasPilotEvidenceRefs } from "./pilot-evidence.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_PORTIFY_ROOT = path.resolve(__dirname, "..");

export const PATH_REGISTRY_RELATIVE = path.join("patterns", "path-registry.json");
export const GENERATED_BEGIN = "<!-- BEGIN GENERATED: path-registry (scripts/generate-path-docs.mjs) -->";
export const GENERATED_END = "<!-- END GENERATED: path-registry -->";

/** Documents that must name the registry count and never carry a stale path count. */
export const PATH_COUNT_DOCS = ["SKILL.md", "SPEC.md", "README.md", "llms.txt", path.join("references", "paths.md")];
const STALE_COUNT_PATTERNS = [
  /\bsix porting paths\b/i,
  /\bsix first-class porting paths\b/i,
  /\bsix distinct porting strategies\b/i,
  /\bthe nine paths\b/i,
  /\b6 porting paths\b/i,
  /\ball 6 porting paths\b/i,
];

export function loadPathRegistry(portifyRoot = DEFAULT_PORTIFY_ROOT) {
  const full = path.join(portifyRoot, PATH_REGISTRY_RELATIVE);
  return JSON.parse(fs.readFileSync(full, "utf8"));
}

export function pathIds(registry) {
  return (registry?.paths || []).map((p) => p.id);
}

export function familyIds(registry) {
  return (registry?.paths || []).filter((p) => p.kind === "family").map((p) => p.id);
}

export function modifierIds(registry) {
  return (registry?.paths || []).filter((p) => p.kind === "modifier").map((p) => p.id);
}

export function getPathEntry(registry, id) {
  return (registry?.paths || []).find((p) => p.id === id) || null;
}

/** port-profile code_origin values (schemas/port-profile.schema.json). */
export const CODE_ORIGINS = ["source", "decompiled", "clean_room_reimpl", "static_recomp", "binary_only"];

/**
 * Doctor code-origin verdict for a selected path, derived from the registry
 * (v3.11.0). Before this, doctor kept a hand-written whitelist that lagged
 * the registry and rejected paths its own error message suggested
 * (compat-layer on binary_only). Unknown path/origin fails closed.
 */
export function codeOriginVerdict(registry, pathId, codeOrigin) {
  const entry = getPathEntry(registry, pathId);
  if (!entry) return { verdict: "fail", reason: `unknown selected_path '${pathId}' (not in patterns/path-registry.json)` };
  const verdict = entry.code_origin_compat?.[codeOrigin];
  if (!["pass", "warn", "fail"].includes(verdict)) {
    return { verdict: "fail", reason: `path '${pathId}' carries no code_origin_compat verdict for '${codeOrigin}' in the registry` };
  }
  return { verdict, reason: `registry code_origin_compat['${pathId}']['${codeOrigin}'] = ${verdict}` };
}

/** Family ids whose registry verdict for this origin is pass (living routes). */
export function livingPathsForCodeOrigin(registry, codeOrigin) {
  return (registry?.paths || [])
    .filter((p) => p.kind === "family" && p.code_origin_compat?.[codeOrigin] === "pass")
    .map((p) => p.id);
}

/** Human count phrase every path-count document must carry verbatim. */
export function pathCountPhrase(registry) {
  const families = familyIds(registry).length;
  const modifiers = modifierIds(registry).length;
  return `${families} path families + ${modifiers} modifier${modifiers === 1 ? "" : "s"}`;
}

export const MATURITY_VALUES = ["planned", "experimental", "beta", "stable", "frontier"];
export const INTEGRATION_VALUES = ["catalogued", "preflight", "runnable", "integrated", "pilot-verified"];

/**
 * Shared maturity-claim enforcement for every registry that carries the
 * maturity/integration axes (paths, recomp platforms, runtimes, engine
 * profiles, tools). beta/stable/pilot-verified are claims about a recorded
 * real pilot; without pilot_evidence they are registry errors everywhere,
 * not only in the path registry. Legacy proven/production are invalid.
 */
export function validateMaturityClaims(entries, kind = "entry") {
  const errors = [];
  for (const entry of entries || []) {
    const label = `${kind} ${entry?.id || "(missing id)"}`;
    if (entry?.maturity !== undefined && !MATURITY_VALUES.includes(entry.maturity)) {
      errors.push(`${label}: maturity "${entry.maturity}" is not a declared maturity value`);
    }
    if (entry?.integration !== undefined && !INTEGRATION_VALUES.includes(entry.integration)) {
      errors.push(`${label}: integration "${entry.integration}" is not a declared integration value`);
    }
    if (["beta", "stable"].includes(entry?.maturity) && !hasPilotEvidenceRefs(entry?.pilot_evidence)) {
      errors.push(`${label}: maturity "${entry.maturity}" requires pilot_evidence ledger references (metrics/pilot-<version>.json#<capability>)`);
    }
    if (entry?.integration === "pilot-verified" && !hasPilotEvidenceRefs(entry?.pilot_evidence)) {
      errors.push(`${label}: integration "pilot-verified" requires pilot_evidence ledger references (metrics/pilot-<version>.json#<capability>)`);
    }
  }
  return errors;
}

/**
 * Structural validation of the registry itself. Returns a list of errors;
 * an empty list means the registry is internally consistent.
 */
export function validatePathRegistry(registry) {
  const errors = [];
  if (!registry || typeof registry !== "object") return ["path registry is not an object"];
  if (!Array.isArray(registry.paths) || registry.paths.length === 0) {
    return ["path registry has no paths[] entries"];
  }
  const axes = registry.axes || {};
  const seen = new Set();
  for (const entry of registry.paths) {
    const label = entry?.id || "<missing id>";
    if (!entry?.id || typeof entry.id !== "string") {
      errors.push(`path entry missing string id: ${JSON.stringify(entry)}`);
      continue;
    }
    if (seen.has(entry.id)) errors.push(`duplicate path id: ${entry.id}`);
    seen.add(entry.id);
    if (!["family", "modifier"].includes(entry.kind)) {
      errors.push(`${label}: kind must be "family" or "modifier", got ${JSON.stringify(entry.kind)}`);
    }
    for (const field of ["title", "summary", "playbook"]) {
      if (!entry[field] || typeof entry[field] !== "string") errors.push(`${label}: missing string ${field}`);
    }
    for (const axis of ["execution", "services", "provenance"]) {
      const value = entry.axes?.[axis];
      if (!value) errors.push(`${label}: missing axes.${axis}`);
      else if (Array.isArray(axes[axis]) && !axes[axis].includes(value)) {
        errors.push(`${label}: axes.${axis} "${value}" is not a declared axis value`);
      }
    }
    if (!entry.maturity) errors.push(`${label}: missing maturity`);
    else if (Array.isArray(axes.maturity) && !axes.maturity.includes(entry.maturity)) {
      errors.push(`${label}: maturity "${entry.maturity}" is not a declared maturity value`);
    }
    // v3.12.0 maturity honesty: maturity is Portify evidence, integration is
    // wiring depth. beta/stable are claims about a real pilot, so they are
    // registry errors without pilot_evidence; legacy "proven"/"production"
    // labels are not declared values and fail the check above.
    if (!entry.integration) errors.push(`${label}: missing integration`);
    else if (Array.isArray(axes.integration) && !axes.integration.includes(entry.integration)) {
      errors.push(`${label}: integration "${entry.integration}" is not a declared integration value`);
    }
    if (!entry.maturity_basis || typeof entry.maturity_basis !== "string") {
      errors.push(`${label}: missing maturity_basis (state the evidence and what remains UNMEASURED)`);
    }
    if (["beta", "stable"].includes(entry.maturity) && !hasPilotEvidenceRefs(entry.pilot_evidence)) {
      errors.push(`${label}: maturity "${entry.maturity}" requires pilot_evidence ledger references (metrics/pilot-<version>.json#<capability>)`);
    }
    if (entry.integration === "pilot-verified" && !hasPilotEvidenceRefs(entry.pilot_evidence)) {
      errors.push(`${label}: integration "pilot-verified" requires pilot_evidence ledger references (metrics/pilot-<version>.json#<capability>)`);
    }
    for (const field of ["preconditions", "required_evidence", "known_blockers", "reference_repos", "oracle_requirements"]) {
      if (!Array.isArray(entry[field])) errors.push(`${label}: ${field} must be an array`);
    }
    if (!entry.cost_model || typeof entry.cost_model !== "object") errors.push(`${label}: missing cost_model`);
    // v3.11.0 anti-drift: every path must carry an explicit doctor
    // code-origin verdict for every origin; a new path without one is a
    // registry error, not a silent doctor guess.
    for (const origin of CODE_ORIGINS) {
      const verdict = entry.code_origin_compat?.[origin];
      if (!["pass", "warn", "fail"].includes(verdict)) {
        errors.push(`${label}: code_origin_compat.${origin} must be pass|warn|fail, got ${JSON.stringify(verdict)}`);
      }
    }
  }
  if (familyIds(registry).length === 0) errors.push("path registry declares no path families");
  return errors;
}

/** Render the generated registry table embedded in references/paths.md. */
export function renderGeneratedPathTable(registry) {
  const lines = [
    GENERATED_BEGIN,
    "",
    `Registry: \`patterns/path-registry.json\` — **${pathCountPhrase(registry)}**. Regenerate with \`node scripts/generate-path-docs.mjs\`; do not edit this table by hand.`,
    "",
    "| Path | Kind | Maturity | Integration | Execution | Services | Provenance |",
    "| :--- | :--- | :--- | :--- | :--- | :--- | :--- |",
  ];
  for (const entry of registry.paths) {
    lines.push(
      `| \`${entry.id}\` | ${entry.kind} | ${entry.maturity} | ${entry.integration} | ${entry.axes.execution} | ${entry.axes.services} | ${entry.axes.provenance} |`
    );
  }
  lines.push("", GENERATED_END);
  return lines.join("\n");
}

/**
 * Cross-check registry against schema enums and documentation.
 * Returns a list of drift errors; empty means everything agrees.
 */
export function checkPathConsistency(portifyRoot = DEFAULT_PORTIFY_ROOT, registry = loadPathRegistry(portifyRoot)) {
  const errors = [...validatePathRegistry(registry)];
  const ids = pathIds(registry);

  const enumChecks = [
    ["schemas/port-plan.schema.json", (s) => s.properties?.selected_path?.enum],
    ["schemas/port-plan.schema.json", (s) => s.properties?.alternative_paths?.items?.properties?.path?.enum],
    ["schemas/recipegame.schema.json", (s) => s.properties?.selected_path?.enum],
  ];
  for (const [rel, pick] of enumChecks) {
    let schema;
    try {
      schema = JSON.parse(fs.readFileSync(path.join(portifyRoot, rel), "utf8"));
    } catch (err) {
      errors.push(`${rel}: unreadable (${err.message})`);
      continue;
    }
    const enumValues = pick(schema);
    if (JSON.stringify(enumValues) !== JSON.stringify(ids)) {
      errors.push(`${rel}: selected_path enum [${(enumValues || []).join(", ")}] != registry [${ids.join(", ")}]`);
    }
  }

  const phrase = pathCountPhrase(registry);
  for (const rel of PATH_COUNT_DOCS) {
    let text;
    try {
      // Normalize CRLF: Windows checkouts (core.autocrlf) must not read as drift.
      text = fs.readFileSync(path.join(portifyRoot, rel), "utf8").replace(/\r\n/g, "\n");
    } catch (err) {
      errors.push(`${rel}: unreadable (${err.message})`);
      continue;
    }
    if (!text.includes(phrase)) errors.push(`${rel}: missing registry count phrase "${phrase}"`);
    for (const pattern of STALE_COUNT_PATTERNS) {
      if (pattern.test(text)) errors.push(`${rel}: stale path count matching ${pattern}`);
    }
  }

  // references/paths.md must carry the generated table verbatim and name every path.
  const pathsDocRel = path.join("references", "paths.md");
  try {
    const text = fs.readFileSync(path.join(portifyRoot, pathsDocRel), "utf8").replace(/\r\n/g, "\n");
    if (!text.includes(renderGeneratedPathTable(registry))) {
      errors.push(`${pathsDocRel}: generated registry table is stale; run node scripts/generate-path-docs.mjs`);
    }
    for (const id of ids) {
      if (!text.includes(`\`${id}\``)) errors.push(`${pathsDocRel}: path "${id}" is not documented`);
    }
  } catch (err) {
    errors.push(`${pathsDocRel}: unreadable (${err.message})`);
  }

  return errors;
}
