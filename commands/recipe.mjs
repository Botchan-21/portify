/** `portify recipe` */
import fs from "node:fs";
import path from "node:path";
import { loadSchema, validateAgainstJsonSchema, validateProjectContracts } from "../lib/schema.mjs";
import { scanSourceGameDir } from "../lib/probes.mjs";
import { generateRecipeGame } from "../lib/recipe.mjs";
import { PORTIFY_ROOT, VERSION, overall, exitCodeForResult, writeReceipt, printSummary } from "./_shared.mjs";

/**
 * v2.1.0 Subcommand: `portify recipe` — generate & validate `recipegame.json` for `portify-pack` web converter.
 */
export function cmdRecipe(args) {
  const projectDir = path.resolve(args.project || ".");
  const { checks, plan, profile } = validateProjectContracts(PORTIFY_ROOT, projectDir);
  if (!plan) {
    console.error("Cannot generate recipegame.json without a valid port-plan.json");
    process.exit(1);
  }
  const sourceScan = args.source ? scanSourceGameDir(path.resolve(args.source)) : null;
  const targetProfile = args.profile || "tier-4gb-mid";
  const webUrl = args["web-url"] || "https://botchan-21.github.io/portify-pack/";
  const recipe = generateRecipeGame({
    plan,
    profile,
    sourceScan,
    portifyVersion: VERSION,
    targetProfile,
    webConverterUrl: webUrl,
  });
  const outFile = args.out ? path.resolve(args.out) : path.join(projectDir, "recipegame.json");
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(recipe, null, 2) + "\n", "utf8");

  const recipeSchema = loadSchema(PORTIFY_ROOT, "recipegame.schema.json");
  const recipeErrors = validateAgainstJsonSchema(recipe, recipeSchema);
  const recipeCheck =
    recipeErrors.length === 0
      ? {
          id: "schema.recipegame",
          status: "pass",
          message: `recipegame.json valid -> ${outFile}`,
        }
      : {
          id: "schema.recipegame",
          status: "fail",
          message: `recipegame.json schema validation failed: ${recipeErrors.slice(0, 3).join("; ")}`,
        };
  const outChecks = [
    ...checks.filter((c) => c.id === "schema.port-plan"),
    recipeCheck,
  ];
  const req = ["schema.port-plan", "schema.recipegame"];
  const result = overall(req, outChecks);
  const { outPath, receipt } = writeReceipt(projectDir, "gate-recipe.json", {
    command: "recipe",
    lane: "static",
    timestamp: new Date().toISOString(),
    result,
    passed: result === "PASSED",
    required_checks: req,
    checks: outChecks,
    artifacts: [outFile],
  });
  printSummary("recipe", receipt, outPath);
  console.log(`Web Converter : ${webUrl}`);
  console.log(`Deep-Link     : ${webUrl}?recipe=<raw-url-to-recipegame.json>\n`);
  process.exitCode = exitCodeForResult(result);
}
