#!/usr/bin/env node
/**
 * portify CLI (v3.12.0)
 * Deterministic, schema-validated gated game porting pipeline:
 *   init | doctor | runtime | validate | verify | shader-audit | cook | recipe | export-controls | visual | diverge | matrix | loc | patch-check | selftest | trace | pivot | re | report | paths | frontier | oracle | sandbox | verifier
 *
 * Exit codes:
 *   0 = PASSED
 *   1 = FAILED
 *   2 = CLI usage / invalid lane or target error
 *   3 = INCOMPLETE (required checks skipped, review required, or missing runtime input)
 */


import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, VERSION } from "../commands/_shared.mjs";
import { cmdInit } from "../commands/init.mjs";
import { cmdDoctor } from "../commands/doctor.mjs";
import { cmdValidate } from "../commands/validate.mjs";
import { cmdVerify } from "../commands/verify.mjs";
import { cmdTrace } from "../commands/trace.mjs";
import { cmdPivot } from "../commands/pivot.mjs";
import { cmdRe } from "../commands/re.mjs";
import { cmdReport } from "../commands/report.mjs";
import { cmdVisual } from "../commands/visual.mjs";
import { cmdDiverge } from "../commands/diverge.mjs";
import { cmdPatchCheck } from "../commands/patch-check.mjs";
import { cmdPatch } from "../commands/patch.mjs";
import { cmdLoc } from "../commands/loc.mjs";
import { cmdPublishCheck } from "../commands/publish-check.mjs";
import { cmdMatrix } from "../commands/matrix.mjs";
import { cmdSelftest } from "../commands/selftest.mjs";
import { cmdRuntime } from "../commands/runtime.mjs";
import { cmdShaderAudit } from "../commands/shader-audit.mjs";
import { cmdCook } from "../commands/cook.mjs";
import { cmdExportControls } from "../commands/export-controls.mjs";
import { cmdRecipe } from "../commands/recipe.mjs";
import { cmdPaths } from "../commands/paths.mjs";
import { cmdFrontier } from "../commands/frontier.mjs";
import { cmdOracle } from "../commands/oracle.mjs";
import { cmdSandbox } from "../commands/sandbox.mjs";
import { cmdVerifier } from "../commands/verifier.mjs";
import { cmdClaims } from "../commands/claims.mjs";
import { cmdPromote } from "../commands/promote.mjs";
import { cmdMemory } from "../commands/memory.mjs";
import { cmdBench } from "../commands/bench.mjs";
import { cmdMigrate } from "../commands/migrate.mjs";
import { cmdEvidence } from "../commands/evidence.mjs";
import { cmdTools } from "../commands/tools.mjs";
import { cmdTemplate } from "../commands/template.mjs";
import { cmdCheckpoint } from "../commands/checkpoint.mjs";

export { overall, parseArgs } from "../commands/_shared.mjs";
export { inspectExitInfo } from "../lib/adb.mjs";

const __filename = fileURLToPath(import.meta.url);

