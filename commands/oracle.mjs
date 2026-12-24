/** `portify oracle add|lock|run|list` and `portify sandbox policy|audit` */
import fs from "node:fs";
import path from "node:path";
import { PORTIFY_ROOT } from "./_shared.mjs";
import { frontierDir } from "../lib/frontier-ledger.mjs";
import {
  loadOracles,
  addOracle,
  lockOracle,
  runOracle,
  verifyOracleIntegrity,
  loadVerdicts,
} from "../lib/oracle.mjs";
import {
  defaultSandboxPolicy,
  sandboxPolicyFile,
  loadSandboxPolicy,
  auditSandbox,
} from "../lib/sandbox.mjs";
import { detectBackend, runInSandbox } from "../lib/sandbox-backend.mjs";
import { runEscapeTest, gateStatus } from "../lib/sandbox-escape.mjs";
import {
  initVerifier,
  loadVerifier,
  rotateVerifier,
  signVerdict,
  signReceipt,
  verifyReceipt,
  signLedgerCheckpoint,
} from "../lib/verifier.mjs";
import { loadFrontierState } from "../lib/frontier-ledger.mjs";
import { lintClaims, lintTemplateClaims } from "../lib/claims.mjs";
import { promotionCandidates, applyPromotion } from "../lib/promote.mjs";
import { addMemoryEntry, loadMemoryEntries, searchMemory, retractMemoryEntry, memoryDir, memoryHealth } from "../lib/memory.mjs";
import { runBench } from "../lib/bench.mjs";
import { inspectArtifacts, migrateArtifacts } from "../lib/migrate.mjs";

function fail(errors) {
  console.error(`Oracle error:\n  - ${errors.join("\n  - ")}`);
  process.exit(1);
}

export function cmdOracle(args) {
  const sub = args._[1] || "list";
  const projectDir = path.resolve(args.project || ".");

  if (sub === "add") {
    let argv = null;
    if (args.argv) {
      try {
        argv = JSON.parse(args.argv);
      } catch {
        fail(['--argv must be a JSON array, for example --argv \'["node","check.mjs"]\'']);
      }
    }
    const files = args.file && !["file-contains", "frame-diff", "trace-diff"].includes(args.kind)
      ? String(args.file).split(",").map((s) => s.trim()).filter(Boolean)
      : args.files
        ? String(args.files).split(",").map((s) => s.trim()).filter(Boolean)
        : [];
    let hiddenDir = null;
    if (args.hidden) {
      const verifier = loadVerifier(projectDir);
      if (!verifier) fail(["hidden checkpoint oracles are held by the verifier; run `portify verifier init` first"]);
      hiddenDir = path.dirname(verifier.key_ref);
    }
    const result = addOracle(projectDir, {
      id: args.id,
      kind: args.kind,
      description: args.description || "",
      argv,
      file: ["file-contains", "frame-diff", "trace-diff"].includes(args.kind) ? args.file : null,
      pattern: args.pattern || null,
      receipt: args.receipt || null,
      check_id: args["check-id"] || null,
      reference: args.reference || null,
      width: args.width ? Number(args.width) : null,
      height: args.height ? Number(args.height) : null,
      tolerance: args.tolerance !== undefined ? Number(args.tolerance) : 8,
      max_diff_ratio: args["max-diff-ratio"] !== undefined ? Number(args["max-diff-ratio"]) : 0.01,
      expect_status: args["expect-status"] || "pass",
      expect_exit: args["expect-exit"] !== undefined ? Number(args["expect-exit"]) : 0,
      timeout_seconds: args.timeout ? Number(args.timeout) : 120,
      files,
    }, { hiddenDir });
    if (!result.ok) fail(result.errors);
    console.log(result.oracle.hidden
      ? `Hidden checkpoint ${result.oracle.id} registered with the verifier (definition outside the workspace). Lock it: portify oracle lock --project ${projectDir} --id ${result.oracle.id}`
      : `Oracle ${result.oracle.id} registered (${result.oracle.kind}). Lock it before any experiment: portify oracle lock --project ${projectDir} --id ${result.oracle.id}`);
    return;
  }

  if (sub === "lock") {
    const result = lockOracle(projectDir, args.id);
    if (!result.ok) fail(result.errors);
    console.log(`Oracle ${result.oracle.id} locked. lock_hash=${result.oracle.lock_hash.slice(0, 16)}... files=${result.oracle.file_hashes.length}`);
    return;
  }

  if (sub === "run") {
    const result = runOracle(projectDir, args.id);
    if (!result.ok) {
      if (result.integrity_failed) {
        console.error(`Oracle integrity failure:\n  - ${result.errors.join("\n  - ")}`);
        process.exit(1);
      }
      fail(result.errors);
    }
    console.log(`Oracle ${result.verdict.oracle}: ${result.verdict.result.toUpperCase()} — ${result.verdict.detail}`);
    process.exitCode = result.verdict.result === "pass" ? 0 : 1;
    return;
  }

  if (sub === "list") {
    const registry = loadOracles(projectDir);
    const verdicts = loadVerdicts(projectDir);
    const rows = registry.oracles.map((oracle) => ({
      id: oracle.id,
      kind: oracle.kind,
      locked: oracle.locked,
      integrity: oracle.locked ? (verifyOracleIntegrity(projectDir, oracle).length === 0 ? "ok" : "FAILED") : "unlocked",
      verdicts: verdicts.filter((v) => v.oracle === oracle.id).length,
      last_result: verdicts.filter((v) => v.oracle === oracle.id).at(-1)?.result || null,
    }));
    if (args.json) {
      console.log(JSON.stringify({ oracles: rows }, null, 2));
      return;
    }
    console.log(`\n=== portify oracle list ===`);
    if (rows.length === 0) console.log("  (no oracles registered)");
    for (const row of rows) {
      console.log(`  ${row.id.padEnd(24)} ${row.kind.padEnd(15)} locked=${row.locked} integrity=${row.integrity} verdicts=${row.verdicts} last=${row.last_result || "-"}`);
    }
    console.log("");
    return;
  }

  console.error(`Unknown oracle subcommand '${sub}'. Valid subcommands: add, lock, run, list`);
  process.exit(2);
}

