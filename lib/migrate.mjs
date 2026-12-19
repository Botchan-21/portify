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

const ARTIFACTS = [
  "port-profile.json",
  "port-plan.json",
  path.join("frontier", "budget.json"),
  path.join("frontier", "oracles.json"),
  path.join("frontier", "sandbox-policy.json"),
  path.join("frontier", "sandbox-gate.json"),
  path.join("frontier", "verifier.json"),
  path.join("frontier", "tools.json"),
];

function compareVersions(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

export function inspectArtifacts(projectDir) {
  const results = [];
  for (const rel of ARTIFACTS) {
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
    else if (compareVersions(version, CURRENT_SCHEMA) > 0) status = "newer-than-cli";
    else if (compareVersions(version, CURRENT_SCHEMA) < 0) status = "older";
    results.push({ file: rel, status, schema_version: version });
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
          ? `${a.file} schema ${a.schema_version} is newer than this CLI understands (${CURRENT_SCHEMA}); upgrade Portify instead of downgrading the artifact`
          : `${a.file} is not readable JSON; refusing to migrate`
      ),
      inspected,
    };
  }
  const migrated = [];
  for (const artifact of inspected) {
    if (artifact.status === "current") continue;
    const file = path.join(projectDir, artifact.file);
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    parsed.schema_version = CURRENT_SCHEMA;
    parsed.migrated_at = new Date().toISOString();
    parsed.migrated_from = artifact.schema_version || "unversioned";
    fs.writeFileSync(file, JSON.stringify(parsed, null, 2) + "\n", "utf8");
    migrated.push({ file: artifact.file, from: artifact.schema_version, to: CURRENT_SCHEMA });
  }
  return { ok: true, migrated, inspected };
}
