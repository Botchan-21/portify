/** `portify export-controls` */
import fs from "node:fs";
import path from "node:path";
import { readJsonSafe } from "../lib/schema.mjs";
import { compileControlsToGptokeyb2 } from "../lib/tooling.mjs";
import { writeReceipt, printSummary } from "./_shared.mjs";

/**
 * v2.0.0 Subcommand: `portify export-controls` — compile `controls.json` -> LF-only `gptokeyb2` `.ini` FSM.
 */
export function cmdExportControls(args) {
  const projectDir = path.resolve(args.project || ".");
  const format = String(args.format || "gptokeyb2").toLowerCase();
  if (format !== "gptokeyb2") {
    console.error(`Unsupported --format '${format}'. Supported: gptokeyb2`);
    process.exit(2);
  }
  const controlsRes = readJsonSafe(path.join(projectDir, "controls.json"));
  if (!controlsRes.ok) {
    console.error(controlsRes.error);
    process.exit(1);
  }
  const iniContent = compileControlsToGptokeyb2(controlsRes.data);
  const outFile = args.out ? path.resolve(args.out) : path.join(projectDir, "controls.gptokeyb2.ini");
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, iniContent, "utf8");

  const checks = [
    {
      id: "controls.export-gptokeyb2",
      status: "pass",
      message: `Compiled controls.json -> LF-only gptokeyb2 INI (${Object.keys(controlsRes.data.states || {}).length} states) at ${outFile}`,
    },
  ];
  const { outPath, receipt } = writeReceipt(projectDir, "gate-export-controls.json", {
    command: "export-controls",
    lane: "static",
    timestamp: new Date().toISOString(),
    result: "PASSED",
    passed: true,
    required_checks: ["controls.export-gptokeyb2"],
    checks,
    artifacts: [outFile],
  });
  printSummary("export-controls", receipt, outPath);
  process.exitCode = 0;
}
