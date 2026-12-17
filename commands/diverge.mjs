/** `portify diverge` */
import fs from "node:fs";
import path from "node:path";
import { findFirstDivergence } from "../lib/visual.mjs";
import { overall, exitCodeForResult, writeReceipt, printSummary } from "./_shared.mjs";

export function cmdDiverge(args) {
  const projectDir = path.resolve(args.project || ".");
  const refDir = args["ref-dir"] ? path.resolve(args["ref-dir"]) : null;
  const portDir = args["port-dir"] ? path.resolve(args["port-dir"]) : null;
  if (!refDir || !portDir || !fs.existsSync(refDir) || !fs.existsSync(portDir)) {
    console.error("Usage: portify diverge --project <dir> --ref-dir <ref_frames/> --port-dir <port_frames/> [--auto-crop-bars]");
    process.exit(2);
  }
  const div = findFirstDivergence(refDir, portDir, {
    autoCropBars: Boolean(args["auto-crop-bars"]),
    minMeanSsim: args["min-mean-ssim"] !== undefined ? Number(args["min-mean-ssim"]) : 0.85,
    minBlockSsim: args["min-block-ssim"] !== undefined ? Number(args["min-block-ssim"]) : 0.75,
  });
  const checks = [
    {
      id: "diverge.first-divergence",
      status: div.total_checkpoints === 0 ? "skip" : div.first_divergence ? "fail" : "pass",
      message:
        div.total_checkpoints === 0
          ? `No PNG checkpoints found in ${refDir}`
          : div.first_divergence
          ? `First divergence at '${div.first_divergence.checkpoint}' (${div.first_divergence.status}, mean_ssim=${div.first_divergence.mean_ssim})`
          : `All ${div.total_checkpoints} checkpoint(s) matched reference parity`,
    },
  ];
  const required = ["diverge.first-divergence"];
  const result = overall(required, checks);
  const { outPath, receipt } = writeReceipt(projectDir, "gate-diverge.json", {
    command: "diverge",
    lane: "parity",
    timestamp: new Date().toISOString(),
    first_divergence: div.first_divergence,
    comparisons: div.comparisons,
    result,
    passed: result === "PASSED",
    required_checks: required,
    checks,
    artifacts: [],
  });
  printSummary("diverge", receipt, outPath);
  process.exitCode = exitCodeForResult(result);
}
