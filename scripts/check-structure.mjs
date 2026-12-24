#!/usr/bin/env node
/**
 * check-structure — ICM catalog drift gate (v3.11.1).
 *
 * The folder structure is the agent architecture: AGENTS.md routes,
 * CONTEXT.md files contract each working folder, references/CONTEXT.md
 * catalogs the playbook shelf, and map/ answers "what moves if I change X".
 * Catalogs drift unless a check holds them (llms.txt listed 13 of 27
 * playbooks before this gate existed), so this script fails when:
 *
 *   - a required catalog/contract file is missing;
 *   - AGENTS.md grows past 60 lines (routing file absorbing payload);
 *   - a playbook, command module, lib module, test file, schema, pattern
 *     registry, shell template, map card, or CLI command exists on disk but is not
 *     named in its catalog;
 *   - a relative Markdown link in the catalog/docs surface does not resolve;
 *   - the archived dead file RECOVERY-CT.md reappears at the root.
 *
 * Zero dependencies, Node 20+. Exit 0 = structure honest, 1 = drift found.
 * Scope note: links inside templates/ and examples/ are payload for
 * generated projects, not this repo's catalog, so they are not checked here.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const problems = [];

function read(rel) {
  const abs = path.join(ROOT, rel);
  return fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null;
}
function list(relDir, filter) {
  const abs = path.join(ROOT, relDir);
  if (!fs.existsSync(abs)) return [];
  return fs.readdirSync(abs, { withFileTypes: true })
    .filter(filter)
    .map((e) => e.name)
    .sort();
}
function listRecursive(relDir, suffix) {
  const abs = path.join(ROOT, relDir);
  if (!fs.existsSync(abs)) return [];
  const out = [];
  const walk = (dir, prefix) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), rel);
      else if (e.isFile() && e.name.endsWith(suffix)) out.push(rel);
    }
  };
  walk(abs, "");
  return out.sort();
}
function requireListed(catalogRel, entries, label) {
  const catalog = read(catalogRel);
  if (catalog === null) return; // missing catalog already reported
  for (const entry of entries) {
    if (!catalog.includes(entry)) {
      problems.push(`${label} ${entry} is not listed in ${catalogRel}`);
    }
  }
}

// 1. Required catalog / contract files.
const REQUIRED = [
  "AGENTS.md",
  "CONTEXT.md",
  "references/CONTEXT.md",
  "commands/CONTEXT.md",
  "lib/CONTEXT.md",
  "test/CONTEXT.md",
  "map/AGENTS.md",
  "map/CONTEXT.md",
  "map/objects/CONTEXT.md",
  "map/processes/CONTEXT.md",
  "map/effects/CONTEXT.md",
  "docs/history/recovery-ct-v3.0.0.md",
];
for (const rel of REQUIRED) {
  if (read(rel) === null) problems.push(`required catalog/contract missing: ${rel}`);
}
if (fs.existsSync(path.join(ROOT, "RECOVERY-CT.md"))) {
  problems.push("RECOVERY-CT.md is back at the root; it is archived at docs/history/recovery-ct-v3.0.0.md");
}

// 2. The entry file routes; it does not hold content.
const agents = read("AGENTS.md");
if (agents !== null) {
  const lines = agents.split("\n").length;
  if (lines > 60) problems.push(`AGENTS.md is ${lines} lines (limit 60): move payload to a shelf, leave a pointer`);
}

// 3. Every shelf item is named in its catalog.
const playbooks = list("references", (e) => e.isFile() && e.name.endsWith(".md") && e.name !== "CONTEXT.md");
requireListed("references/CONTEXT.md", playbooks, "playbook");
requireListed("llms.txt", playbooks.map((n) => `references/${n}`), "playbook");

const commandModules = listRecursive("commands", ".mjs");
requireListed("commands/CONTEXT.md", commandModules, "command module");

const libModules = listRecursive("lib", ".mjs");
requireListed("lib/CONTEXT.md", libModules, "lib module");

const contracts = [
  ...list("schemas", (e) => e.isFile() && e.name.endsWith(".json")).map((n) => `schemas/${n}`),
  ...list("patterns", (e) => e.isFile() && e.name.endsWith(".json")).map((n) => `patterns/${n}`),
];
requireListed("map/objects/contracts-and-registries.md", contracts, "contract/registry");

const shells = list("templates/shells", (e) => e.isDirectory());
requireListed("map/objects/shells-and-templates.md", shells, "shell template");

for (const shelf of ["objects", "processes"]) {
  const cards = list(`map/${shelf}`, (e) => e.isFile() && e.name.endsWith(".md") && e.name !== "CONTEXT.md");
  requireListed(`map/${shelf}/CONTEXT.md`, cards, `map ${shelf} card`);
}

const testFiles = list("test", (e) => e.isFile() && e.name.endsWith(".mjs"));
requireListed("test/CONTEXT.md", testFiles, "test file");

// 4. Every dispatched CLI command is named in llms.txt.
const bin = read("bin/portify.mjs") || "";
const llms = read("llms.txt") || "";
const dispatched = [...bin.matchAll(/case "([a-z][a-z0-9-]*)":/g)].map((m) => m[1]);
for (const cmd of new Set(dispatched)) {
  if (!new RegExp(`\\b${cmd}\\b`).test(llms)) {
    problems.push(`CLI command ${cmd} is dispatched in bin/portify.mjs but not listed in llms.txt`);
  }
}

// 5. Relative Markdown links in the catalog/docs surface resolve.
const linkSurface = [
  ...list(".", (e) => e.isFile() && e.name.endsWith(".md")),
  ...list("references", (e) => e.isFile() && e.name.endsWith(".md")).map((n) => `references/${n}`),
  ...list("docs", (e) => e.isFile() && e.name.endsWith(".md")).map((n) => `docs/${n}`),
  ...list("docs/history", (e) => e.isFile() && e.name.endsWith(".md")).map((n) => `docs/history/${n}`),
  ...["commands/CONTEXT.md", "lib/CONTEXT.md", "test/CONTEXT.md"],
];
for (const shelf of ["", "objects/", "processes/", "effects/"]) {
  for (const name of list(`map/${shelf}`.replace(/\/$/, ""), (e) => e.isFile() && e.name.endsWith(".md"))) {
    linkSurface.push(`map/${shelf}${name}`);
  }
}
for (const rel of [...new Set(linkSurface)]) {
  const text = read(rel);
  if (text === null) continue;
  for (const m of text.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    let target = m[1];
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("#")) continue;
    target = target.split("#")[0].split("?")[0];
    if (!target) continue;
    try { target = decodeURIComponent(target); } catch { /* keep raw */ }
    const abs = path.resolve(ROOT, path.dirname(rel), target);
    if (!fs.existsSync(abs)) problems.push(`${rel}: link target does not resolve: ${m[1]}`);
  }
}

if (problems.length > 0) {
  console.log(`check-structure: FAIL (${problems.length} problem${problems.length === 1 ? "" : "s"})`);
  for (const p of problems) console.log(`  - ${p}`);
  process.exit(1);
}
console.log(
  `check-structure: PASS (${playbooks.length} playbooks, ${commandModules.length} command modules, ` +
  `${libModules.length} lib modules, ${contracts.length} contracts/registries, ${shells.length} shells, ` +
  `${new Set(dispatched).size} CLI commands, ${testFiles.length} test files cataloged; catalog links resolve)`,
);
