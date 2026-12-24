/** `portify checkpoint request|verify` — local checkpoint requests (v3.11.0). */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { overall, exitCodeForResult, writeReceipt, printSummary, sha256, sha256File, getGitInfo } from "./_shared.mjs";
import { loadVerifier, signReceipt, verifyReceipt } from "../lib/verifier.mjs";

/**
 * Local checkpoint requests only. This is deliberately NOT an external
 * checkpoint service: no server, no quota, no identity, no anti-abuse.
 * What it does enforce locally, for agent/team evaluation:
 * - hypothesis is mandatory and recorded before the query;
 * - the project state is frozen by sha256 (artifact file, or git commit +
 *   contract file hashes + working-tree status);
 * - one frozen hash = one query: a second request on identical state is
 *   refused, so the exam cannot be re-asked until it passes;
 * - requests append to a hash-chained ledger (frontier/checkpoint-requests.jsonl);
 * - the receipt is verifier-signed when a verifier exists, and labeled
 *   unsigned when it does not.
 */

function ledgerFile(projectDir) {
  return path.join(projectDir, "frontier", "checkpoint-requests.jsonl");
}

function readLedger(projectDir) {
  const file = ledgerFile(projectDir);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).map((line) => {
    try { return JSON.parse(line); } catch { return null; }
  }).filter(Boolean);
}

export function freezeProjectSha(projectDir, artifactPath = null) {
  if (artifactPath) {
    const resolved = path.resolve(artifactPath);
    const sha = sha256File(resolved);
    if (!sha) throw new Error(`checkpoint artifact not found: ${artifactPath}`);
    return { frozen_sha256: sha, frozen_kind: "artifact", artifact: path.basename(resolved) };
  }
  const git = getGitInfo(projectDir);
  const parts = [`commit=${git.commit}`, `dirty=${git.dirty}`];
  for (const rel of ["port-plan.json", "port-profile.json", "controls.json", "verification-matrix.json"]) {
    const file = path.join(projectDir, rel);
    parts.push(`${rel}=${fs.existsSync(file) ? sha256File(file) : "missing"}`);
  }
  try {
    const status = execFileSync("git", ["-C", projectDir, "status", "--porcelain", "--untracked-files=all", "--", ".", ":(exclude)receipts", ":(exclude)frontier/checkpoint-requests.jsonl"], {
      stdio: ["ignore", "pipe", "ignore"],
    }).toString();
    parts.push(`status=${sha256(status)}`);
  } catch {
    parts.push("status=untracked");
  }
  return { frozen_sha256: sha256(parts.join("\n")), frozen_kind: "project-state", artifact: null };
}

function cmdCheckpointRequest(args, projectDir) {
  const hypothesis = typeof args.hypothesis === "string" ? args.hypothesis.trim() : "";
  if (!hypothesis) {
    console.error('checkpoint request requires --hypothesis "..." recorded before the query; a checkpoint without a stated expectation is just a re-roll');
    process.exit(2);
  }
  let frozen;
  try {
    frozen = freezeProjectSha(projectDir, args.artifact || null);
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  const ledger = readLedger(projectDir);
  const existing = ledger.find((e) => e.frozen_sha256 === frozen.frozen_sha256);
  if (existing) {
    console.error(
      `Checkpoint refused: frozen state ${frozen.frozen_sha256.slice(0, 16)}… was already queried as ${existing.id} ("${existing.hypothesis}"). One hash, one query — change the state (or the artifact) before asking again.`
    );
    process.exitCode = 1;
    return;
  }
  const seq = ledger.length + 1;
  const id = `cp-${String(seq).padStart(3, "0")}-${frozen.frozen_sha256.slice(0, 8)}`;
  const prevHash = ledger.length ? ledger[ledger.length - 1].entry_hash : "genesis";
  const entry = {
    id,
    seq,
    frozen_sha256: frozen.frozen_sha256,
    frozen_kind: frozen.frozen_kind,
    artifact: frozen.artifact,
    hypothesis,
    created_at: new Date().toISOString(),
    prev_hash: prevHash,
  };
  entry.entry_hash = crypto.createHash("sha256").update(JSON.stringify(entry)).digest("hex");
  fs.mkdirSync(path.dirname(ledgerFile(projectDir)), { recursive: true });
  fs.appendFileSync(ledgerFile(projectDir), JSON.stringify(entry) + "\n", "utf8");

  const checks = [{
    id: "checkpoint.request",
    status: "pass",
    message: `Checkpoint ${id} frozen (${frozen.frozen_kind} sha256 ${frozen.frozen_sha256.slice(0, 16)}…) with hypothesis recorded before query; ledger entry hash-chained`,
  }];
  const required = ["checkpoint.request"];
  const result = overall(required, checks);
  const { outPath, receipt } = writeReceipt(projectDir, "gate-checkpoint.json", {
    command: "checkpoint",
    lane: "static",
    timestamp: new Date().toISOString(),
    checkpoint_request: entry,
    result,
    passed: result === "PASSED",
    required_checks: required,
    checks,
    artifacts: [],
  });
  let signed = false;
  if (loadVerifier(projectDir)) {
    const signRes = signReceipt(projectDir, "receipts/gate-checkpoint.json");
    signed = Boolean(signRes.ok);
    if (!signed) console.error(`Checkpoint receipt could not be signed: ${(signRes.errors || []).join("; ")}`);
  }
  printSummary(`checkpoint request ${id}${signed ? " (verifier-signed)" : " (unsigned: no verifier initialized)"}`, receipt, outPath);
  process.exitCode = exitCodeForResult(result);
}

function cmdCheckpointVerify(args, projectDir) {
  const ledger = readLedger(projectDir);
  const entry = args.id ? ledger.find((e) => e.id === args.id) : ledger[ledger.length - 1];
  if (!entry) {
    console.error(`No checkpoint ${args.id ? `'${args.id}' ` : ""}found in frontier/checkpoint-requests.jsonl`);
    process.exitCode = 1;
    return;
  }
  const problems = [];
  let prevHash = "genesis";
  for (const e of ledger) {
    if (e.prev_hash !== prevHash) problems.push(`${e.id}: prev_hash chain broken`);
    const { entry_hash, ...rest } = e;
    const recomputed = crypto.createHash("sha256").update(JSON.stringify(rest)).digest("hex");
    if (recomputed !== entry_hash) problems.push(`${e.id}: entry_hash mismatch (ledger edited)`);
    prevHash = e.entry_hash;
  }
  const signature = verifyReceipt(projectDir, "receipts/gate-checkpoint.json");
  console.log(`Checkpoint ${entry.id}: frozen=${entry.frozen_sha256.slice(0, 16)}… hypothesis="${entry.hypothesis}"`);
  console.log(`Ledger chain: ${problems.length ? `BROKEN (${problems.join("; ")})` : `intact (${ledger.length} entr${ledger.length === 1 ? "y" : "ies"})`}`);
  console.log(`Receipt signature: ${signature.signed ? signature.reason : "unsigned (no verifier signature on gate-checkpoint.json)"}`);
  process.exitCode = problems.length ? 1 : 0;
}

export function cmdCheckpoint(args) {
  const sub = args._[1];
  const projectDir = path.resolve(args.project || ".");
  if (sub === "request") return cmdCheckpointRequest(args, projectDir);
  if (sub === "verify") return cmdCheckpointVerify(args, projectDir);
  console.error('Usage: portify checkpoint request --project <dir> --hypothesis "..." [--artifact <file>] | portify checkpoint verify --project <dir> [--id <cp-id>]');
  process.exit(2);
}
