/** `portify memory` — split from commands/oracle.mjs in v3.11.1 Phase C; behavior unchanged. */
import path from "node:path";
import { addMemoryEntry, loadMemoryEntries, searchMemory, retractMemoryEntry, memoryDir, memoryHealth } from "../lib/memory.mjs";
import { failWithErrors } from "./_shared.mjs";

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
    if (!result.ok) failWithErrors(result.errors);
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
    if (!result.ok) failWithErrors(result.errors);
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
