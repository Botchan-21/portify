/** `portify cook` */
import path from "node:path";
import { cookDirectory } from "../templates/cooker/cook-manifest.mjs";
import { writeReceipt, printSummary } from "./_shared.mjs";

/**
 * v2.0.0 Subcommand: `portify cook` — deterministic atomic PC Asset Cooker with manifest hashing & LF normalization.
 */
export function cmdCook(args) {
  const projectDir = path.resolve(args.project || ".");
  const sourceDir = args.source ? path.resolve(args.source) : null;
  const outDir = args.out ? path.resolve(args.out) : path.join(projectDir, "cooked");
  const targetProfile = args.profile || "tier-4gb-mid";
  const dryRun = Boolean(args["dry-run"]);

  if (!sourceDir) {
    console.error("portify cook requires --source <game-assets-dir> [--out <cooked-dir>] [--profile tier-4gb-mid]");
    process.exit(2);
  }
  const { manifestPath, manifest } = cookDirectory({ sourceDir, outDir, targetProfile, dryRun });
  const checks = [
    {
      id: "cook.manifest",
      status: "pass",
      message: `${dryRun ? "[DRY-RUN] " : ""}Cooked ${manifest.stats.cooked} file(s), skipped ${manifest.stats.unchanged_skipped} unchanged, normalized ${manifest.stats.crlf_normalized} CRLF table(s) -> ${manifestPath}`,
    },
  ];
  const { outPath, receipt } = writeReceipt(projectDir, "gate-cook.json", {
    command: "cook",
    lane: "static",
    timestamp: new Date().toISOString(),
    result: "PASSED",
    passed: true,
    required_checks: ["cook.manifest"],
    cook_stats: manifest.stats,
    checks,
    artifacts: dryRun ? [] : [manifestPath],
  });
  printSummary("cook", receipt, outPath);
  process.exitCode = 0;
}
