/**
 * Diagnostic bundle redaction (v3.11.0, `doctor --bundle`).
 *
 * A bundle is meant to be pasted into an issue/report: it keeps versions,
 * checks, feasibility, GPU/fingerprint facts, and removes absolute paths,
 * home directories, device serials, and secret-looking values. Redaction
 * is best-effort pattern work, labeled as such in the bundle itself —
 * review before sharing is still the sender's job.
 */
import os from "node:os";

const SECRET_KEY = /(token|secret|password|passwd|api[_-]?key|private[_-]?key|credential|authorization)/i;
const SERIAL_KEY = /(device_serial|serial|android_id|imei)/i;

function redactString(value, { projectDir = null, homeDir = os.homedir() } = {}) {
  let out = String(value);
  if (projectDir) out = out.split(projectDir).join("<project>");
  if (homeDir) out = out.split(homeDir).join("<home>");
  out = out.replace(/(?:\/home\/|\/Users\/)[^\s"':]+/g, "<home>");
  out = out.replace(/[A-Za-z]:\\Users\\[^\s"']+/g, "<home>");
  out = out.replace(/\b(?:ghp|github_pat|sk|xox[baprs])[-_][A-Za-z0-9_-]{8,}\b/g, "<redacted-token>");
  return out;
}

export function redactValue(value, opts = {}, key = "") {
  if (SECRET_KEY.test(key)) return "<redacted>";
  if (SERIAL_KEY.test(key) && typeof value === "string" && value) return "<redacted-serial>";
  if (typeof value === "string") return redactString(value, opts);
  if (Array.isArray(value)) return value.map((v) => redactValue(v, opts, key));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactValue(v, opts, k);
    return out;
  }
  return value;
}

export function buildDoctorBundle({ receipt, projectDir, version }) {
  const bundle = {
    kind: "portify-doctor-bundle",
    schema_version: "1.0",
    portify_version: version,
    generated_at: new Date().toISOString(),
    redaction: "best-effort: absolute paths, home dir, device serials, and secret-looking values removed; review before sharing",
    feasibility: receipt.feasibility || null,
    result: receipt.result || null,
    repo_commit: receipt.repo_commit || null,
    checks: receipt.checks || [],
    blockers: receipt.blockers || [],
    class_profiles: (receipt.class_profiles || []).map((p) => ({
      profile_id: p.profile_id,
      maturity: p.maturity,
      graphics_api: p.graphics_api || null,
      arch: p.arch || null,
      anti_tamper: p.anti_tamper || [],
      unknowns: p.unknowns || [],
    })),
    bifrost_gpu: receipt.bifrost_report?.gpu_name || null,
    device_fingerprint: receipt.device_fingerprint || null,
  };
  return redactValue(bundle, { projectDir });
}
