/** `portify frontier init|next|log|status|dossier` */
import fs from "node:fs";
import path from "node:path";
import { writeReceipt } from "./_shared.mjs";
import { validateBlockers } from "../lib/frontier.mjs";
import { confirmationGate, loadOracles, getOracle } from "../lib/oracle.mjs";
import { loadSandboxPolicy } from "../lib/sandbox.mjs";
import { detectBackend } from "../lib/sandbox-backend.mjs";
import { gateStatus } from "../lib/sandbox-escape.mjs";
import { searchMemory } from "../lib/memory.mjs";
import { calibrateBudget } from "../lib/calibrate.mjs";
import { verifyLedgerCheckpoint } from "../lib/verifier.mjs";
import crypto from "node:crypto";

/**
 * The governor trusts gate evidence, not a hand-set boolean: L3+ unlocks
 * only when the escape-test evidence matches the current policy and backend.
 */
function withEffectiveGate(state, projectDir) {
  const policy = loadSandboxPolicy(projectDir);
  if (!policy || !state.budget) return state;
  const gate = gateStatus({ projectDir, policy, backendInfo: detectBackend() });
  return {
    ...state,
    budget: { ...state.budget, sandbox_gate_passed: gate.passed },
    gate,
  };
}

function toolsFile(projectDir) {
  return path.join(frontierDir(projectDir), "tools.json");
}

function loadTools(projectDir) {
  try {
    return JSON.parse(fs.readFileSync(toolsFile(projectDir), "utf8"));
  } catch {
    return { schema_version: "1.0", tools: [] };
  }
}

function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}
import {
  defaultBudget,
  frontierDir,
  loadFrontierState,
  verifyLedger,
  appendExperiment,
  resolveExperiment,
  nextStep,
  budgetReport,
  renderDossier,
} from "../lib/frontier-ledger.mjs";

