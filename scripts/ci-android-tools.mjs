#!/usr/bin/env node
/**
 * CI Android cmdline-tools proof (v3.11.0): adb, apksigner, aapt2 and
 * zipalign must resolve through the same resolveTool() the CLI uses, and
 * each must actually run. This proves tool resolution on the runner; it
 * does NOT prove any device/AVD conformance (that stays UNMEASURED).
 */
import { spawnSync } from "node:child_process";
import { resolveTool } from "../commands/_shared.mjs";

// zipalign has no version flag; bare invocation prints usage (exit != 0
// on some builds) which still proves the binary executes.
const probes = {
  adb: { argv: ["version"], requireZeroExit: true },
  apksigner: { argv: ["version"], requireZeroExit: true },
  aapt2: { argv: ["version"], requireZeroExit: true },
  zipalign: { argv: [], requireZeroExit: false },
};

let failed = false;
for (const [tool, probe] of Object.entries(probes)) {
  const resolved = resolveTool(tool);
  if (!resolved) {
    console.error(`FAIL ${tool}: resolveTool() found nothing (ANDROID_HOME=${process.env.ANDROID_HOME || "unset"})`);
    failed = true;
    continue;
  }
  // Windows apksigner resolves to a .bat shim, which needs a shell.
  const res = spawnSync(resolved, probe.argv, {
    encoding: "utf8",
    timeout: 30000,
    shell: /\.(bat|cmd)$/i.test(resolved),
  });
  const out = `${res.stdout || ""}${res.stderr || ""}`.trim();
  const firstLine = out.split(/\r?\n/).find(Boolean) || "(no output)";
  if (res.error || !out || /not found|no such file|cannot execute/i.test(out)) {
    console.error(`FAIL ${tool}: ${resolved} did not run cleanly (${res.error?.message || firstLine})`);
    failed = true;
  } else if (probe.requireZeroExit && res.status !== 0) {
    console.error(`FAIL ${tool}: ${resolved} exited ${res.status} (${firstLine})`);
    failed = true;
  } else {
    console.log(`OK ${tool}: ${resolved} -> ${firstLine}`);
  }
}
process.exit(failed ? 1 : 0);
