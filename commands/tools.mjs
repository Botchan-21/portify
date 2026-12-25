/** `portify tools` — pinned registry discovery, resolution, preflight, run. */
import path from "node:path";
import { PORTIFY_ROOT, overall, writeReceipt } from "./_shared.mjs";
import { loadToolRegistry, validateToolRegistry, getTool, resolveToolCapability, preflightTool } from "../lib/tool-registry.mjs";
import { runAuditableTool } from "../lib/tool-runner.mjs";
import { runReaCapability } from "../lib/adapters/rea.mjs";
import { runN64Recomp } from "../lib/adapters/n64recomp.mjs";
import { runPs2Analyzer, runPs2Recomp } from "../lib/adapters/ps2recomp.mjs";
import { runDolRecomp } from "../lib/adapters/dolrecomp.mjs";
import { runXenonAnalyse, runXenonRecomp } from "../lib/adapters/xenonrecomp.mjs";
import { runGhidraHeadlessExport } from "../lib/adapters/ghidra.mjs";

function emit(args, payload, human) {
  if (args.json) console.log(JSON.stringify(payload, null, 2));
  else console.log(human);
}

function maybeReceipt(args, action, checks, required, summary) {
  if (!args.project) return null;
  const projectDir = path.resolve(String(args.project));
  const result = overall(required, checks);
  return writeReceipt(projectDir, `tools-${action}.json`, {
    command: "tools",
    lane: "static",
    timestamp: new Date().toISOString(),
    result,
    passed: result === "PASSED",
    required_checks: required,
    checks,
    artifacts: [],
    tool_summary: summary,
  }).receipt;
}

const TOOLS_FLAGS = new Set(["_", "json", "tool", "capability", "input", "output", "title-id", "context", "executable", "project", "provider", "require-signed"]);