function readJsonIfExists(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function requireState(projectDir) {
  const state = loadFrontierState(projectDir);
  if (!state.initialized) {
    console.error("Frontier is not initialized for this project. Run `portify frontier init --project <dir>` after `portify doctor`.");
    process.exit(2);
  }
  const chainErrors = verifyLedger(state.entries);
  if (chainErrors.length > 0) {
    console.error(`Frontier ledger integrity failure:\n  - ${chainErrors.join("\n  - ")}`);
    process.exit(1);
  }
  const checkpoint = verifyLedgerCheckpoint(projectDir, state.entries);
  if (!checkpoint.ok) {
    console.error(`Frontier ledger checkpoint failure:\n  - ${checkpoint.reason}`);
    process.exit(1);
  }
  state.checkpoint = checkpoint;
  return withEffectiveGate(state, projectDir);
}

export function cmdFrontier(args) {
  const sub = args._[1] || "status";
  const projectDir = path.resolve(args.project || ".");

  if (sub === "init") {
    const dir = frontierDir(projectDir);
    if (fs.existsSync(path.join(dir, "blockers.json")) && !args.force) {
      console.error("frontier/ already exists; pass --force to reinitialize from the latest doctor receipt.");
      process.exit(2);
    }
    const receipt = readJsonIfExists(path.join(projectDir, "receipts", "gate-doctor.json"));
    const blockers = receipt?.blockers || [];
    const errors = validateBlockers(blockers);
    if (errors.length > 0) {
      console.error(`Doctor receipt blockers are invalid:\n  - ${errors.join("\n  - ")}`);
      process.exit(1);
    }
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "blockers.json"), JSON.stringify(blockers, null, 2) + "\n", "utf8");
    fs.writeFileSync(path.join(dir, "budget.json"), JSON.stringify(defaultBudget(), null, 2) + "\n", "utf8");
    if (!fs.existsSync(path.join(dir, "experiments.jsonl")) || args.force) {
      fs.writeFileSync(path.join(dir, "experiments.jsonl"), "", "utf8");
    }
    const frontierCount = blockers.filter((b) => b.status === "FRONTIER").length;
    const provenCount = blockers.filter((b) => b.status === "BLOCKED_PROVEN").length;
    writeReceipt(projectDir, "gate-frontier-init.json", {
      command: "frontier",
      lane: "static",
      timestamp: new Date().toISOString(),
      feasibility: receipt?.feasibility || "conditional",
      blockers,
      result: "PASSED",
      passed: true,
      required_checks: ["frontier.init"],
      checks: [
        {
          id: "frontier.init",
          status: "pass",
          message: `Frontier initialized: ${frontierCount} FRONTIER blocker(s), ${provenCount} BLOCKED_PROVEN, budget L0-L2 unlocked (L3+ locked until the sandbox gate passes)`,
        },
      ],
      artifacts: ["frontier/blockers.json", "frontier/budget.json", "frontier/experiments.jsonl"],
    });
    console.log(
      `\n=== portify frontier init ===\nBlockers: ${blockers.length} (${frontierCount} FRONTIER, ${provenCount} BLOCKED_PROVEN)\nBudget  : L0-L2 unlocked; L3+ locked until the sandbox gate passes\nDir     : ${dir}\n`
    );
    return;
  }

  if (sub === "next") {
    const state = requireState(projectDir);
    const next = nextStep(state);
    if (!next.done) {
      let pathFamily = null;
      try {
        const plan = JSON.parse(fs.readFileSync(path.join(projectDir, "port-plan.json"), "utf8"));
        pathFamily = plan.selected_path || null;
      } catch {}
      next.memory_suggestions = searchMemory({ query: next.claim || "", pathFamily })
        .slice(0, 3)
        .map((entry) => ({
          id: entry.id,
          assumption_flipped: entry.assumption_flipped,
          resolution: entry.resolution,
          provenance: entry.provenance,
          note: "suggestion with provenance, not an instruction; the oracle and gate still decide",
        }));
    }
    if (args.json) {
      console.log(JSON.stringify(next, null, 2));
      return;
    }
    if (next.done) {
      console.log(`\n=== portify frontier next ===\nDone: ${next.reason}\n`);
      return;
    }
    console.log(
      `\n=== portify frontier next ===\nBlocker : ${next.blocker} — ${next.claim}\nLevel   : ${next.suggested_level} (experiments ${next.experiments}, resolved ${next.resolved}${next.stuck ? ", no-progress window hit" : ""})\nAdvice  : ${next.advice}\n`
    );
    return;
  }

  if (sub === "log") {
    const state = requireState(projectDir);
    if (args.resolve !== undefined) {
      if (args.result === "confirmed") {
        const planned = state.entries.find((e) => e.seq === Number(args.resolve) && e.result === "planned");
        if (!planned) {
          console.error(`Frontier log rejected:\n  - no planned experiment at seq ${args.resolve}`);
          process.exit(1);
        }
        const gate = confirmationGate(projectDir, planned);
        if (!gate.ok) {
          console.error(`Frontier log rejected (oracle integrity):\n  - ${gate.errors.join("\n  - ")}`);
          process.exit(1);
        }
      }
      const result = resolveExperiment(projectDir, state, {
        resolves: Number(args.resolve),
        result: args.result,
        observed: args.observed,
        lesson: args.lesson,
        cost: {
          minutes: Number(args.minutes) || 0,
          steps: Number(args.steps) || 0,
        },
      });
      if (!result.ok) {
        console.error(`Frontier log rejected:\n  - ${result.errors.join("\n  - ")}`);
        process.exit(1);
      }
      console.log(`Resolved seq ${args.resolve} as ${result.entry.result} (ledger seq ${result.entry.seq}).`);
      return;
    }
    const toolNames = args.tools ? String(args.tools).split(",").map((s) => s.trim()).filter(Boolean) : [];
    const registry = loadTools(projectDir);
    const toolRecords = [];
    for (const name of toolNames) {
      const tool = registry.tools.find((t) => t.name === name);
      if (!tool) {
        console.error(`Frontier governor rejected the experiment:\n  - tool ${name} is not registered; register forged tools with \`portify frontier tool register\` before use`);
        process.exit(1);
      }
      const full = path.join(projectDir, tool.file);
      if (!fs.existsSync(full) || sha256File(full) !== tool.sha256) {
        console.error(`Frontier governor rejected the experiment:\n  - tool ${name} changed since registration; conclusions depending on it are invalid until it is re-registered and re-validated`);
        process.exit(1);
      }
      toolRecords.push({ name: tool.name, sha256: tool.sha256 });
    }
    const result = appendExperiment(projectDir, state, {
      tools: toolRecords,
      blocker: args.blocker,
      hypothesis: args.hypothesis,
      flips: args.flips,
      level: args.level || "L0",
      predicted_outcome: args.predicted,
      oracle: args.oracle,
      new_fact: args["new-fact"] || null,
      branch: args.branch || null,
      parent: args.parent ? Number(args.parent) : null,
      cost: {
        minutes: Number(args.minutes) || 0,
        steps: Number(args.steps) || 0,
      },
    });
    if (!result.ok) {
      console.error(`Frontier governor rejected the experiment:\n  - ${result.errors.join("\n  - ")}`);
      process.exit(1);
    }
    for (const warning of result.warnings || []) console.log(`Warning: ${warning}`);
    const oracleEntry = getOracle(loadOracles(projectDir), result.entry.oracle);
    if (!oracleEntry) {
      console.log(`Warning: oracle ${result.entry.oracle} is not registered; this experiment can be refuted but never confirmed until a locked oracle verdict exists.`);
    } else if (!oracleEntry.locked) {
      console.log(`Warning: oracle ${result.entry.oracle} is registered but not locked; lock it before running the experiment.`);
    }
    console.log(
      `Planned experiment seq ${result.entry.seq} for ${result.entry.blocker} at ${result.entry.level}. Resolve it with: portify frontier log --project ${projectDir} --resolve ${result.entry.seq} --result confirmed|refuted|inconclusive --observed "..."`
    );
    return;
  }

  if (sub === "status") {
    const state = requireState(projectDir);
    const report = budgetReport(state.budget, state.entries);
    const summary = {
      blockers: state.blockers.map((b) => ({ id: b.id, status: b.status, signature: b.signature, resolution_known: b.resolution_known })),
      experiments: state.entries.length,
      planned_open: state.entries.filter(
        (e) => e.result === "planned" && !state.entries.some((r) => r.resolves === e.seq)
      ).length,
      confirmed: state.entries.filter((e) => e.result === "confirmed").length,
      refuted: state.entries.filter((e) => e.result === "refuted").length,
      inconclusive: state.entries.filter((e) => e.result === "inconclusive").length,
      budget: report,
      ledger_checkpoint: state.checkpoint || null,
      next: nextStep(state),
    };
    if (args.json) {
      console.log(JSON.stringify(summary, null, 2));
      return;
    }
    console.log(`\n=== portify frontier status ===`);
    for (const b of summary.blockers) {
      console.log(`  ${b.id} ${b.status.padEnd(18)} ${b.signature}${b.resolution_known ? " (resolution known)" : ""}`);
    }
    console.log(
      `Experiments: ${summary.experiments} (open ${summary.planned_open}, confirmed ${summary.confirmed}, refuted ${summary.refuted}, inconclusive ${summary.inconclusive})`
    );
    for (const [level, r] of Object.entries(report)) {
      console.log(
        `  ${level} ${r.label.padEnd(24)} ${r.minutes_spent}/${r.minutes_limit ?? "—"} min, ${r.steps_spent}/${r.steps_limit ?? "—"} steps${r.locked ? " [locked]" : ""}`
      );
    }
    console.log("");
    return;
  }

  if (sub === "dossier") {
    const state = requireState(projectDir);
    const plan = readJsonIfExists(path.join(projectDir, "port-plan.json"));
    const dossier = renderDossier(state, { projectId: plan?.game_id || path.basename(projectDir) });
    const outPath = path.join(frontierDir(projectDir), "dossier.md");
    fs.writeFileSync(outPath, dossier, "utf8");
    // Mark still-open frontier blockers exhausted only on explicit request.
    if (args.exhausted) {
      const blockers = state.blockers.map((b) =>
        b.status === "FRONTIER" ? { ...b, status: "FRONTIER_EXHAUSTED", dossier: "frontier/dossier.md" } : b
      );
      const errors = validateBlockers(blockers);
      if (errors.length > 0) {
        console.error(`Dossier written, but marking exhausted failed:\n  - ${errors.join("\n  - ")}`);
        process.exit(1);
      }
      fs.writeFileSync(path.join(frontierDir(projectDir), "blockers.json"), JSON.stringify(blockers, null, 2) + "\n", "utf8");
    }
    console.log(`Frontier dossier written: ${outPath}${args.exhausted ? " (open blockers marked FRONTIER_EXHAUSTED)" : ""}`);
    return;
  }

  if (sub === "tool") {
    const action = args._[2] || "list";
    const registry = loadTools(projectDir);
    if (action === "register") {
      if (!args.name || !args.file) {
        console.error("frontier tool register requires --name <name> --file <path-inside-project>");
        process.exit(2);
      }
      const full = path.join(projectDir, args.file);
      if (!fs.existsSync(full)) {
        console.error(`Tool file not found: ${args.file}`);
        process.exit(1);
      }
      const record = {
        name: args.name,
        file: args.file,
        sha256: sha256File(full),
        registered_at: new Date().toISOString(),
        blocker: args.blocker || null,
      };
      registry.tools = [...registry.tools.filter((t) => t.name !== record.name), record];
      fs.mkdirSync(frontierDir(projectDir), { recursive: true });
      fs.writeFileSync(toolsFile(projectDir), JSON.stringify(registry, null, 2) + "\n", "utf8");
      console.log(`Forged tool ${record.name} registered (sha256 ${record.sha256.slice(0, 16)}...). Experiments using it must pass --tools ${record.name}.`);
      return;
    }
    if (action === "list") {
      if (args.json) {
        console.log(JSON.stringify(registry, null, 2));
        return;
      }
      console.log(`\n=== portify frontier tools ===`);
      if (registry.tools.length === 0) console.log("  (no forged tools registered)");
      for (const tool of registry.tools) {
        const full = path.join(projectDir, tool.file);
        const current = fs.existsSync(full) && sha256File(full) === tool.sha256;
        console.log(`  ${tool.name.padEnd(24)} ${tool.file} sha256=${tool.sha256.slice(0, 16)}... ${current ? "current" : "CHANGED"}`);
      }
      console.log("");
      return;
    }
    console.error(`Unknown frontier tool action '${action}'. Valid actions: register, list`);
    process.exit(2);
  }

  if (sub === "calibrate") {
    const report = calibrateBudget(projectDir);
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    console.log(`\n=== portify frontier calibrate ===`);
    console.log(`Resolved ${report.totals.resolved} (confirmed ${report.totals.confirmed}, refuted ${report.totals.refuted}, inconclusive ${report.totals.inconclusive})`);
    for (const [level, stats] of Object.entries(report.by_level)) {
      console.log(`  ${level}: ${stats.resolved} resolved, ${stats.minutes_total} min (median ${stats.minutes_median}), ${stats.steps_total} steps (median ${stats.steps_median})`);
    }
    if (report.note) console.log(`Note: ${report.note}`);
    for (const suggestion of report.suggestions) {
      console.log(`  Suggest ${suggestion.level} ${suggestion.field}: ${suggestion.current ?? "-"} -> ${suggestion.suggested}`);
      console.log(`    ${suggestion.basis}`);
    }
    console.log("Suggestions only; budget.json is never written by calibration.\n");
    return;
  }

  console.error(`Unknown frontier subcommand '${sub}'. Valid subcommands: init, next, log, status, dossier, tool, calibrate`);
  process.exit(2);
}