function printHelp() {
  console.log(`portify v${VERSION} — Gated Cross-Platform Game Porting CLI

Usage:
  portify init            --dir <ports/game-id> --id <game-id> [--from windows-x64] [--to android-arm64|android-armv7-legacy|windows-x64|linux-x64|linux-arm64|macos-arm64|web-wasm|ios-arm64] [--path static-recomp|decomp-reimpl|engine-runtime-swap|engine-rebuild|embedded-emulator|lazy-jit-hybrid|direct-isa-shim|hybrid-recomp-emu|compat-layer|managed-vm-relocation|oracle-guided-reimpl|guest-os-virtualization|remote-stream|pivot-delta] [--mode decoupled-shell|bundled-standalone] [--template rpgmv|godot4|godot3|mkxpz|gamemaker|fna|love2d|renpy|portmaster|recomp-byor] [--input-mode direct-touch|trackpad-cursor|hybrid|virtual-gamepad|gesture-only] [--localization translated|not-applicable|later] [--from-lang <lang> --to-lang <lang>] [--loc-reason "..."]
  portify doctor          --project <dir> [--source <game-dir-or-console-image>] [--bifrost-report <device-report.json>] [--tier tier-1gb-handheld|tier-2gb-entry|tier-4gb-mid|tier-8gb-flagship] [--bundle <file>]
  portify runtime         <list|match> [--project <dir>] [--source <game-dir>] [--to <target>] [--engine <name>]
  portify runtime setup   --engine <name> [--engine-version <exact-version>] [--to <target>] [--artifact source-project|packaged-pc] (official install guidance only; no download/install)
  portify runtime profile --engine <unity-mono|unity-il2cpp|unreal-4|unreal-5|gamemaker-yyc|unknown-pc> --artifact source-project|packaged-pc [--engine-version <exact-version>] [--editor-path <path>] [--json] (route verdict; exit 0 conditional, 1 blocked, 3 incomplete)
  portify validate        --project <dir>
  portify publish-check   --project <dir> [--dir <staging-dir>]  (shell-only staging check; never pushes)
  portify verify          --project <dir> [--lane headless|adb|avd|pc|parity] [--scenario <scenario.json>] [--scenario-assets <dir>] [--scenario-sha256 <hex>] [--expects-video] [--no-video --expectation-reason "..."] [--shell-dir <dir>] [--so-dir <dir>] [--apk <file.apk>] [--bin <exe>] [--package <pkg>] [--serial <id>] [--launch] [--torture] [--force-device] [--wait <sec>] [--health-log <file>] [--shot <img.png>] [--ref-shot <ref.png>] [--port-shot <port.png>] [--auto-crop-bars] [--out-diff <diff.png>] [--bifrost-report <device-report.json>] [--expect-gpu <gpu-name-substring>]
  portify shader-audit    --project <dir> [--dir <shader_dump_or_overrides>] [--no-glslang]
  portify cook            --project <dir> --source <game-assets-dir> [--out <cooked-dir>] [--profile tier-4gb-mid] [--dry-run]
  portify recipe          --project <dir> [--source <game-dir-or-image>] [--out <recipegame.json>] [--profile tier-4gb-mid] [--web-url <url>]
  portify export-controls --project <dir> --format gptokeyb2 [--out <portname.ini>]
  portify visual          --project <dir> --shot <img.png> [--prev-shot <img.png>] [--checkpoint <id>] [--expects-motion]
  portify diverge         --project <dir> --ref-dir <ref_frames/> --port-dir <port_frames/> [--auto-crop-bars]
  portify matrix          --project <dir> [--set <GATE=pass|fail|not_run|not_applicable>] [--reason "..."] [--device-class physical|avd|headless|unknown] [--signoff --reviewer "Name"]
  portify loc             <init|extract|verify> --project <dir> [--from ja] [--to en|id] [--engine rpgmv --source <game-dir>]
  portify patch-check     --project <dir> [--patches-dir patches]
  portify patch           create --apk <final.apk> --entries <dir> --out <bundle-dir> | apply --bundle <dir> --apk <final.apk> --out <patched.apk>
  portify selftest
  portify trace           --project <dir> [--serial <device-id> | --log <trace.log>] [--apk <file.apk>] [--approve]
  portify pivot           --project <dir> --to <target> [--record]
  portify re              <init|progress|check> --project <dir>
  portify report          --project <dir> [--out <dashboard.html>]
  portify paths           <list|rank> [--project <dir>] [--json]   (path families + modifiers from patterns/path-registry.json)
  portify frontier        <init|next|status|dossier> --project <dir> [--json] [--exhausted]
  portify frontier        log --project <dir> --blocker B-001 --level L0|L1|L2|L3|L4|L5 --hypothesis "..." --flips <assumption> --predicted "..." --oracle <check> [--new-fact "..."] [--tools a,b] [--minutes N] [--steps N]   (L3+ needs passed sandbox gate evidence)
  portify frontier        tool <register|list> --project <dir> [--name <tool>] [--file <path>]
  portify frontier        calibrate --project <dir> [--json]
  portify frontier        log --project <dir> --resolve <seq> --result confirmed|refuted|inconclusive --observed "..." [--lesson "..."]
  portify oracle          <add|lock|run|list> --project <dir> --id O-<name> [--kind command|file-contains|receipt-check|frame-diff|trace-diff] [--reference <path>] [--width N] [--height N] [--tolerance N] [--max-diff-ratio R] [--argv '["node","check.mjs"]'] [--file <path>] [--pattern <regex>] [--receipt <path>] [--check-id <id>] [--files a,b] [--hidden]
  portify claims          lint --project <dir> [--json] | lint --templates [--json]
  portify promote         candidates --project <dir> [--json]
  portify promote         apply --project <dir> --experiment <n> --to memory|pattern --approved-by <name>
  portify memory          <list|search> [--query "..."] [--path-family <family>] [--json]
  portify memory          add --path-family <family> --flips <assumption> --resolution "..." --project <id> --experiment <n> --approved-by <name>
  portify memory          retract --id <entry> --reason "..."
  portify memory          health [--stale-days N] [--json]
  portify bench           run [--json]
  portify migrate         --project <dir> [--check] [--json]
  portify evidence        <import|import-rea|verify|list|show> --project <dir> [--bundle <file>] [--artifact <path>] [--bundle-id <id>] [--require-signed] [--json]
  portify tools           <list|show|resolve|preflight|run> [--tool <id>] [--capability <id>] [--input <path>] [--output <path>] [--title-id <id>] [--context <ppc_context.h>] [--executable <path>] [--project <dir>] [--json]
  portify sandbox         <policy|audit|doctor|escape-test> --project <dir> [--json]
  portify sandbox         run --project <dir> --level L0|L1|L2 --argv '["node","experiment.mjs"]'   (L3+ locked until the sandbox gate passes)
  portify verifier        <init|status|rotate> --project <dir> [--key-dir <dir-outside-workspace>]
  portify verifier        run --project <dir> --id O-<name>   (signed oracle verdict)
  portify verifier        <sign-receipt|verify-receipt> --project <dir> --receipt receipts/<gate>.json
  portify verifier        checkpoint --project <dir>
  portify template        conformance --template rpgmv-webview [--project <dir>] [--lane headless|avd|adb] [--package <pkg>] [--force-device] [--import-receipt <file>]
  portify checkpoint      request --project <dir> --hypothesis "..." [--artifact <file>]  (local only; one frozen hash, one query)
  portify checkpoint      verify --project <dir> --id <checkpoint-id>
`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  // Bare `portify --version` prints the CLI version; with a subcommand,
  // --version belongs to that command (e.g. runtime setup/profile exact
  // engine version) and must not short-circuit it.
  if (args.version && !cmd) {
    console.log(VERSION);
    process.exit(0);
  }
  if (args.help || !cmd) {
    printHelp();
    process.exit(0);
  }

  switch (cmd) {
    case "init":
      await cmdInit(args);
      break;
    case "doctor":
      cmdDoctor(args);
      break;
    case "runtime":
      cmdRuntime(args);
      break;
    case "validate":
      cmdValidate(args);
      break;
    case "verify":
      cmdVerify(args);
      break;
    case "shader-audit":
      cmdShaderAudit(args);
      break;
    case "cook":
      cmdCook(args);
      break;
    case "recipe":
      cmdRecipe(args);
      break;
    case "paths":
      cmdPaths(args);
      break;
    case "frontier":
      cmdFrontier(args);
      break;
    case "oracle":
      cmdOracle(args);
      break;
    case "sandbox":
      cmdSandbox(args);
      break;
    case "verifier":
      cmdVerifier(args);
      break;
    case "claims":
      cmdClaims(args);
      break;
    case "promote":
      cmdPromote(args);
      break;
    case "memory":
      cmdMemory(args);
      break;
    case "bench":
      cmdBench(args);
      break;
    case "migrate":
      cmdMigrate(args);
      break;
    case "evidence":
      cmdEvidence(args);
      break;
    case "tools":
      cmdTools(args);
      break;
    case "export-controls":
      cmdExportControls(args);
      break;
    case "visual":
      cmdVisual(args);
      break;
    case "diverge":
      cmdDiverge(args);
      break;
    case "matrix":
      cmdMatrix(args);
      break;
    case "loc":
      cmdLoc(args);
      break;
    case "patch-check":
      cmdPatchCheck(args);
      break;
    case "patch":
      cmdPatch(args);
      break;
    case "selftest":
      cmdSelftest();
      break;
    case "trace":
      cmdTrace(args);
      break;
    case "pivot":
      cmdPivot(args);
      break;
    case "re":
      cmdRe(args);
      break;
    case "report":
      cmdReport(args);
      break;
    case "publish-check":
      cmdPublishCheck(args);
      break;
    case "template":
      cmdTemplate(args);
      break;
    case "checkpoint":
      cmdCheckpoint(args);
      break;
    default:
      printHelp();
      process.exit(2);
  }
}