export function cmdSandbox(args) {
  const sub = args._[1] || "audit";
  const projectDir = path.resolve(args.project || ".");

  if (sub === "policy") {
    const file = sandboxPolicyFile(projectDir);
    if (!fs.existsSync(file) || args.force) {
      fs.mkdirSync(frontierDir(projectDir), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(defaultSandboxPolicy(), null, 2) + "\n", "utf8");
      console.log(`Sandbox policy written: ${file} (egress deny, oracle mount none, gate not passed)`);
    }
    console.log(JSON.stringify(loadSandboxPolicy(projectDir), null, 2));
    return;
  }

  if (sub === "audit") {
    if (!loadSandboxPolicy(projectDir)) {
      console.error("No sandbox policy. Run `portify sandbox policy --project <dir>` first.");
      process.exit(2);
    }
    const audit = auditSandbox(projectDir);
    if (args.json) {
      console.log(JSON.stringify(audit, null, 2));
    } else {
      console.log(`\n=== portify sandbox audit ===`);
      console.log(`Backend: ${audit.backend}; gate passed: ${audit.sandbox_gate_passed}`);
      console.log(audit.gate_note);
      for (const error of audit.policy_errors) console.log(`  [POLICY] ${error}`);
      for (const finding of audit.findings) console.log(`  [SECRET] ${finding.path}: ${finding.message}`);
      if (audit.env_secret_names.length) {
        console.log(`  [ENV] secret-like variables present (names only): ${audit.env_secret_names.join(", ")}`);
      }
      console.log(audit.ok ? "Audit: no policy violation or secret material found." : "Audit: FAILED");
      console.log("");
    }
    process.exitCode = audit.ok ? 0 : 1;
    return;
  }

  if (sub === "doctor") {
    const info = detectBackend();
    const policy = loadSandboxPolicy(projectDir);
    const report = {
      backend: info.backend,
      backend_version: info.version || null,
      distro: info.distro || null,
      capabilities: info.capabilities || null,
      reason: info.reason || null,
      policy_present: Boolean(policy),
      sandbox_gate_passed: policy ? gateStatus({ projectDir, policy, backendInfo: info }).passed : false,
      gate_note: policy
        ? gateStatus({ projectDir, policy, backendInfo: info }).reason
        : "sandbox gate NOT passed: no policy; L3+ stays locked",
    };
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`\n=== portify sandbox doctor ===`);
      console.log(`Backend: ${report.backend}${report.distro ? ` (distro ${report.distro})` : ""}`);
      if (report.reason) console.log(`Reason : ${report.reason}`);
      if (report.capabilities) console.log(`Caps   : ${Object.entries(report.capabilities).map(([k, v]) => `${k}=${v}`).join(", ")}`);
      console.log(`Policy : ${report.policy_present ? "present" : "missing (run portify sandbox policy)"}`);
      console.log(report.gate_note);
      console.log("");
    }
    process.exitCode = info.backend === "none" ? 1 : 0;
    return;
  }

  if (sub === "run") {
    const policy = loadSandboxPolicy(projectDir);
    if (!policy) {
      console.error("No sandbox policy. Run `portify sandbox policy --project <dir>` first.");
      process.exit(2);
    }
    let argv = null;
    try {
      argv = JSON.parse(args.argv || "null");
    } catch {
      argv = null;
    }
    if (!Array.isArray(argv) || argv.length === 0) {
      console.error("sandbox run requires --argv '[\"node\",\"experiment.mjs\"]'");
      process.exit(2);
    }
    const backendInfo = detectBackend();
    policy.sandbox_gate_passed = gateStatus({ projectDir, policy, backendInfo }).passed;
    const result = runInSandbox({
      backendInfo,
      policy,
      argv,
      projectDir,
      level: args.level || "L2",
    });
    if (!result.ok) {
      console.error(`Sandbox run refused:\n  - ${result.errors.join("\n  - ")}`);
      process.exit(1);
    }
    console.log(`[sandbox ${result.backend}] applied: ${result.applied.join("; ")}`);
    process.exitCode = result.status;
    return;
  }

  if (sub === "escape-test") {
    const policy = loadSandboxPolicy(projectDir);
    if (!policy) {
      console.error("No sandbox policy. Run `portify sandbox policy --project <dir>` first.");
      process.exit(2);
    }
    const backendInfo = detectBackend();
    const result = runEscapeTest({ projectDir, policy, backendInfo });
    if (!result.ok) {
      console.error(`Escape test refused:\n  - ${result.errors.join("\n  - ")}`);
      process.exit(1);
    }
    const { evidence } = result;
    // The policy flag mirrors the evidence; it is never set by hand.
    policy.sandbox_gate_passed = evidence.passed;
    policy.backend = evidence.backend;
    fs.writeFileSync(sandboxPolicyFile(projectDir), JSON.stringify(policy, null, 2) + "\n", "utf8");
    if (args.json) {
      console.log(JSON.stringify(evidence, null, 2));
    } else {
      console.log(`\n=== portify sandbox escape-test (${evidence.backend}) ===`);
      for (const attempt of evidence.attempts) {
        console.log(`  ${attempt.escaped ? "[ESCAPED]  " : "[CONTAINED]"} ${attempt.id}${attempt.escaped ? ` — ${attempt.detail}` : ""}`);
      }
      console.log(evidence.passed
        ? "Gate PASSED on this machine. Evidence: frontier/sandbox-gate.json"
        : "Gate NOT passed. L3+ stays locked; see frontier/sandbox-gate.json");
      console.log("");
    }
    process.exitCode = evidence.passed ? 0 : 1;
    return;
  }

  console.error(`Unknown sandbox subcommand '${sub}'. Valid subcommands: policy, audit, doctor, run, escape-test`);
  process.exit(2);
}

