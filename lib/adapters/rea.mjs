/**
 * Optional REA evidence adapter (v3.9.0 phase 4).
 *
 * REA is a producer, not an authority. M2 runs only the pinned static CLI
 * allowlist through the auditable runner and checks catalog identity before
 * granting T2. M1 records imported from an agent/MCP session are mapped to
 * Portify bundles and capped at T1 by the evidence assessor. Setup, update,
 * uninstall, runtime capture, and target execution are not capabilities.
 */
import path from "node:path";
import { canonicalJson } from "../canonical-json.mjs";
import { hashArtifact, importEvidenceBundle } from "../evidence.mjs";
import { loadToolRegistry, resolveToolCapability, preflightTool } from "../tool-registry.mjs";
import { runAuditableTool, updateStoredToolRun } from "../tool-runner.mjs";

export const REA_CATALOG_IDENTITY = {
  counts: { cli_commands: 231, mcp_tools: 288, mcp_prompts: 6 },
  digests: {
    tools_sha256: "874ed7bd071851837ced2a47326d4feae70d89a398e7cc1f05a3e6fdab13af45",
    prompts_sha256: "60078bd8ef8bd152b51440e7579fba2059beec18fec5148dd0ec10ef013213fe",
    combined_sha256: "a50c4c865b64c20086b3d8fbd7386d051bf2c4946c003bc17ac488365febfc38",
  },
};

const OPERATION_PROFILE = {
  inspect_artifact: { path_family: "compat-layer", prerequisite: "artifact-inventory", claim: "REA inventoried the artifact" },
  analyze_javascript_application: { path_family: "compat-layer", prerequisite: "electron-inventory", claim: "REA analyzed the JavaScript/Electron application" },
  inspect_analysis_view: { path_family: "compat-layer", prerequisite: "electron-inventory", claim: "REA analyzed the JavaScript/Electron application" },
  inspect_managed_artifact: { path_family: "managed-vm-relocation", prerequisite: "managed-inventory", claim: "REA inspected the managed artifact" },
};

function extractRecord(input) {
  if (!input || typeof input !== "object") return null;
  if (input.evidence_id && input.operation) return input;
  if (input.summary?.evidence_id) return input.summary;
  const bundle = input.evidence_bundle;
  if (Array.isArray(bundle?.records)) return bundle.records.find((r) => r.evidence_id) || bundle.records[0] || null;
  if (Array.isArray(bundle)) return bundle.find((r) => r.evidence_id) || bundle[0] || null;
  if (Array.isArray(input.records)) return input.records.find((r) => r.evidence_id) || input.records[0] || null;
  return input;
}

function safeEvidenceId(value, fallback) {
  const cleaned = String(value || fallback).replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 128);
  return cleaned || fallback;
}

export function mapReaEvidenceToBundle(input, { artifactPath, mode = "M1", toolRunRef = null } = {}) {
  if (!artifactPath) throw new Error("REA evidence mapping requires the subject artifact path for re-hashing");
  const record = extractRecord(input);
  if (!record || typeof record !== "object") throw new Error("REA evidence record is not an object");
  if (record.error || record.code) {
    throw new Error(`REA evidence is a typed failure (${record.code || record.error}): ${record.message || "no message"}`);
  }
  const artifact = hashArtifact(artifactPath);
  const operation = record.operation || "inspect_artifact";
  const profile = OPERATION_PROFILE[operation] || { path_family: "compat-layer", prerequisite: "artifact-inventory", claim: `REA completed ${operation}` };
  const limitations = Array.isArray(record.limitations) ? record.limitations.map(String) : [];
  const normalized = record.normalized_result || {};
  const entries = Array.isArray(normalized.entries) ? normalized.entries.map(String).slice(0, 100) : [];
  const bundle = {
    schema_version: "1.0",
    subject: {
      kind: artifact.kind,
      name: artifact.name,
      sha256: artifact.sha256,
      size_bytes: artifact.size_bytes,
      format: record.subject?.identity?.format || "unknown",
    },
    producer: { tool_id: "rea", tool_version: "7.2.0", mode, created_at: new Date().toISOString() },
    investigation: { question: `What does REA ${operation} prove about ${artifact.name}?`, status: limitations.length ? "partial" : "answered" },
    findings: [{
      evidence_id: safeEvidenceId(record.evidence_id, "ev_rea_record"),
      claim: entries.length ? `${profile.claim}; entries: ${entries.join(", ")}` : profile.claim,
      claim_type: "positive",
      confidence: limitations.length ? "medium" : "high",
      locations: entries.length ? entries : [artifact.name],
      path_family: profile.path_family,
      prerequisite: profile.prerequisite,
      spot_check: { kind: "sha256", expected: artifact.sha256 },
    }],
    completeness: {
      scope: artifact.name,
      included: [artifact.name],
      excluded: limitations.map((reason) => ({ path: artifact.name, reason })),
      complete: limitations.length === 0,
    },
    limitations: limitations.length ? limitations : ["REA static evidence does not prove runtime behavior"],
    unknowns: ["Runtime behavior, performance, and playability were not observed"],
  };
  if (toolRunRef) bundle.tool_run_ref = toolRunRef;
  return bundle;
}

