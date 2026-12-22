/** `portify patch` — patch-bundle create/apply (v3.10.1 phase 5). */
import fs from "node:fs";
import path from "node:path";
import { createPatchBundle, applyPatchBundle } from "../lib/patch-bundle.mjs";
import { writeReceipt, printSummary } from "./_shared.mjs";

export function cmdPatch(args) {
  const sub = args._[1];
  try {
    if (sub === "create" || (!sub && args.apk && args.entries)) {
      if (!args.apk || !args.entries || !args.out) {
        console.error("Usage: portify patch create --apk <final.apk> --entries <dir> --out <bundle-dir>");
        process.exit(2);
      }
      const manifest = createPatchBundle({
        apkPath: path.resolve(String(args.apk)),
        entriesDir: path.resolve(String(args.entries)),
        outDir: path.resolve(String(args.out)),
      });
      console.log(`[portify patch] Bundle created at ${path.resolve(String(args.out))}: ${manifest.entries.length} entr${manifest.entries.length === 1 ? "y" : "ies"} (${manifest.entries.map((e) => e.name).join(", ")})`);
      console.log("[portify patch] At destination: node apply.mjs <final.apk> <out.apk>, zipalign, resign with the owner's keystore, verify + smoke-boot.");
      return;
    }
    if (sub === "apply") {
      if (!args.bundle || !args.apk || !args.out) {
        console.error("Usage: portify patch apply --bundle <bundle-dir> --apk <final.apk> --out <patched.apk> [--project <dir>]");
        process.exit(2);
      }
      const { verification } = applyPatchBundle({
        bundleDir: path.resolve(String(args.bundle)),
        apkPath: path.resolve(String(args.apk)),
        outPath: path.resolve(String(args.out)),
      });
      console.log(`[portify patch] Patched APK written: ${path.resolve(String(args.out))}`);
      console.log(`[portify patch] Container-index after patch: ${verification.status} — ${verification.summary}`);
      if (args.project) {
        const checks = [{
          id: "patch.container-index",
          status: verification.status,
          message: verification.summary,
          ...(verification.repair_hint ? { repair_hint: verification.repair_hint } : {}),
        }];
        const result = verification.status === "pass" ? "PASSED" : "FAILED";
        const { outPath, receipt } = writeReceipt(path.resolve(String(args.project)), "gate-patch.json", {
          command: "patch",
          lane: "static",
          timestamp: new Date().toISOString(),
          boot: "untested",
          result,
          passed: result === "PASSED",
          required_checks: ["patch.container-index"],
          checks,
          artifacts: [path.resolve(String(args.out))],
        });
        printSummary("patch apply", receipt, outPath);
      }
      process.exitCode = verification.status === "pass" ? 0 : 1;
      return;
    }
    console.error("Usage:\n  portify patch create --apk <final.apk> --entries <dir> --out <bundle-dir>\n  portify patch apply --bundle <bundle-dir> --apk <final.apk> --out <patched.apk> [--project <dir>]");
    process.exit(2);
  } catch (e) {
    console.error(`[portify patch] ${e.message}`);
    process.exit(1);
  }
}