export function cmdVerifier(args) {
  const sub = args._[1] || "status";
  const projectDir = path.resolve(args.project || ".");

  if (sub === "init") {
    const result = initVerifier(projectDir, { keyDir: args["key-dir"] || null });
    if (!result.ok) fail(result.errors);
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
    if (!record) fail(["no verifier initialized; run `portify verifier init` first"]);
    const result = runOracle(projectDir, args.id, { signer: (verdict) => signVerdict(record, verdict) });
    if (!result.ok) {
      if (result.integrity_failed) {
        console.error(`Oracle integrity failure:\n  - ${result.errors.join("\n  - ")}`);
        process.exit(1);
      }
      fail(result.errors);
    }
    console.log(`Oracle ${result.verdict.oracle}: ${result.verdict.result.toUpperCase()} — ${result.verdict.detail} (signed ${result.verdict.signer_fingerprint.slice(0, 16)}...)`);
    process.exitCode = result.verdict.result === "pass" ? 0 : 1;
    return;
  }

  if (sub === "rotate") {
    const result = rotateVerifier(projectDir, { keyDir: args["key-dir"] || null });
    if (!result.ok) fail(result.errors);
    console.log(`Verifier key rotated: ${result.rotation.from_fingerprint.slice(0, 16)}... -> ${result.rotation.to_fingerprint.slice(0, 16)}... (old public key archived)`);
    return;
  }

  if (sub === "sign-receipt") {
    if (!args.receipt) {
      console.error("verifier sign-receipt requires --receipt <path-inside-project>");
      process.exit(2);
    }
    const result = signReceipt(projectDir, args.receipt);
    if (!result.ok) fail(result.errors);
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
    if (!result.ok) fail(result.errors);
    console.log(`Ledger checkpoint signed at seq ${result.checkpoint.seq} (hash ${String(result.checkpoint.last_hash).slice(0, 16)}...).`);
    return;
  }

  console.error(`Unknown verifier subcommand '${sub}'. Valid subcommands: init, status, run, rotate, sign-receipt, verify-receipt, checkpoint`);
  process.exit(2);
}

