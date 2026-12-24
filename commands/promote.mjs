/** `portify promote` — split from commands/oracle.mjs in v3.11.1 Phase C; behavior unchanged. */
import path from "node:path";
import { promotionCandidates, applyPromotion } from "../lib/promote.mjs";
import { failWithErrors } from "./_shared.mjs";

export function cmdPromote(args) {
  const sub = args._[1] || "candidates";
  const projectDir = path.resolve(args.project || ".");
  if (sub === "apply") {
    const result = applyPromotion(projectDir, {
      experimentSeq: args.experiment !== undefined ? Number(args.experiment) : null,
      to: args.to || "memory",
      approvedBy: args["approved-by"] || null,
    });
    if (!result.ok) failWithErrors(result.errors);
    console.log(result.destination === "memory"
      ? `Promoted experiment ${args.experiment} to cross-port memory (entry ${result.entry.id}, approved by ${args["approved-by"]}).`
      : `Promoted experiment ${args.experiment} as pattern proposal in ${result.file} (approved by ${args["approved-by"]}); review it via the normal PR flow.`);
    return;
  }
  if (sub !== "candidates") {
    console.error(`Unknown promote subcommand '${sub}'. Valid subcommands: candidates, apply`);
    process.exit(2);
  }
  const { candidates, ineligible } = promotionCandidates(projectDir);
  if (args.json) {
    console.log(JSON.stringify({ candidates, ineligible }, null, 2));
    return;
  }
  console.log(`\n=== portify promote candidates ===`);
  if (candidates.length === 0) console.log("  (no eligible candidates)");
  for (const c of candidates) {
    console.log(`  #${c.experiment_seq} [${c.level}] ${c.blocker} flips ${c.assumption_flipped}: ${c.hypothesis}`);
    console.log(`    oracle ${c.oracle}${c.signed ? " (signed verdict)" : ""}, path ${c.path_family || "unknown"}, hash ${c.promotion_hash.slice(0, 16)}...`);
  }
  if (ineligible.length > 0) {
    console.log(`  Ineligible:`);
    for (const item of ineligible) {
      console.log(`  #${item.experiment_seq} ${item.result}: ${item.reason}`);
    }
  }
  console.log("");
}
