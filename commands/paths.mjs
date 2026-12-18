/** `portify paths list|rank` — registry view and living-path ranking. */
import fs from "node:fs";
import path from "node:path";
import { PORTIFY_ROOT } from "./_shared.mjs";
import {
  loadPathRegistry,
  validatePathRegistry,
  familyIds,
  modifierIds,
  pathCountPhrase,
} from "../lib/paths.mjs";
import { rankPaths } from "../lib/frontier.mjs";

function readJsonIfExists(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export function cmdPaths(args) {
  const sub = args._[1] || "list";
  const registry = loadPathRegistry(PORTIFY_ROOT);
  const errors = validatePathRegistry(registry);
  if (errors.length > 0) {
    console.error(`Invalid path registry:\n  - ${errors.join("\n  - ")}`);
    process.exit(1);
  }

  if (sub === "list") {
    if (args.json) {
      console.log(JSON.stringify(registry, null, 2));
      return;
    }
    console.log(`\n=== portify paths (${pathCountPhrase(registry)}) ===`);
    console.log(`Registry: patterns/path-registry.json (registry_version ${registry.registry_version})`);
    for (const entry of registry.paths) {
      console.log(
        `  ${entry.id.padEnd(26)} ${entry.kind.padEnd(9)} ${entry.maturity.padEnd(13)} ${entry.title}`
      );
    }
    console.log(
      `\nFamilies: ${familyIds(registry).join(", ")}\nModifiers: ${modifierIds(registry).join(", ")}\n`
    );
    return;
  }

  if (sub === "rank") {
    const projectDir = path.resolve(args.project || ".");
    const plan = readJsonIfExists(path.join(projectDir, "port-plan.json"));
    const profile = readJsonIfExists(path.join(projectDir, "port-profile.json"));
    const doctorReceipt = readJsonIfExists(path.join(projectDir, "receipts", "gate-doctor.json"));
    const blockers = doctorReceipt?.blockers || [];
    const ranked = rankPaths(registry, {
      sourcePlatform: args.from || plan?.source_platform || "",
      targetPlatform: args.to || plan?.target_platform || "android-arm64",
      codeOrigin: profile?.game?.code_origin || "binary_only",
      selectedPath: plan?.selected_path || null,
      blockerSignatures: blockers.map((b) => b.signature),
    });
    if (args.json) {
      console.log(
        JSON.stringify(
          {
            project: projectDir,
            feasibility: doctorReceipt?.feasibility || null,
            blockers,
            ranked_paths: ranked,
          },
          null,
          2
        )
      );
      return;
    }
    console.log(`\n=== portify paths rank (${pathCountPhrase(registry)}) ===`);
    if (doctorReceipt?.feasibility) {
      console.log(`Doctor feasibility: ${String(doctorReceipt.feasibility).toUpperCase()}`);
    }
    for (const entry of ranked) {
      const state = entry.alive ? "alive " : `closed (${entry.blocked_by.join(", ")})`;
      console.log(
        `  ${String(entry.score).padStart(4)}  ${entry.path.padEnd(26)} ${entry.maturity.padEnd(13)} ${state} — ${entry.reasons.join("; ")}`
      );
    }
    console.log("");
    return;
  }

  console.error(`Unknown paths subcommand '${sub}'. Valid subcommands: list, rank`);
  process.exit(2);
}