export function cmdClaims(args) {
  const sub = args._[1] || "lint";
  const projectDir = path.resolve(args.project || ".");
  if (sub !== "lint") {
    console.error(`Unknown claims subcommand '${sub}'. Valid subcommands: lint`);
    process.exit(2);
  }
  const { findings, support } = args.templates
    ? { findings: lintTemplateClaims(PORTIFY_ROOT), support: { verify_result: null, human_signoff: false } }
    : lintClaims(projectDir);
  if (args.json) {
    console.log(JSON.stringify({ findings, support }, null, 2));
  } else if (findings.length === 0) {
    console.log(`Claims lint clean. gate-verify=${support.verify_result || "no receipt"}, human_signoff=${support.human_signoff ? "present" : "absent"}.`);
  } else {
    console.log(`\n=== portify claims lint: ${findings.length} unsupported claim(s) ===`);
    for (const finding of findings) {
      console.log(`  ${finding.file}:${finding.line} [${finding.claim}] ${finding.text}`);
      console.log(`    ${finding.reason}`);
    }
    console.log("");
  }
  process.exitCode = findings.length === 0 ? 0 : 1;
}

export function cmdPromote(args) {
  const sub = args._[1] || "candidates";
  const projectDir = path.resolve(args.project || ".");
  if (sub === "apply") {
    const result = applyPromotion(projectDir, {
      experimentSeq: args.experiment !== undefined ? Number(args.experiment) : null,
      to: args.to || "memory",
      approvedBy: args["approved-by"] || null,
    });
    if (!result.ok) fail(result.errors);
    console.log(result.destination === "memory"
      ? `Promoted experiment ${args.experiment} to cross-port memory (entry ${result.entry.id}, approved by ${args["approved-by"]}).`
      : `Promoted experiment ${args.experiment} as pattern proposal in ${result.file} (approved by ${args["approved-by"]}); review it via the normal PR flow.`);
    return;
  }
  if (sub !== "candidates") {
    console.error(`Unknown promote subcommand '${sub}'. Valid subcommands: candidates, apply`);
    process.exit(2);
  }
  const { candidates, ineligible } = promotionCandidates(projectDir);
  if (args.json) {
    console.log(JSON.stringify({ candidates, ineligible }, null, 2));
    return;
  }
  console.log(`\n=== portify promote candidates ===`);
  if (candidates.length === 0) console.log("  (no eligible candidates)");
  for (const c of candidates) {
    console.log(`  #${c.experiment_seq} [${c.level}] ${c.blocker} flips ${c.assumption_flipped}: ${c.hypothesis}`);
    console.log(`    oracle ${c.oracle}${c.signed ? " (signed verdict)" : ""}, path ${c.path_family || "unknown"}, hash ${c.promotion_hash.slice(0, 16)}...`);
  }
  if (ineligible.length > 0) {
    console.log(`  Ineligible:`);
    for (const item of ineligible) {
      console.log(`  #${item.experiment_seq} ${item.result}: ${item.reason}`);
    }
  }
  console.log("");
}

