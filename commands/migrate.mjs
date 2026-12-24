/** `portify migrate` — split from commands/oracle.mjs in v3.11.1 Phase C; behavior unchanged. */
import path from "node:path";
import { inspectArtifacts, migrateArtifacts } from "../lib/migrate.mjs";
import { failWithErrors } from "./_shared.mjs";

export function cmdMigrate(args) {
  const projectDir = path.resolve(args.project || ".");
  if (args.check) {
    const inspected = inspectArtifacts(projectDir);
    if (args.json) console.log(JSON.stringify(inspected, null, 2));
    else for (const a of inspected) console.log(`  ${a.file}: ${a.status} (schema ${a.schema_version || "none"})`);
    process.exitCode = inspected.some((a) => a.status === "newer-than-cli" || a.status === "unreadable") ? 1 : 0;
    return;
  }
  const result = migrateArtifacts(projectDir);
  if (!result.ok) failWithErrors(result.errors);
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (result.migrated.length === 0) console.log("All artifacts already at current schema.");
  for (const m of result.migrated) console.log(`Migrated ${m.file}: ${m.from || "unversioned"} -> ${m.to}`);
}