function catalogFromParsed(parsed) {
  return parsed?.server_identity?.catalog || parsed?.identity?.catalog || null;
}

export function runReaCapability({
  projectDir,
  capability,
  inputPath = null,
  provider = null,
  executable = null,
  env = process.env,
  requireSigned = false,
  nodeVersion = process.version,
} = {}) {
  const registry = loadToolRegistry();
  const resolved = resolveToolCapability(registry, capability, { toolId: "rea" });
  const preflight = preflightTool(resolved.tool, { executable, env, nodeVersion });
  if (!preflight.ok) {
    return { ok: false, assessment: { trust_level: "T0", reasons: preflight.reasons }, reasons: preflight.reasons, preflight };
  }
  const catalogRun = runAuditableTool({
    descriptor: resolved.tool,
    capability: "provider-discovery",
    executable: preflight.executable,
    projectDir,
    env,
    expectJson: true,
  });
  const catalog = catalogFromParsed(catalogRun.parsed_output);
  const catalogDrift = !catalog || canonicalJson(catalog) !== canonicalJson(REA_CATALOG_IDENTITY);
  const catalogReason = catalogDrift
    ? `REA catalog drift: expected ${REA_CATALOG_IDENTITY.digests.combined_sha256}, got ${catalog?.digests?.combined_sha256 || "no catalog identity"}; evidence capped at T1`
    : null;

  const mainRun = capability === "provider-discovery"
    ? catalogRun
    : runAuditableTool({
        descriptor: resolved.tool,
        capability,
        executable: preflight.executable,
        inputPath,
        provider,
        projectDir,
        env,
        requireSigned,
        expectJson: true,
      });
  if (!mainRun.ok || !mainRun.parsed_output) {
    return {
      ok: false,
      assessment: { trust_level: "T0", reasons: [mainRun.failure?.message || "REA run failed", ...(catalogReason ? [catalogReason] : [])] },
      run: mainRun.run,
      catalog_drift: catalogDrift,
      reasons: [mainRun.failure?.message || "REA run failed"],
    };
  }
  if (!inputPath) {
    return {
      ok: true,
      assessment: { trust_level: catalogDrift ? "T1" : "T2", reasons: catalogReason ? [catalogReason] : [] },
      run: mainRun.run,
      parsed_output: mainRun.parsed_output,
      catalog_identity: catalog,
      catalog_drift: catalogDrift,
    };
  }
  const runWithCatalog = updateStoredToolRun(projectDir, mainRun.run, { catalog_identity: catalog });
  const bundle = mapReaEvidenceToBundle(mainRun.parsed_output, {
    artifactPath: inputPath,
    mode: "M2",
    toolRunRef: runWithCatalog.run_id,
  });
  const imported = importEvidenceBundle(projectDir, bundle, {
    artifactPath: inputPath,
    toolRun: runWithCatalog,
    capTrust: catalogDrift ? "T1" : null,
    requireSigned,
  });
  if (catalogReason) imported.assessment.reasons.push(catalogReason);
  return {
    ok: imported.assessment.trust_level !== "T0",
    bundle: imported.bundle,
    assessment: imported.assessment,
    run: runWithCatalog,
    catalog_identity: catalog,
    catalog_drift: catalogDrift,
    reasons: imported.assessment.reasons,
  };
}
