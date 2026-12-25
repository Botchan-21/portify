/** `portify runtime` */
import path from "node:path";
import { readJsonSafe } from "../lib/schema.mjs";
import { scanSourceGameDir } from "../lib/probes.mjs";
import { loadRuntimeRegistry, matchEngineSetupGuide, matchRuntimeForDetection, resolveEngineProfile } from "../lib/runtime.mjs";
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
      console.error("Usage: portify runtime setup --engine <name> [--engine-version <exact-version>] [--to <target>] [--artifact source-project|packaged-pc]");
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
    const requestedVersion = args["engine-version"] && args["engine-version"] !== true ? String(args["engine-version"])
      : typeof args.version === "string" ? args.version : null;
    if (requestedVersion) console.log(`Requested version: ${requestedVersion}`);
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
    const profiles = reg.engine_profiles || [];
    if (profiles.length) {
      console.log("\nEngine route profiles (source-vs-packaged verdicts, not runtime-support claims):");
      for (const profile of profiles) console.log(`  - ${profile.id} [${profile.maturity}/${profile.integration}]`);
    }
    console.log("Use 'portify runtime setup --engine <name>' for vendor URLs, or 'portify runtime profile --engine <id> --artifact source-project|packaged-pc' for a route verdict.");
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

  if (sub === "profile") {
    const engine = String(args.engine || "").trim();
    if (!engine) {
      console.error("Usage: portify runtime profile --engine <unity-mono|unity-il2cpp|unreal-4|unreal-5|gamemaker-yyc|unknown-pc> --artifact source-project|packaged-pc [--engine-version <exact-version>] [--to <target>] [--editor-path <path>] [--json]");
      process.exit(2);
    }
    const resolved = resolveEngineProfile(PORTIFY_ROOT, {
      engine,
      version: args["engine-version"] && args["engine-version"] !== true ? String(args["engine-version"])
        : typeof args.version === "string" ? args.version : null,
      artifact: args.artifact && args.artifact !== true ? String(args.artifact) : null,
      targetPlatform: args.to || "android-arm64",
      editorPath: args["editor-path"] && args["editor-path"] !== true ? String(args["editor-path"]) : null,
    });
    if (args.json) {
      console.log(JSON.stringify(resolved, null, 2));
    } else if (!resolved.profile_id) {
      console.error(resolved.reasons.join("; "));
    } else {
      console.log(`\n=== engine profile ${resolved.profile_id} (${resolved.artifact || "artifact unspecified"} -> ${resolved.target_platform}) ===`);
      console.log(`Route: ${resolved.route || "undecided"}  Verdict: ${resolved.verdict.toUpperCase()}  Maturity: ${resolved.maturity}/${resolved.integration}`);
      for (const reason of resolved.reasons) console.log(`  - ${reason}`);
      for (const item of resolved.missing) console.log(`  MISSING: ${item}`);
      console.log(`Editor discovery: ${resolved.editor_discovery.status} — ${resolved.editor_discovery.detail}`);
      if (resolved.official_setup_url) console.log(`Official setup: ${resolved.official_setup_url} (manual install only; Portify does not download or accept licenses)`);
      console.log(`Basis: ${resolved.maturity_basis}\n`);
    }
    process.exitCode = resolved.verdict === "conditional" ? 0
      : resolved.verdict === "blocked" || !resolved.profile_id ? 1 : 3;
    return;
  }

  console.error(`Unknown runtime subcommand '${sub}'. Use 'list', 'match', 'setup', or 'profile'.`);
  process.exit(2);
}
