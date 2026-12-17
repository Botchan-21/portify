/** `portify visual` */
import fs from "node:fs";
import path from "node:path";
import { readJsonSafe } from "../lib/schema.mjs";
import { decodePng, frameStats, frameDiffRatio, classifyFrame } from "../lib/visual.mjs";
import { updateMatrix } from "../lib/matrix.mjs";
import { overall, exitCodeForResult, getGitInfo, writeReceipt, printSummary } from "./_shared.mjs";

export function cmdVisual(args) {
  const projectDir = path.resolve(args.project || ".");
  const shotPath = args.shot ? path.resolve(args.shot) : null;
  if (!shotPath || !fs.existsSync(shotPath)) {
    console.error(
      "Usage: portify visual --project <dir> --shot <screenshot.png> [--prev-shot <prev.png>] [--checkpoint <id>] [--expects-motion]"
    );
    process.exit(2);
  }
  const plan = readJsonSafe(path.join(projectDir, "port-plan.json")).data;
  const cpFile = readJsonSafe(path.join(projectDir, "checkpoints.json")).data;
  const cpDef =
    (cpFile?.checkpoints || []).find((c) => c.id === args.checkpoint) || {
      id: args.checkpoint || path.basename(shotPath, ".png"),
      expects_motion: Boolean(args["expects-motion"]),
      crop: cpFile?.default_crop || null,
    };

  const img = decodePng(fs.readFileSync(shotPath));
  const stats = frameStats(img, cpDef.crop || null);
  let motionDiff = null;
  if (args["prev-shot"] && fs.existsSync(path.resolve(args["prev-shot"]))) {
    const prevImg = decodePng(fs.readFileSync(path.resolve(args["prev-shot"])));
    motionDiff = frameDiffRatio(prevImg, img, cpDef.crop || null);
  }
  const cls = classifyFrame(stats, cpDef, motionDiff);
  const checkStatus = cls.outcome === "pass" ? "pass" : cls.outcome === "review" ? "warn" : "fail";
  const checks = [{ id: "visual.sanity", status: checkStatus, message: cls.reason }];
  const required = ["visual.sanity"];
  const result = overall(required, checks);
  const git = getGitInfo(projectDir);

  updateMatrix(
    projectDir,
    plan?.game_id || "unknown",
    {
      VISUAL: {
        status: cls.outcome === "pass" ? "pass" : cls.outcome === "fail" ? "fail" : "not_run",
        reason: cls.reason,
        receipt: "gate-visual.json",
      },
    },
    { repoCommit: git.commit }
  );

  const { outPath, receipt } = writeReceipt(projectDir, "gate-visual.json", {
    command: "visual",
    lane: "static",
    timestamp: new Date().toISOString(),
    checkpoint: cpDef.id,
    visual_outcome: cls.outcome,
    frame_stats: stats,
    motion_diff: motionDiff,
    result,
    passed: result === "PASSED",
    required_checks: required,
    checks,
    artifacts: [shotPath],
  });
  printSummary(`visual (${cpDef.id})`, receipt, outPath);
  process.exitCode = exitCodeForResult(result);
}
