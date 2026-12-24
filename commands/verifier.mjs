/** `portify verifier` — split from commands/oracle.mjs in v3.11.1 Phase C; behavior unchanged. */
import path from "node:path";
import { runOracle } from "../lib/oracle.mjs";
import { initVerifier, loadVerifier, rotateVerifier, signVerdict, signReceipt, verifyReceipt, signLedgerCheckpoint } from "../lib/verifier.mjs";
import { loadFrontierState } from "../lib/frontier-ledger.mjs";
import { failWithErrors } from "./_shared.mjs";

export function cmdVerifier(args) {
  const sub = args._[1] || "status";
  const projectDir = path.resolve(args.project || ".");

  if (sub === "init") {
    const result = initVerifier(projectDir, { keyDir: args["key-dir"] || null });
    if (!result.ok) failWithErrors(result.errors);
    console.log(`Verifier initialized. fingerprint=${result.record.fingerprint.slice(0, 16)}... private key outside workspace: ${result.record.key_ref}`);
    return;
  }

  if (sub === "status") {
    const record = loadVerifier(projectDir);
    if (!record) {
      console.log("No verifier initialized. Run `portify verifier init --project <dir>`.");
      process.exitCode = 1;
      return;
    }
    const report = {
      fingerprint: record.fingerprint,
      created_at: record.created_at,
      rotated_at: record.rotated_at || null,
      archived_keys: (record.archived_public_keys || []).length,
      key_ref: record.key_ref,
    };
    console.log(args.json ? JSON.stringify(report, null, 2) : `Verifier ${report.fingerprint.slice(0, 16)}... created ${report.created_at}, archived keys ${report.archived_keys}`);
    return;
  }

  if (sub === "run") {
    const record = loadVerifier(projectDir);
    if (!record) failWithErrors(["no verifier initialized; run `portify verifier init` first"]);
    const result = runOracle(projectDir, args.id, { signer: (verdict) => signVerdict(record, verdict) });
    if (!result.ok) {
      if (result.integrity_failed) {
        console.error(`Oracle integrity failure:\n  - ${result.errors.join("\n  - ")}`);
        process.exit(1);
      }
      failWithErrors(result.errors);
    }
    console.log(`Oracle ${result.verdict.oracle}: ${result.verdict.result.toUpperCase()} — ${result.verdict.detail} (signed ${result.verdict.signer_fingerprint.slice(0, 16)}...)`);
    process.exitCode = result.verdict.result === "pass" ? 0 : 1;
    return;
  }

  if (sub === "rotate") {
    const result = rotateVerifier(projectDir, { keyDir: args["key-dir"] || null });
    if (!result.ok) failWithErrors(result.errors);
    console.log(`Verifier key rotated: ${result.rotation.from_fingerprint.slice(0, 16)}... -> ${result.rotation.to_fingerprint.slice(0, 16)}... (old public key archived)`);
    return;
  }

  if (sub === "sign-receipt") {
    if (!args.receipt) {
      console.error("verifier sign-receipt requires --receipt <path-inside-project>");
      process.exit(2);
    }
    const result = signReceipt(projectDir, args.receipt);
    if (!result.ok) failWithErrors(result.errors);
    console.log(`Receipt signed: ${args.receipt}`);
    return;
  }

  if (sub === "verify-receipt") {
    if (!args.receipt) {
      console.error("verifier verify-receipt requires --receipt <path-inside-project>");
      process.exit(2);
    }
    const result = verifyReceipt(projectDir, args.receipt);
    console.log(`Receipt ${args.receipt}: ${result.reason}`);
    process.exitCode = result.ok ? 0 : 1;
    return;
  }

  if (sub === "checkpoint") {
    const state = loadFrontierState(projectDir);
    const result = signLedgerCheckpoint(projectDir, state.entries || []);
    if (!result.ok) failWithErrors(result.errors);
    console.log(`Ledger checkpoint signed at seq ${result.checkpoint.seq} (hash ${String(result.checkpoint.last_hash).slice(0, 16)}...).`);
    return;
  }

  console.error(`Unknown verifier subcommand '${sub}'. Valid subcommands: init, status, run, rotate, sign-receipt, verify-receipt, checkpoint`);
  process.exit(2);
}