export function cmdTools(args) {
  const action = args._[1];
  const unknownFlags = Object.keys(args).filter((key) => !TOOLS_FLAGS.has(key));
  if (unknownFlags.length) {
    console.error(`portify tools: unknown flag(s) ${unknownFlags.map((f) => `--${f}`).join(", ")} (refusing to silently ignore a possible typo)`);
    process.exitCode = 2;
    return;
  }
  if (!["list", "show", "resolve", "preflight", "run"].includes(action)) {
    console.error("Usage: portify tools <list|show|resolve|preflight|run> [--tool <id>] [--capability <id>] [--input <path>] [--output <path>] [--title-id <id>] [--context <ppc_context.h>] [--executable <path>] [--project <dir>] [--json]");
    process.exitCode = 2;
    return;
  }
  try {
    const registry = loadToolRegistry(PORTIFY_ROOT);
    const errors = validateToolRegistry(registry);
    if (errors.length) throw new Error(`tool registry is invalid: ${errors.join("; ")}`);
    if (action === "list") {
      const tools = registry.tools.map((t) => ({
        id: t.id, name: t.name, tier: t.tier, maturity: t.maturity, runnable: t.runnable,
        capabilities: t.capabilities, license: t.license, pin: t.pin,
      }));
      maybeReceipt(args, "list", [{ id: "tools.provenance", status: "pass", message: `${tools.length} registered tools` }], ["tools.provenance"], { tools });
      emit(args, { schema_version: registry.schema_version, registry_version: registry.registry_version, tools },
        tools.map((t) => `${t.id} ${t.tier}/${t.maturity} runnable=${t.runnable} ${t.capabilities.join(",")}`).join("\n"));
      process.exitCode = 0;
      return;
    }
    if (action === "show") {
      const tool = getTool(registry, String(args.tool || ""));
      if (!tool) throw new Error(`unknown tool ${args.tool || "(missing --tool)"}`);
      emit(args, tool, JSON.stringify(tool, null, 2));
      process.exitCode = 0;
      return;
    }
    if (action === "resolve") {
      const capability = String(args.capability || "");
      if (!capability) throw new Error("tools resolve requires --capability <id>");
      const resolved = resolveToolCapability(registry, capability, { toolId: args.tool ? String(args.tool) : null });
      const payload = { capability, tool: resolved.tool, command: resolved.command };
      maybeReceipt(args, "resolve", [{ id: "tools.provenance", status: "pass", message: `${capability} resolves to ${resolved.tool.id}` }], ["tools.provenance"], { capability, tool_id: resolved.tool.id });
      emit(args, payload, `${capability} -> ${resolved.tool.id}: ${resolved.command.argv.join(" ")}`);
      process.exitCode = 0;
      return;
    }
    const tool = getTool(registry, String(args.tool || ""));
    if (!tool) throw new Error(`unknown tool ${args.tool || "(missing --tool)"}`);
    const preflight = preflightTool(tool, {
      executable: args.executable && args.executable !== true ? String(args.executable) : null,
    });
    if (action === "preflight") {
      maybeReceipt(args, "preflight", preflight.checks, ["tools.health", "tools.provenance"], { tool_id: tool.id, ok: preflight.ok, reasons: preflight.reasons });
      emit(args, { ok: preflight.ok, tool_id: tool.id, executable: preflight.executable, checks: preflight.checks, reasons: preflight.reasons },
        preflight.ok ? `${tool.id} preflight passed` : `${tool.id} preflight failed: ${preflight.reasons.join("; ")}`);
      process.exitCode = preflight.ok ? 0 : 1;
      return;
    }
    if (action === "run") {
      const capability = String(args.capability || "");
      if (!capability) throw new Error("tools run requires --capability <id>");
      const resolved = resolveToolCapability(registry, capability, { toolId: tool.id });
      if (tool.id === "rea" && !args.input) {
        throw new Error("rea capabilities require --input <artifact>; the generic runner must not award T2 without the REA adapter and its catalog checks");
      }
      if (!preflight.ok) throw new Error(preflight.reasons.join("; "));
      const projectDir = args.project ? path.resolve(String(args.project)) : null;
      if (tool.id === "rea" && args.input) {
        const rea = runReaCapability({
          projectDir,
          capability,
          inputPath: path.resolve(String(args.input)),
          provider: args.provider && args.provider !== true ? String(args.provider) : null,
          executable: preflight.executable,
          requireSigned: Boolean(args["require-signed"]),
        });
        const checks = [
          { id: "tools.health", status: rea.ok ? "pass" : "fail", message: rea.ok ? `rea ${capability} completed` : rea.reasons.join("; ") },
          { id: "tools.provenance", status: rea.assessment.trust_level === "T2" ? "pass" : "warn", message: `REA evidence trust ${rea.assessment.trust_level}${rea.catalog_drift ? "; catalog drift" : ""}` },
        ];
        maybeReceipt(args, "run", checks, ["tools.health", "tools.provenance"], { tool_id: "rea", capability, run_id: rea.run?.run_id || null, trust_level: rea.assessment.trust_level, catalog_drift: rea.catalog_drift });
        emit(args, rea, `rea ${capability}: ${rea.ok ? "ok" : rea.reasons.join("; ")} (${rea.assessment.trust_level})`);
        process.exitCode = rea.ok ? 0 : 1;
        return;
      }
      if (tool.id === "n64recomp") {
        const recomp = runN64Recomp({
          configPath: args.input && args.input !== true ? String(args.input) : null,
          executable: preflight.executable,
          projectDir,
          requireSigned: Boolean(args["require-signed"]),
        });
        const checks = [
          { id: "tools.health", status: recomp.ok ? "pass" : "fail", message: recomp.ok ? "N64Recomp generated and validated C output" : recomp.reasons.join("; ") },
          { id: "tools.provenance", status: recomp.trust_level === "T2" ? "pass" : "warn", message: `N64Recomp run trust ${recomp.trust_level}${recomp.run_id ? `; run ${recomp.run_id}` : ""}` },
        ];
        maybeReceipt(args, "run", checks, ["tools.health", "tools.provenance"], {
          tool_id: "n64recomp",
          capability,
          run_id: recomp.run_id || null,
          trust_level: recomp.trust_level,
          output_inventory: recomp.output_inventory || null,
        });
        emit(args, recomp, `N64Recomp codegen: ${recomp.ok ? "ok" : recomp.reasons.join("; ")} (${recomp.trust_level}${recomp.run_id ? `, run ${recomp.run_id}` : ""})`);
        process.exitCode = recomp.ok ? 0 : 1;
        return;
      }
      if (tool.id === "ps2recomp") {
        const recomp = runPs2Recomp({
          configPath: args.input && args.input !== true ? String(args.input) : null,
          executable: preflight.executable,
          projectDir,
          requireSigned: Boolean(args["require-signed"]),
        });
        const checks = [
          { id: "tools.health", status: recomp.ok ? "pass" : "fail", message: recomp.ok ? "PS2Recomp generated and validated C++ output" : recomp.reasons.join("; ") },
          { id: "tools.provenance", status: recomp.trust_level === "T2" ? "pass" : "warn", message: `PS2Recomp run trust ${recomp.trust_level}${recomp.run_id ? `; run ${recomp.run_id}` : ""}` },
        ];
        maybeReceipt(args, "run", checks, ["tools.health", "tools.provenance"], {
          tool_id: "ps2recomp",
          capability,
          run_id: recomp.run_id || null,
          trust_level: recomp.trust_level,
          output_inventory: recomp.output_inventory || null,
        });
        emit(args, recomp, `PS2Recomp codegen: ${recomp.ok ? "ok" : recomp.reasons.join("; ")} (${recomp.trust_level}${recomp.run_id ? `, run ${recomp.run_id}` : ""})`);
        process.exitCode = recomp.ok ? 0 : 1;
        return;
      }
      if (tool.id === "ps2x-analyzer") {
        const analysis = runPs2Analyzer({
          inputPath: args.input && args.input !== true ? String(args.input) : null,
          outputPath: args.output && args.output !== true ? String(args.output) : null,
          executable: preflight.executable,
          projectDir,
          requireSigned: Boolean(args["require-signed"]),
        });
        const checks = [
          { id: "tools.health", status: analysis.ok ? "pass" : "fail", message: analysis.ok ? "PS2 analyzer wrote and hashed its TOML output" : analysis.reasons.join("; ") },
          { id: "tools.provenance", status: analysis.trust_level === "T2" ? "pass" : "warn", message: `PS2 analyzer run trust ${analysis.trust_level}${analysis.run_id ? `; run ${analysis.run_id}` : ""}` },
        ];
        maybeReceipt(args, "run", checks, ["tools.health", "tools.provenance"], {
          tool_id: "ps2x-analyzer",
          capability,
          run_id: analysis.run_id || null,
          trust_level: analysis.trust_level,
          output_inventory: analysis.output_inventory || null,
        });
        emit(args, analysis, `PS2 analyzer: ${analysis.ok ? "ok" : analysis.reasons.join("; ")} (${analysis.trust_level}${analysis.run_id ? `, run ${analysis.run_id}` : ""})`);
        process.exitCode = analysis.ok ? 0 : 1;
        return;
      }
      if (tool.id === "dolrecomp") {
        const recomp = runDolRecomp({
          capability,
          inputPath: args.input && args.input !== true ? String(args.input) : null,
          outputPath: args.output && args.output !== true ? String(args.output) : null,
          titleId: args["title-id"] && args["title-id"] !== true ? String(args["title-id"]) : null,
          executable: preflight.executable,
          projectDir,
          requireSigned: Boolean(args["require-signed"]),
        });
        const checks = [
          { id: "tools.health", status: recomp.ok ? "pass" : "fail", message: recomp.ok ? "DolRecomp generated and validated C output" : recomp.reasons.join("; ") },
          { id: "tools.provenance", status: recomp.trust_level === "T2" ? "pass" : "warn", message: `DolRecomp run trust ${recomp.trust_level}${recomp.run_id ? `; run ${recomp.run_id}` : ""}` },
        ];
        maybeReceipt(args, "run", checks, ["tools.health", "tools.provenance"], {
          tool_id: "dolrecomp",
          capability,
          run_id: recomp.run_id || null,
          trust_level: recomp.trust_level,
          output_inventory: recomp.output_inventory || null,
        });
        emit(args, recomp, `DolRecomp ${capability}: ${recomp.ok ? "ok" : recomp.reasons.join("; ")} (${recomp.trust_level}${recomp.run_id ? `, run ${recomp.run_id}` : ""})`);
        process.exitCode = recomp.ok ? 0 : 1;
        return;
      }
      if (tool.id === "xenonrecomp" || tool.id === "ghidra") {
        const common = {
          executable: preflight.executable,
          projectDir,
          requireSigned: Boolean(args["require-signed"]),
        };
        const result = tool.id === "ghidra"
          ? runGhidraHeadlessExport({
              inputPath: args.input && args.input !== true ? String(args.input) : null,
              outputPath: args.output && args.output !== true ? String(args.output) : null,
              ...common,
            })
          : capability === "xbox360-jump-table-analyse"
            ? runXenonAnalyse({
                inputPath: args.input && args.input !== true ? String(args.input) : null,
                outputPath: args.output && args.output !== true ? String(args.output) : null,
                ...common,
              })
            : runXenonRecomp({
                configPath: args.input && args.input !== true ? String(args.input) : null,
                contextHeaderPath: args.context && args.context !== true ? String(args.context) : null,
                ...common,
              });
        const checks = [
          { id: "tools.health", status: result.ok ? "pass" : "fail", message: result.ok ? `${tool.id} ${capability} completed and output validated` : (result.reasons || []).join("; ") },
          { id: "tools.provenance", status: result.trust_level === "T2" ? "pass" : "warn", message: `${tool.id} run trust ${result.trust_level}${result.run_id ? `; run ${result.run_id}` : ""}` },
        ];
        maybeReceipt(args, "run", checks, ["tools.health", "tools.provenance"], {
          tool_id: tool.id, capability, run_id: result.run_id || null,
          trust_level: result.trust_level, output_inventory: result.output_inventory || null,
        });
        emit(args, result, `${tool.id} ${capability}: ${result.ok ? "ok" : (result.reasons || []).join("; ")} (${result.trust_level}${result.run_id ? `, run ${result.run_id}` : ""})`);
        process.exitCode = result.ok ? 0 : 1;
        return;
      }
      const run = runAuditableTool({
        descriptor: resolved.tool,
        capability,
        executable: preflight.executable,
        inputPath: args.input && args.input !== true ? path.resolve(String(args.input)) : null,
        provider: args.provider && args.provider !== true ? String(args.provider) : null,
        projectDir,
        requireSigned: Boolean(args["require-signed"]),
        expectJson: resolved.command.argv.includes("--json"),
        // No adapter branch = no output contract = T1 ceiling. A tool that
        // gains a capability without a dispatch branch must not silently
        // inherit T2 from the generic runner.
        trustCeiling: "T1",
      });
      const checks = [
        { id: "tools.health", status: run.ok ? "pass" : "fail", message: run.ok ? `${tool.id} ${capability} completed` : run.failure.message },
        { id: "tools.provenance", status: run.trust_level === "T2" ? "pass" : "warn", message: `tool-run ${run.run_id} trust ${run.trust_level}` },
      ];
      maybeReceipt(args, "run", checks, ["tools.health", "tools.provenance"], { tool_id: tool.id, capability, run_id: run.run_id, trust_level: run.trust_level });
      emit(args, { ok: run.ok, trust_level: run.trust_level, run: run.run, parsed_output: run.parsed_output },
        `${tool.id} ${capability}: ${run.ok ? "ok" : run.failure.message} (${run.trust_level}, run ${run.run_id})`);
      process.exitCode = run.ok ? 0 : 1;
    }
  } catch (err) {
    if (args.json) console.log(JSON.stringify({ ok: false, error: err.message }, null, 2));
    else console.error(`portify tools ${action} failed: ${err.message}`);
    process.exitCode = 1;
  }
}
