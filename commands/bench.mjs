/** `portify bench` — split from commands/oracle.mjs in v3.11.1 Phase C; behavior unchanged. */
import { runBench } from "../lib/bench.mjs";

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
