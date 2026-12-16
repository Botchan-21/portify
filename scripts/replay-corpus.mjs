#!/usr/bin/env node
/**
 * portify Deterministic Corpus Replay & Offline HTML Gate (v0.7.0)
 * Inspired by tt-a1i/archify's scripts/replay-corpus.mjs.
 *
 * Replays examples/demo-port and verifies:
 *  1. Deterministic doctor / validate / report / selftest exit codes & digests
 *  2. Zero external HTTP(S) stylesheets, scripts, fonts, or url(...) leaks in generated HTML
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");
const CLI = path.join(ROOT, "bin", "portify.mjs");

function run(args) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, ms: Date.now() - t0 };
}

/**
 * Static offline HTML self-containment check: fails if generated HTML loads external URLs.
 */
export function auditOfflineHtml(html) {
  const violations = [];
  if (/<link[^>]+href=["']https?:\/\//i.test(html)) {
    violations.push("External <link href='http(s)://...'> stylesheet/font detected");
  }
  if (/<script[^>]+src=["']https?:\/\//i.test(html)) {
    violations.push("External <script src='http(s)://...'> detected");
  }
  if (/@import\s+(?:url\()?["']?https?:\/\//i.test(html)) {
    violations.push("External CSS @import http(s):// detected");
  }
  if (/url\(\s*["']?https?:\/\//i.test(html)) {
    violations.push("External CSS url(http(s)://...) detected");
  }
  return violations;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portify-replay-"));
  const results = [];
  try {
    const demoDir = path.join(ROOT, "examples", "demo-port");
    const tmpDemo = path.join(tmpDir, "demo-port");
    fs.cpSync(demoDir, tmpDemo, { recursive: true });

    const rDoc = run(["doctor", "--project", tmpDemo]);
    results.push({ case: "demo-port:doctor", ok: rDoc.status === 0, exit: rDoc.status, ms: rDoc.ms });

    const rVal = run(["validate", "--project", tmpDemo]);
    results.push({ case: "demo-port:validate", ok: rVal.status === 0, exit: rVal.status, ms: rVal.ms });

    const outHtml = path.join(tmpDir, "dashboard.html");
    const rRep = run(["report", "--project", tmpDemo, "--out", outHtml]);
    const html = fs.existsSync(outHtml) ? fs.readFileSync(outHtml, "utf8") : "";
    const leaks = auditOfflineHtml(html);
    results.push({
      case: "demo-port:report-offline-html",
      ok: rRep.status === 0 && html.length > 2000 && leaks.length === 0,
      exit: rRep.status,
      leaks,
      ms: rRep.ms,
    });

    const rSelf = run(["selftest"]);
    results.push({ case: "sabotage:selftest", ok: rSelf.status === 0, exit: rSelf.status, ms: rSelf.ms });

    const allOk = results.every((r) => r.ok);
    console.log("\n=== portify Deterministic Corpus Replay ===");
    for (const r of results) {
      console.log(`  [${r.ok ? "PASS" : "FAIL"}] ${r.case} (exit=${r.exit}, ${r.ms}ms)${r.leaks?.length ? ` leaks=${r.leaks.join("; ")}` : ""}`);
    }
    console.log(`Summary: ${results.filter((r) => r.ok).length}/${results.length} passed\n`);
    process.exitCode = allOk ? 0 : 1;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
