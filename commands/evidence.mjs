/** `portify evidence` — import, verify, list, and show evidence bundles. */
import fs from "node:fs";
import path from "node:path";
import { overall, exitCodeForResult, writeReceipt } from "./_shared.mjs";
import {
  MAX_EVIDENCE_BUNDLE_BYTES,
  importEvidenceBundle,
  listEvidence,
  showEvidence,
  verifyEvidenceStore,
} from "../lib/evidence.mjs";
import { mapReaEvidenceToBundle } from "../lib/adapters/rea.mjs";

function emit(args, payload, human) {
  if (args.json) console.log(JSON.stringify(payload, null, 2));
  else console.log(human);
}

function receipt(projectDir, action, checks, required, extra = {}) {
  const result = overall(required, checks);
  return writeReceipt(projectDir, `evidence-${action}.json`, {
    command: "evidence",
    lane: "static",
    timestamp: new Date().toISOString(),
    result,
    passed: result === "PASSED",
    required_checks: required,
    checks,
    artifacts: [],
    ...extra,
  });
}

export function cmdEvidence(args) {
  const action = args._[1];
  const projectDir = path.resolve(args.project || ".");
  if (!["import", "import-rea", "verify", "list", "show"].includes(action)) {
    console.error("Usage: portify evidence <import|import-rea|verify|list|show> --project <dir> [--bundle <file>] [--artifact <path>] [--bundle-id <id>] [--json]");
    process.exitCode = 2;
    return;
  }
  try {
    if (action === "import" || action === "import-rea") {
      if (!args.bundle || args.bundle === true || !args.artifact || args.artifact === true) {
        console.error("evidence import requires --bundle <file> and --artifact <path>");
        process.exitCode = 2;
        return;
      }
      const bundlePath = path.resolve(String(args.bundle));
      const stat = fs.statSync(bundlePath);
      if (stat.size > MAX_EVIDENCE_BUNDLE_BYTES) throw new Error(`evidence bundle is ${stat.size} bytes; limit is ${MAX_EVIDENCE_BUNDLE_BYTES}`);
      let bundle = JSON.parse(fs.readFileSync(bundlePath, "utf8"));
      if (action === "import-rea") {
        bundle = mapReaEvidenceToBundle(bundle, { artifactPath: path.resolve(String(args.artifact)), mode: "M1" });
      }
      const imported = importEvidenceBundle(projectDir, bundle, {
        artifactPath: path.resolve(String(args.artifact)),
        requireSigned: Boolean(args["require-signed"]),
      });
      const checks = imported.assessment.checks;
      const required = ["evidence.schema", "evidence.freshness", "evidence.complete"];
      const { receipt: rec } = receipt(projectDir, "import", checks, required, {
        evidence_summary: { bundles: [{ bundle_id: imported.assessment.bundle_id, trust_level: imported.assessment.trust_level, evidence_ids: imported.assessment.evidence_ids }] },
      });
      emit(args, { ok: imported.assessment.trust_level !== "T0", bundle: imported.bundle, assessment: imported.assessment, receipt: rec }, `Evidence ${imported.assessment.bundle_id} imported at ${imported.assessment.trust_level}`);
      process.exitCode = imported.assessment.trust_level === "T0" ? 1 : 0;
      return;
    }
    if (action === "verify") {
      const verified = verifyEvidenceStore(projectDir, {
        artifactPath: args.artifact && args.artifact !== true ? path.resolve(String(args.artifact)) : null,
        bundleId: args["bundle-id"] && args["bundle-id"] !== true ? String(args["bundle-id"]) : null,
        requireSigned: Boolean(args["require-signed"]),
      });
      const required = ["evidence.complete", "evidence.freshness"];
      const { receipt: rec } = receipt(projectDir, "verify", verified.checks, required, {
        evidence_summary: { bundles: verified.bundles },
      });
      emit(args, { ...verified, receipt: rec }, verified.ok ? "Evidence store verified" : `Evidence verification failed: ${verified.errors.join("; ")}`);
      process.exitCode = verified.ok ? 0 : 1;
      return;
    }
    if (action === "list") {
      const index = listEvidence(projectDir);
      const checks = [{ id: "evidence.complete", status: "pass", message: `${index.bundles.length} evidence bundle(s) listed` }];
      receipt(projectDir, "list", checks, ["evidence.complete"], { evidence_summary: { bundles: index.bundles } });
      emit(args, index, index.bundles.map((b) => `${b.bundle_id} ${b.trust_level} ${(b.evidence_ids || []).join(",")}`).join("\n") || "No evidence bundles imported");
      process.exitCode = 0;
      return;
    }
    if (action === "show") {
      const bundleId = args["bundle-id"] && args["bundle-id"] !== true ? String(args["bundle-id"]) : null;
      if (!bundleId) {
        console.error("evidence show requires --bundle-id <id>");
        process.exitCode = 2;
        return;
      }
      const shown = showEvidence(projectDir, bundleId);
      if (!shown) throw new Error(`evidence bundle not found: ${bundleId}`);
      const checks = [{ id: "evidence.complete", status: "pass", message: `Evidence bundle ${bundleId} shown` }];
      receipt(projectDir, "show", checks, ["evidence.complete"], {
        evidence_summary: { bundles: [{ bundle_id: bundleId, trust_level: shown.assessment?.trust_level || "T0", evidence_ids: shown.assessment?.evidence_ids || [] }] },
      });
      emit(args, shown, JSON.stringify(shown, null, 2));
      process.exitCode = 0;
    }
  } catch (err) {
    console.error(`portify evidence ${action} failed: ${err.message}`);
    process.exitCode = 1;
  }
}
