/**
 * Artifact schema migration (v3.5.0 phase 4).
 *
 * Frontier artifacts outlive CLI versions. Policy: old artifacts are
 * always readable, never silently rewritten, and artifacts from a newer
 * schema than this CLI understands are refused with a clear message
 * instead of being misread.
 */
import fs from "node:fs";
import path from "node:path";

export const CURRENT_SCHEMA = "1.0";

/**
 * Per-artifact current schema. Most artifacts are still 1.0; the
 * verification matrix moved to 1.1 in v3.6.0 when the PERF gate was added
 * and to 1.2 in v3.11.0 for per-gate device provenance. Migrating a 1.0
 * matrix adds PERF as not_run (never an invented pass); migrating any
 * pre-1.2 matrix stamps device_class "unknown" on existing gates (never
 * invented physical provenance), so playable_ok lapses until BOOT+PERF
 * are re-proven on a physical device.
 */
const ARTIFACTS = [
  { rel: "port-profile.json", current: "1.0" },
  { rel: "port-plan.json", current: "1.0" },
  {
    rel: "verification-matrix.json",
    current: "1.2",
    migrate(parsed) {
      if (!parsed.gates || typeof parsed.gates !== "object") parsed.gates = {};
      if (!parsed.gates.PERF) {
        parsed.gates.PERF = {
          status: "not_run",
          reason: "Not yet executed (added by matrix schema 1.1 migration)",
          receipt: null,
          updated_at: null,
          repo_commit: null,
          apk_sha256: null,
          device_class: "unknown",
          fingerprint_sha256: null,
        };
      }
      for (const gate of Object.values(parsed.gates)) {
        if (gate && typeof gate === "object" && !gate.device_class) {
          gate.device_class = "unknown";
          gate.fingerprint_sha256 = gate.fingerprint_sha256 ?? null;
        }
      }
      // Pre-provenance passes cannot prove BOOT+PERF ran on a physical
      // device; playable_ok lapses instead of being carried forward.
      parsed.playable_ok = false;
    },
  },
  {
    rel: "localization.json",
    current: "1.2",
    migrate(parsed) {
      // Schema 1.1 adds per-pass context evidence. Migration stamps the
      // version and says plainly that evidence was not invented: a
      // translated project stays INCOMPLETE until real pass_evidence
      // is recorded (v3.10.0).
      parsed.migration_note =
        "Upgraded localization schema to 1.2 by portify migrate. pass_evidence, chunks, and coverage were NOT invented; record real per-pass context evidence and detected-string coverage before claiming localization complete.";
    },
  },
  { rel: path.join("frontier", "budget.json"), current: "1.0" },
  { rel: path.join("frontier", "oracles.json"), current: "1.0" },
  { rel: path.join("frontier", "sandbox-policy.json"), current: "1.0" },
  { rel: path.join("frontier", "sandbox-gate.json"), current: "1.0" },
  { rel: path.join("frontier", "verifier.json"), current: "1.0" },
  { rel: path.join("frontier", "tools.json"), current: "1.0" },
];

function compareVersions(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

function evidenceArtifacts(projectDir) {
  const found = [{ rel: path.join("evidence", "index.json"), current: "1.0", evidence: true }];
  for (const sub of ["bundles", "imports", "tool-runs"]) {
    const dir = path.join(projectDir, "evidence", sub);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir).sort()) {
      if (name.endsWith(".json")) found.push({ rel: path.join("evidence", sub, name), current: "1.0", evidence: true });
    }
  }
  return found;
}

export function inspectArtifacts(projectDir) {
  const results = [];
  for (const { rel, current, evidence } of [...ARTIFACTS, ...evidenceArtifacts(projectDir)]) {
    const file = path.join(projectDir, rel);
    if (!fs.existsSync(file)) continue;
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      results.push({ file: rel, status: "unreadable", schema_version: null });
      continue;
    }
    const version = parsed.schema_version || null;
    let status = "current";
    if (!version) status = "missing-version";
    else if (compareVersions(version, current) > 0) status = "newer-than-cli";
    else if (compareVersions(version, current) < 0) status = "older";
    results.push({ file: rel, status, schema_version: version, current_schema: current, ...(evidence ? { evidence: true } : {}) });
  }
  return results;
}

/**
 * Migrate artifacts in place with a recorded note. Missing schema_version
 * is stamped current; older versions are stamped current after the known
 * additive fields are defaulted; newer versions are refused untouched.
 */
export function migrateArtifacts(projectDir) {
  const inspected = inspectArtifacts(projectDir);
  const refused = inspected.filter((a) => a.status === "newer-than-cli" || a.status === "unreadable");
  if (refused.length) {
    return {
      ok: false,
      errors: refused.map((a) =>
        a.status === "newer-than-cli"
          ? `${a.file} schema ${a.schema_version} is newer than this CLI understands (${a.current_schema || CURRENT_SCHEMA}); upgrade Portify instead of downgrading the artifact`
          : `${a.file} is not readable JSON; refusing to migrate`
      ),
      inspected,
    };
  }
  const migrated = [];
  for (const artifact of inspected) {
    // Evidence bundles/assessments/tool-runs are hash-bound records. They are
    // inspected for schema compatibility but never rewritten by migration.
    if (artifact.status === "current" || artifact.evidence) continue;
    const file = path.join(projectDir, artifact.file);
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    const spec = ARTIFACTS.find((a) => a.rel === artifact.file);
    const target = (spec && spec.current) || CURRENT_SCHEMA;
    if (spec && typeof spec.migrate === "function") spec.migrate(parsed);
    parsed.schema_version = target;
    parsed.migrated_at = new Date().toISOString();
    parsed.migrated_from = artifact.schema_version || "unversioned";
    fs.writeFileSync(file, JSON.stringify(parsed, null, 2) + "\n", "utf8");
    migrated.push({ file: artifact.file, from: artifact.schema_version, to: target });
  }
  return { ok: true, migrated, inspected };
}
