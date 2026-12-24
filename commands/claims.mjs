/** `portify claims` — split from commands/oracle.mjs in v3.11.1 Phase C; behavior unchanged. */
import path from "node:path";
import { PORTIFY_ROOT } from "./_shared.mjs";
import { lintClaims, lintTemplateClaims } from "../lib/claims.mjs";

export function cmdClaims(args) {
  const sub = args._[1] || "lint";
  const projectDir = path.resolve(args.project || ".");
  if (sub !== "lint") {
    console.error(`Unknown claims subcommand '${sub}'. Valid subcommands: lint`);
    process.exit(2);
  }
  const { findings, support } = args.templates
    ? { findings: lintTemplateClaims(PORTIFY_ROOT), support: { verify_result: null, human_signoff: false } }
    : lintClaims(projectDir);
  if (args.json) {
    console.log(JSON.stringify({ findings, support }, null, 2));
  } else if (findings.length === 0) {
    console.log(`Claims lint clean. gate-verify=${support.verify_result || "no receipt"}, human_signoff=${support.human_signoff ? "present" : "absent"}.`);
  } else {
    console.log(`\n=== portify claims lint: ${findings.length} unsupported claim(s) ===`);
    for (const finding of findings) {
      console.log(`  ${finding.file}:${finding.line} [${finding.claim}] ${finding.text}`);
      console.log(`    ${finding.reason}`);
    }
    console.log("");
  }
  process.exitCode = findings.length === 0 ? 0 : 1;
}
