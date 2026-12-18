/** `portify paths list` — list path families and modifiers from the registry. */
import { PORTIFY_ROOT } from "./_shared.mjs";
import {
  loadPathRegistry,
  validatePathRegistry,
  familyIds,
  modifierIds,
  pathCountPhrase,
} from "../lib/paths.mjs";

export function cmdPaths(args) {
  const sub = args._[1] || "list";
  if (sub !== "list") {
    console.error(`Unknown paths subcommand '${sub}'. Valid subcommands: list`);
    process.exit(2);
  }
  const registry = loadPathRegistry(PORTIFY_ROOT);
  const errors = validatePathRegistry(registry);
  if (errors.length > 0) {
    console.error(`Invalid path registry:\n  - ${errors.join("\n  - ")}`);
    process.exit(1);
  }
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
}
