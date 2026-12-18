#!/usr/bin/env node
/**
 * Regenerate the path-registry table embedded in references/paths.md from
 * patterns/path-registry.json (the single source of truth for path ids).
 *
 * Usage:
 *   node scripts/generate-path-docs.mjs           # rewrite the generated table
 *   node scripts/generate-path-docs.mjs --check   # exit 1 if the table is stale
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  loadPathRegistry,
  validatePathRegistry,
  renderGeneratedPathTable,
  GENERATED_BEGIN,
  GENERATED_END,
} from "../lib/paths.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const docPath = path.join(root, "references", "paths.md");
const checkOnly = process.argv.includes("--check");

const registry = loadPathRegistry(root);
const errors = validatePathRegistry(registry);
if (errors.length > 0) {
  console.error(`Invalid path registry:\n  - ${errors.join("\n  - ")}`);
  process.exit(1);
}

const table = renderGeneratedPathTable(registry);
const current = fs.readFileSync(docPath, "utf8");
const begin = current.indexOf(GENERATED_BEGIN);
const end = current.indexOf(GENERATED_END);

let next;
if (begin !== -1 && end !== -1 && end > begin) {
  next = current.slice(0, begin) + table + current.slice(end + GENERATED_END.length);
} else {
  next = current.replace(/\s*$/, "\n\n") + table + "\n";
}

if (next === current) {
  console.log("references/paths.md generated table is up to date.");
  process.exit(0);
}
if (checkOnly) {
  console.error("references/paths.md generated table is stale; run node scripts/generate-path-docs.mjs");
  process.exit(1);
}
fs.writeFileSync(docPath, next, "utf8");
console.log("references/paths.md generated table regenerated from patterns/path-registry.json.");
