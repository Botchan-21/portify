/** `portify runtime` */
import path from "node:path";
import { readJsonSafe } from "../lib/schema.mjs";
import { scanSourceGameDir } from "../lib/probes.mjs";
import { loadRuntimeRegistry, matchRuntimeForDetection } from "../lib/runtime.mjs";
import { PORTIFY_ROOT, VERSION, overall, exitCodeForResult, writeReceipt, printSummary } from "./_shared.mjs";

/**
 * v2.0.0 Subcommand: `portify runtime <list|match>` — PortMaster-inspired version-pinned runtime matcher.
 */
export function cmdRuntime(args) {
  const sub = args._[1] || "list";
  const target = args.to || "android-arm64";
  if (sub === "list") {
    const reg = loadRuntimeRegistry(PORTIFY_ROOT);
    console.log(`\n=== portify runtime registry (v${VERSION}, target=${target}) ===`);
    for (const rt of reg.runtimes || []) {
      const tSpec = rt.targets?.[target];
      console.log(
        `  - ${rt.id.padEnd(20)} [${rt.scripting_abi}] -> ${
          tSpec ? `${tSpec.shell_template} (${tSpec.runtime_name})` : `no exact ${target} mapping`
        }`
      );
    }
    console.log("");
    return;
  }

  if (sub === "match") {
    const projectDir = path.resolve(args.project || ".");
    const planRes = readJsonSafe(path.join(projectDir, "port-plan.json"));
    const effTarget = args.to || planRes.data?.target_platform || "android-arm64";
    let engines = args.engine ? [String(args.engine)] : [];
    let hasGodotMono = Boolean(args.mono);
    let gmMode = args["gm-mode"] || null;

    if (args.source) {
      const scanRes = scanSourceGameDir(path.resolve(args.source));
      if (scanRes.meta) {
        engines = scanRes.meta.engines;
        hasGodotMono = scanRes.meta.hasGodotMono;
        gmMode = scanRes.meta.gmMode;
      }
    }

    const matches = matchRuntimeForDetection(PORTIFY_ROOT, {
      engines,
      targetPlatform: effTarget,
      hasGodotMono,
      gmMode,
    });
    const checks = [
      {
        id: "runtime.match",
        status: matches.length > 0 ? "pass" : "warn",
        message:
          matches.length > 0
            ? `Matched ${matches.length} runtime(s) for ${effTarget}: ${matches.map((m) => `${m.runtime_id} -> ${m.shell_template}`).join(", ")}`
            : `No exact runtime-registry match for engines=[${engines.join(", ") || "none"}] on ${effTarget}`,
      },
    ];
    const result = overall(["runtime.match"], checks);
    const { outPath, receipt } = writeReceipt(projectDir, "gate-runtime.json", {
      command: "runtime",
      lane: "static",
      timestamp: new Date().toISOString(),
      result,
      passed: result === "PASSED",
      required_checks: ["runtime.match"],
      runtime_matches: matches,
      checks,
      artifacts: [],
    });
    printSummary("runtime match", receipt, outPath);
    process.exitCode = exitCodeForResult(result);
    return;
  }

  console.error(`Unknown runtime subcommand '${sub}'. Use 'list' or 'match'.`);
  process.exit(2);
}
