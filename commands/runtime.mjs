/** `portify runtime` */
import path from "node:path";
import { readJsonSafe } from "../lib/schema.mjs";
import { scanSourceGameDir } from "../lib/probes.mjs";
import { loadRuntimeRegistry, matchEngineSetupGuide, matchRuntimeForDetection } from "../lib/runtime.mjs";
import { PORTIFY_ROOT, VERSION, overall, exitCodeForResult, writeReceipt, printSummary } from "./_shared.mjs";

/**
 * v2.0.0 Subcommand: `portify runtime <list|match>` — PortMaster-inspired version-pinned runtime matcher.
 */
export function cmdRuntime(args) {
  const sub = args._[1] || "list";
  const target = args.to || "android-arm64";
  if (sub === "setup") {
    const engine = String(args.engine || "").trim();
    if (!engine) {
      console.error("Usage: portify runtime setup --engine <name> [--version <exact-version>] [--to <target>] [--artifact source-project|packaged-pc]");
      process.exit(2);
    }
    const guide = matchEngineSetupGuide(PORTIFY_ROOT, engine);
    if (!guide) {
      console.error(`No official setup guide is registered for engine '${engine}'. Use 'portify runtime list' or add an audited engine profile.`);
      process.exit(2);
    }
    const artifact = args.artifact ? String(args.artifact) : null;
    if (artifact && !["source-project", "packaged-pc"].includes(artifact)) {
      console.error(`Unknown --artifact '${artifact}'. Valid values: source-project, packaged-pc`);
      process.exit(2);
    }
    const selectedTarget = args.to || "android-arm64";
    console.log(`\n=== ${guide.id} manual toolchain setup (${selectedTarget}) ===`);
    console.log("Status: guidance only; Portify will not download, install, activate, or accept a license.");
    console.log(`Official download: ${guide.official_download_url}`);
    if (guide.version_archive_url) console.log(`Version/archive page: ${guide.version_archive_url}`);
    if (guide.license_url) console.log(`License/terms: ${guide.license_url}`);
    if (args.version) console.log(`Requested version: ${String(args.version)}`);
    else console.log(`Version policy: ${guide.version_policy}`);
    const requirements = guide.target_requirements?.[selectedTarget];
    if (requirements) {
      console.log("Target requirements:");
      for (const requirement of requirements) console.log(`  - ${requirement}`);
    } else {
      console.log(`No target-specific installation recipe is registered for ${selectedTarget}; no runtime support is implied.`);
    }
    if (artifact && guide.artifact_routes?.[artifact]) {
      console.log(`\n${artifact} route: ${guide.artifact_routes[artifact]}`);
    } else if (guide.artifact_routes?.["packaged-pc"]) {
      console.log(`\nPackaged PC warning: ${guide.artifact_routes["packaged-pc"]}`);
    }
    console.log("\nInstall and accept any required license through the official vendor workflow, then run 'portify runtime match' or the engine-specific build checks. This command does not verify installation.\n");
    return;
  }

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
    const setupGuides = reg.setup_guides || [];
    if (setupGuides.length) {
      console.log("\nOfficial manual engine setup guides (not runtime-support claims):");
      for (const guide of setupGuides) console.log(`  - ${guide.id}`);
    }
    console.log("Use 'portify runtime setup --engine <name>' for vendor URLs and target-specific requirements.");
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

  console.error(`Unknown runtime subcommand '${sub}'. Use 'list', 'match', or 'setup'.`);
  process.exit(2);
}
