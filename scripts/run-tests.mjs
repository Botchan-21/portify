/**
 * Portable test runner: `node --test test/*.test.mjs` breaks under cmd.exe
 * (no glob expansion) and the directory form differs across Node versions.
 * Spawn the suite files explicitly, stream output, and surface failing test names
 * as GitHub Actions annotations so CI failures are diagnosable from the
 * check-run page without log access.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Discover every test/*.test.mjs (suite split by domain in v3.11.1 Phase C);
// explicit file list, no shell glob, so cmd.exe behaves like POSIX shells.
const testFiles = fs.readdirSync(path.join(root, "test"))
  .filter((name) => name.endsWith(".test.mjs"))
  .sort()
  .map((name) => path.join(root, "test", name));
if (testFiles.length === 0) {
  console.error("run-tests: no test/*.test.mjs files found");
  process.exit(1);
}
const child = spawn(process.execPath, ["--test", ...testFiles], {
  cwd: root,
  stdio: ["inherit", "pipe", "pipe"],
});

let output = "";
child.stdout.on("data", (chunk) => {
  output += chunk;
  process.stdout.write(chunk);
});
child.stderr.on("data", (chunk) => {
  output += chunk;
  process.stderr.write(chunk);
});

child.on("close", (status) => {
  if (status !== 0 && process.env.GITHUB_ACTIONS) {
    const lines = output.split(/\r?\n/);
    const failing = [];
    lines.forEach((line, index) => {
      if (/^not ok/.test(line.trim())) {
        const detail = lines
          .slice(index + 1, index + 14)
          .filter((l) => /(error|code|expected|actual|operator|stack)/i.test(l))
          .map((l) => l.trim())
          .join(" ");
        failing.push(`${line.trim()} :: ${detail}`.slice(0, 900));
      }
    });
    failing.splice(20);
    for (const line of failing) {
      console.log(`::error title=Failing test::${line.trim()}`);
    }
    if (failing.length === 0) {
      const tail = output.trim().split(/\r?\n/).slice(-5).join(" | ");
      console.log(`::error title=Test suite failed::${tail}`);
    }
  }
  process.exit(status ?? 1);
});