export function cmdMemory(args) {
  const sub = args._[1] || "list";
  if (sub === "add") {
    const result = addMemoryEntry({
      tier: args.tier || "T3",
      path_family: args["path-family"] || null,
      blocker: args.blocker || null,
      blocker_class: args["blocker-class"] || null,
      level: args.level || null,
      assumption_flipped: args.flips || null,
      hypothesis: args.hypothesis || null,
      resolution: args.resolution || null,
      provenance: {
        project: args.project || null,
        experiment_seq: args.experiment !== undefined ? Number(args.experiment) : null,
        approved_by: args["approved-by"] || null,
      },
    }, { supersede: args.supersede || null });
    if (!result.ok) fail(result.errors);
    console.log(`Memory entry ${result.entry.id} stored (${result.entry.tier}, ${memoryDir()}).`);
    return;
  }
  if (sub === "list") {
    const entries = loadMemoryEntries();
    if (args.json) {
      console.log(JSON.stringify(entries, null, 2));
      return;
    }
    console.log(`\n=== portify memory (${entries.length}) ===`);
    for (const entry of entries) {
      console.log(`  ${entry.id} [${entry.status}] ${entry.path_family} flips ${entry.assumption_flipped}: ${entry.resolution}`);
    }
    console.log("");
    return;
  }
  if (sub === "search") {
    const results = searchMemory({
      query: args.query || "",
      pathFamily: args["path-family"] || null,
      blockerClass: args["blocker-class"] || null,
    });
    if (args.json) {
      console.log(JSON.stringify(results, null, 2));
      return;
    }
    console.log(`\n=== portify memory search (${results.length}) ===`);
    for (const entry of results) {
      console.log(`  ${entry.id} score=${entry.score} ${entry.path_family} flips ${entry.assumption_flipped}: ${entry.resolution} (from ${entry.provenance.project} #${entry.provenance.experiment_seq}, approved by ${entry.provenance.approved_by})`);
    }
    console.log("");
    return;
  }
  if (sub === "retract") {
    const result = retractMemoryEntry(args.id, { reason: args.reason || null });
    if (!result.ok) fail(result.errors);
    console.log(`Memory entry ${result.entry.id} retracted: ${result.entry.retraction_reason}`);
    return;
  }
  if (sub === "health") {
    const report = memoryHealth({ staleDays: args["stale-days"] ? Number(args["stale-days"]) : 180 });
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`\n=== portify memory health ===`);
      console.log(`Entries ${report.total} (active ${report.active}, superseded ${report.superseded}, retracted ${report.retracted})`);
      for (const conflict of report.conflicts) {
        console.log(`  [CONFLICT] ${conflict.path_family} flips ${conflict.assumption_flipped}: ${conflict.entries.join(" vs ")}`);
      }
      for (const stale of report.stale) {
        console.log(`  [STALE ${stale.age_days}d] ${stale.id} flips ${stale.assumption_flipped}: ${stale.resolution}`);
      }
      console.log(report.healthy ? "Healthy: no active conflicts.\n" : "Unhealthy: resolve conflicts by superseding or retracting.\n");
    }
    process.exitCode = report.healthy ? 0 : 1;
    return;
  }
  console.error(`Unknown memory subcommand '${sub}'. Valid subcommands: add, list, search, retract, health`);
  process.exit(2);
}

export function cmdBench(args) {
  const sub = args._[1] || "run";
  if (sub !== "run") {
    console.error(`Unknown bench subcommand '${sub}'. Valid subcommands: run`);
    process.exit(2);
  }
  const report = runBench();
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`\n=== portify Frontier Bench: ${report.score}/${report.total} (${report.percent}%) ===`);
    for (const result of report.results) {
      console.log(`  ${result.passed ? "[PASS]" : "[FAIL]"} ${result.id} — ${result.description}${result.error ? ` (${result.error})` : ""}`);
    }
    console.log("");
  }
  process.exitCode = report.score === report.total ? 0 : 1;
}

export function cmdMigrate(args) {
  const projectDir = path.resolve(args.project || ".");
  if (args.check) {
    const inspected = inspectArtifacts(projectDir);
    if (args.json) console.log(JSON.stringify(inspected, null, 2));
    else for (const a of inspected) console.log(`  ${a.file}: ${a.status} (schema ${a.schema_version || "none"})`);
    process.exitCode = inspected.some((a) => a.status === "newer-than-cli" || a.status === "unreadable") ? 1 : 0;
    return;
  }
  const result = migrateArtifacts(projectDir);
  if (!result.ok) fail(result.errors);
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (result.migrated.length === 0) console.log("All artifacts already at current schema.");
  for (const m of result.migrated) console.log(`Migrated ${m.file}: ${m.from || "unversioned"} -> ${m.to}`);
}
