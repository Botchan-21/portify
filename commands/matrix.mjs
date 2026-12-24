/** `portify matrix` */
import fs from "node:fs";
import path from "node:path";
import { readJsonSafe } from "../lib/schema.mjs";
import { MATRIX_GATES, VALID_GATE_STATUSES, updateMatrix, annotateMatrixStaleness, playableProvenanceProblems } from "../lib/matrix.mjs";
import { sha256File, getGitInfo, isCommitStaleForProject } from "./_shared.mjs";

export function cmdMatrix(args) {
  const projectDir = path.resolve(args.project || ".");
  const plan = readJsonSafe(path.join(projectDir, "port-plan.json")).data;
  const currentGit = getGitInfo(projectDir);
  const apkSha = args.apk && fs.existsSync(path.resolve(args.apk)) ? sha256File(path.resolve(args.apk)) : null;

  const updates = {};
  if (args.set) {
    const [g, st] = String(args.set).split("=");
    if (!MATRIX_GATES.includes(g) || !VALID_GATE_STATUSES.includes(st)) {
      console.error(`Invalid --set '${args.set}'. Valid gates: ${MATRIX_GATES.join(", ")}. Valid statuses: ${VALID_GATE_STATUSES.join(", ")}.`);
      process.exit(2);
    }
    if (st === "not_applicable" && !args.reason) {
      console.error('Setting a gate to \'not_applicable\' requires --reason "..."');
      process.exit(2);
    }
    const deviceClass = args["device-class"] || "unknown";
    if (!["physical", "avd", "headless", "unknown"].includes(deviceClass)) {
      console.error(`Invalid --device-class '${deviceClass}'. Valid: physical, avd, headless, unknown. Manual gate updates default to unknown; claiming physical is a human attestation recorded with the gate.`);
      process.exit(2);
    }
    updates[g] = { status: st, reason: args.reason || "Updated via portify matrix", device_class: deviceClass };
  }
  const { matrixPath, matrix } = updateMatrix(projectDir, plan?.game_id || "unknown", updates, {
    repoCommit: currentGit.commit,
    apkSha256: apkSha,
  });
  if (args.signoff) {
    if (!args.reviewer) {
      console.error('--signoff requires --reviewer "Your Name"');
      process.exit(2);
    }
    matrix.human_signoff = {
      approved: true,
      reviewer: String(args.reviewer),
      date: new Date().toISOString(),
      notes: String(args.notes || "Human playtest verified"),
      repo_commit: currentGit.commit,
      apk_sha256: apkSha || matrix.apk_sha256 || null,
    };
    const annotated = annotateMatrixStaleness(
      matrix,
      (recCommit) => isCommitStaleForProject(projectDir, recCommit, currentGit.commit),
      apkSha
    );
    matrix.playable_ok = annotated.playable_ok;
    fs.writeFileSync(matrixPath, JSON.stringify(matrix, null, 2) + "\n", "utf8");
  }

  const liveMatrix = annotateMatrixStaleness(
    matrix,
    (recCommit) => isCommitStaleForProject(projectDir, recCommit, currentGit.commit),
    apkSha
  );
  console.log(`\n=== portify matrix (${liveMatrix.game_id}) ===`);
  for (const g of MATRIX_GATES) {
    const e = liveMatrix.gates[g];
    const label = `${e.status.toUpperCase()}${e.stale ? " (STALE)" : ""}`;
    console.log(`  ${g.padEnd(10)} : ${label.padEnd(18)} [${e.device_class || "unknown"}] ${e.reason ? `- ${e.reason}` : ""}`);
  }
  console.log(
    `  SIGNOFF    : ${
      liveMatrix.human_signoff.approved
        ? `${liveMatrix.human_signoff.stale ? "STALE" : "APPROVED"} by ${liveMatrix.human_signoff.reviewer}`
        : "PENDING (required for PLAYABLE_OK)"
    }`
  );
  console.log(`  PLAYABLE   : ${liveMatrix.playable_ok ? "PLAYABLE_OK" : "NOT PLAYABLE YET"}`);
  for (const problem of playableProvenanceProblems(liveMatrix)) {
    console.log(`  PROVENANCE : ${problem}`);
  }
  console.log(`  File       : ${matrixPath}\n`);
}
