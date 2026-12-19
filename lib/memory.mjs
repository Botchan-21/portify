/**
 * Three-tier memory (v3.3.0 phase 2).
 *
 * T1 is the project frontier ledger (episodic, per port). T2 is promoted
 * patterns in the repo. T3 — this module — is the user's personal
 * cross-port memory at ~/.portify/memory/, outside any project workspace
 * so a project agent cannot write it silently.
 *
 * Entries are suggestions with provenance, never instructions: they never
 * override an oracle, a gate, or the governor. Retraction keeps the entry
 * with a changed status and a recorded reason; history stays auditable.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const MEMORY_TIERS = ["T1", "T2", "T3"];
export const MEMORY_STATUSES = ["active", "superseded", "retracted"];
const SECRET_PATTERN = /(TOKEN|SECRET|PASSWORD|PASSWD|API[_-]?KEY|PRIVATE[_-]?KEY|CREDENTIAL)/i;

export function memoryDir() {
  return process.env.PORTIFY_MEMORY_DIR
    ? path.resolve(process.env.PORTIFY_MEMORY_DIR)
    : path.join(os.homedir(), ".portify", "memory");
}

export function memoryFile(dir = memoryDir()) {
  return path.join(dir, "entries.jsonl");
}

export function validateMemoryEntry(entry) {
  const errors = [];
  if (!entry || typeof entry !== "object") return ["memory entry must be an object"];
  if (!MEMORY_TIERS.includes(entry.tier)) errors.push(`tier must be one of ${MEMORY_TIERS.join(", ")}`);
  if (!entry.assumption_flipped) errors.push("assumption_flipped is required");
  if (!entry.resolution) errors.push("resolution is required");
  if (!entry.path_family) errors.push("path_family is required");
  const provenance = entry.provenance || {};
  if (!provenance.project) errors.push("provenance.project is required");
  if (provenance.experiment_seq === undefined || provenance.experiment_seq === null) {
    errors.push("provenance.experiment_seq is required");
  }
  if (!provenance.approved_by) errors.push("provenance.approved_by is required: memory promotion needs explicit human approval");
  const text = JSON.stringify(entry);
  if (SECRET_PATTERN.test(text) && /[:=]\s*\S{8,}/.test(text)) {
    errors.push("entry appears to contain secret material; memory stores patterns, not credentials");
  }
  return errors;
}

export function loadMemoryEntries(dir = memoryDir()) {
  const file = memoryFile(dir);
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
}

function saveMemoryEntries(entries, dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    memoryFile(dir),
    entries.map((e) => JSON.stringify(e)).join("\n") + (entries.length ? "\n" : ""),
    "utf8"
  );
}

export function entryId(entry) {
  return crypto
    .createHash("sha256")
    .update(`${entry.assumption_flipped}\n${entry.resolution}`)
    .digest("hex")
    .slice(0, 16);
}

export function addMemoryEntry(entry, { dir = memoryDir(), supersede = null } = {}) {
  const full = {
    schema_version: "1.0",
    tier: "T3",
    status: "active",
    created_at: new Date().toISOString(),
    context: { platform: process.platform, ...(entry.context || {}) },
    ...entry,
  };
  full.id = full.id || entryId(full);
  const errors = validateMemoryEntry(full);
  if (errors.length) return { ok: false, errors };
  const entries = loadMemoryEntries(dir);
  if (entries.some((e) => e.id === full.id && e.status === "active")) {
    return { ok: false, errors: [`duplicate memory entry ${full.id}: this assumption/resolution pair is already remembered`] };
  }
  const conflict = entries.find(
    (e) =>
      e.status === "active" &&
      e.assumption_flipped === full.assumption_flipped &&
      e.path_family === full.path_family &&
      e.resolution !== full.resolution
  );
  if (conflict && supersede !== conflict.id) {
    return {
      ok: false,
      errors: [
        `memory conflict: active entry ${conflict.id} flips ${full.assumption_flipped} with a different resolution ("${conflict.resolution}"); a human must choose — pass supersede=${conflict.id} to replace it, or retract it first`,
      ],
      conflict,
    };
  }
  if (conflict && supersede === conflict.id) {
    conflict.status = "superseded";
    conflict.superseded_by = full.id;
    conflict.superseded_at = new Date().toISOString();
  }
  entries.push(full);
  saveMemoryEntries(entries, dir);
  return { ok: true, entry: full, superseded: conflict && supersede === conflict.id ? conflict.id : null };
}

/**
 * Memory health (v3.5.0 phase 2): conflicts among active entries, stale
 * entries by age, and status distribution. Suggestions are only as
 * trustworthy as the store behind them.
 */
export function memoryHealth({ dir = memoryDir(), staleDays = 180, now = new Date() } = {}) {
  const entries = loadMemoryEntries(dir);
  const active = entries.filter((e) => e.status === "active");
  const conflicts = [];
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i];
      const b = active[j];
      if (a.assumption_flipped === b.assumption_flipped && a.path_family === b.path_family && a.resolution !== b.resolution) {
        conflicts.push({ assumption_flipped: a.assumption_flipped, path_family: a.path_family, entries: [a.id, b.id] });
      }
    }
  }
  const stale = active
    .map((entry) => ({
      id: entry.id,
      age_days: Math.floor((now - new Date(entry.created_at)) / 86400000),
      assumption_flipped: entry.assumption_flipped,
      resolution: entry.resolution,
    }))
    .filter((entry) => entry.age_days > staleDays);
  return {
    schema_version: "1.0",
    timestamp: now.toISOString(),
    total: entries.length,
    active: active.length,
    superseded: entries.filter((e) => e.status === "superseded").length,
    retracted: entries.filter((e) => e.status === "retracted").length,
    conflicts,
    stale,
    healthy: conflicts.length === 0,
  };
}

export function retractMemoryEntry(id, { reason, dir = memoryDir() } = {}) {
  if (!reason) return { ok: false, errors: ["retraction requires a reason"] };
  const entries = loadMemoryEntries(dir);
  const entry = entries.find((e) => e.id === id);
  if (!entry) return { ok: false, errors: [`unknown memory entry: ${id}`] };
  entry.status = "retracted";
  entry.retracted_at = new Date().toISOString();
  entry.retraction_reason = reason;
  saveMemoryEntries(entries, dir);
  return { ok: true, entry };
}

/**
 * Deterministic search: keyword tokens plus optional path family and
 * blocker class filters. Active entries only unless includeInactive.
 */
export function searchMemory({ query = "", pathFamily = null, blockerClass = null, includeInactive = false, dir = memoryDir() } = {}) {
  const tokens = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  return loadMemoryEntries(dir)
    .filter((entry) => includeInactive || entry.status === "active")
    .filter((entry) => !pathFamily || entry.path_family === pathFamily)
    .filter((entry) => !blockerClass || entry.blocker_class === blockerClass)
    .map((entry) => {
      const haystack = [entry.assumption_flipped, entry.resolution, entry.hypothesis, entry.blocker, entry.path_family]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      const score = tokens.filter((token) => haystack.includes(token)).length;
      return { entry, score };
    })
    .filter(({ score }) => tokens.length === 0 || score > 0)
    .sort((a, b) => b.score - a.score || String(b.entry.created_at).localeCompare(String(a.entry.created_at)))
    .map(({ entry, score }) => ({ ...entry, score }));
}
