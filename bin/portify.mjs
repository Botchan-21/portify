#!/usr/bin/env node
/**
 * portify CLI (v0.1.0)
 * Deterministic, gated game porting pipeline:
 *   init | doctor | validate | verify | pivot | report
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORTIFY_ROOT = path.resolve(__dirname, "..");

const VALID_PATHS = [
  "static-recomp",
  "decomp-reimpl",
  "engine-runtime-swap",
  "engine-rebuild",
  "embedded-emulator",
  "pivot-delta",
];
const VALID_TARGETS = [
  "android-arm64",
  "windows-x64",
  "linux-x64",
  "linux-arm64",
  "macos-arm64",
];
const VALID_PACKAGING_MODES = ["decoupled-shell", "bundled-standalone"];
const VALID_DISTRIBUTIONS = [
  "android-sideload-apk-arm64",
  "pc-portable",
  "pc-appimage",
  "pc-installer",
];
const VALID_PORTABILITY = ["agnostic", "adapt", "platform_specific", "unknown"];
const VALID_CONTROL_TYPES = [
  "stick",
  "dpad",
  "button",
  "drag-zone",
  "direct-touch",
  "radial",
];

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

function sha256(content) {
  return crypto.createHash("sha256").update(content).digest("hex");
}

function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return { ok: false, error: `Missing file: ${filePath}` };
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    return { ok: true, data: JSON.parse(raw), raw };
  } catch (err) {
    return { ok: false, error: `Invalid JSON in ${filePath}: ${err.message}` };
  }
}

function getGitHead(dir) {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "--short", "HEAD"], {
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  } catch {
    return "untracked";
  }
}

function hasTool(cmd) {
  try {
    execFileSync("which", [cmd], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function walkFiles(dir, maxDepth = 4, depth = 0, out = []) {
  if (depth > maxDepth || !fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if ([".git", "node_modules", "build", "dist", ".gradle"].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, maxDepth, depth + 1, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

function writeReceipt(projectDir, filename, payload) {
  const receiptsDir = path.join(projectDir, "receipts");
  fs.mkdirSync(receiptsDir, { recursive: true });
  const body = { ...payload };
  delete body.digest_sha256;
  const canonical = JSON.stringify(body, null, 2);
  const receipt = { ...body, digest_sha256: sha256(canonical) };
  const outPath = path.join(receiptsDir, filename);
  fs.writeFileSync(outPath, JSON.stringify(receipt, null, 2) + "\n", "utf8");
  return { outPath, receipt };
}

function validateContracts(projectDir) {
  const checks = [];
  const planRes = readJsonSafe(path.join(projectDir, "port-plan.json"));
  const profileRes = readJsonSafe(path.join(projectDir, "port-profile.json"));
  const controlsRes = readJsonSafe(path.join(projectDir, "controls.json"));

  // 1. port-plan.json
  if (!planRes.ok) {
    checks.push({ id: "schema.port-plan", status: "fail", message: planRes.error });
  } else {
    const p = planRes.data;
    const errs = [];
    if (p.schema_version !== "1.0") errs.push("schema_version must be '1.0'");
    if (!p.game_id) errs.push("missing game_id");
    if (!VALID_PATHS.includes(p.selected_path)) errs.push(`invalid selected_path: ${p.selected_path}`);
    if (!VALID_TARGETS.includes(p.target_platform)) errs.push(`invalid target_platform: ${p.target_platform}`);
    if (!p.packaging || !VALID_PACKAGING_MODES.includes(p.packaging.mode)) {
      errs.push("packaging.mode must be 'decoupled-shell' or 'bundled-standalone'");
    }
    if (!p.packaging || !VALID_DISTRIBUTIONS.includes(p.packaging.distribution)) {
      errs.push("packaging.distribution must be sideload APK or PC target (no Play Store AAB/PAD)");
    }
    if (!Array.isArray(p.milestones) || p.milestones.length === 0) {
      errs.push("milestones must be a non-empty array");
    }
    checks.push({
      id: "schema.port-plan",
      status: errs.length ? "fail" : "pass",
      message: errs.length ? errs.join("; ") : "port-plan.json valid",
    });
  }

  // 2. port-profile.json
  if (!profileRes.ok) {
    checks.push({ id: "schema.port-profile", status: "fail", message: profileRes.error });
  } else {
    const pr = profileRes.data;
    const errs = [];
    if (pr.schema_version !== "1.0") errs.push("schema_version must be '1.0'");
    if (!pr.game || !pr.game.id || !pr.game.code_origin || !pr.game.license) {
      errs.push("game.{id, code_origin, license} are required");
    }
    if (!pr.baseline || !pr.baseline.repo_commit) errs.push("baseline.repo_commit is required");
    if (!Array.isArray(pr.layers) || pr.layers.length === 0) {
      errs.push("layers must be a non-empty array");
    } else {
      for (const l of pr.layers) {
        if (!VALID_PORTABILITY.includes(l.portability)) {
          errs.push(`invalid layer portability '${l.portability}' on ${l.name}`);
        }
      }
    }
    checks.push({
      id: "schema.port-profile",
      status: errs.length ? "fail" : "pass",
      message: errs.length ? errs.join("; ") : "port-profile.json valid",
    });
  }

  // 3. controls.json
  if (!controlsRes.ok) {
    checks.push({ id: "schema.controls", status: "fail", message: controlsRes.error });
  } else {
    const c = controlsRes.data;
    const errs = [];
    const warns = [];
    if (c.schema_version !== "1.0") errs.push("schema_version must be '1.0'");
    if (!Array.isArray(c.actions) || c.actions.length === 0) errs.push("actions must be non-empty");
    const actionSet = new Set(c.actions || []);
    if (!c.states || typeof c.states !== "object" || Object.keys(c.states).length === 0) {
      errs.push("states must define at least one state");
    } else {
      for (const [stateName, stateDef] of Object.entries(c.states)) {
        const seenIds = new Set();
        const ctrls = stateDef.controls || [];
        if (stateDef.hook_verified === false) {
          warns.push(`state '${stateName}' is not yet runtime-hook verified`);
        }
        for (const ctrl of ctrls) {
          if (seenIds.has(ctrl.id)) errs.push(`duplicate control id '${ctrl.id}' in state '${stateName}'`);
          seenIds.add(ctrl.id);
          if (!VALID_CONTROL_TYPES.includes(ctrl.type)) {
            errs.push(`invalid control type '${ctrl.type}' on '${ctrl.id}'`);
          }
          if (!actionSet.has(ctrl.action)) {
            errs.push(`control '${ctrl.id}' references undeclared action '${ctrl.action}'`);
          }
          if (ctrl.type !== "drag-zone" && ctrl.type !== "direct-touch") {
            const dim = Math.min(ctrl.size || ctrl.width || 64, ctrl.size || ctrl.height || 64);
            if (dim < 48) {
              errs.push(`control '${ctrl.id}' in '${stateName}' is ${dim}dp (< 48dp minimum touch target)`);
            }
          }
        }
      }
    }
    checks.push({
      id: "schema.controls",
      status: errs.length ? "fail" : warns.length ? "warn" : "pass",
      message: errs.length
        ? errs.join("; ")
        : warns.length
        ? `controls.json valid with warnings: ${warns.join("; ")}`
        : "controls.json valid (all targets >= 48dp, all actions declared)",
    });
  }

  return { checks, plan: planRes.data, profile: profileRes.data, controls: controlsRes.data };
}

function cmdInit(args) {
  const dir = path.resolve(args.dir || "./new-port");
  const id = args.id || path.basename(dir);
  const from = args.from || "ps2";
  const to = args.to || "android-arm64";
  const selectedPath = VALID_PATHS.includes(args.path) ? args.path : "decomp-reimpl";
  const mode = VALID_PACKAGING_MODES.includes(args.mode) ? args.mode : "decoupled-shell";

  fs.mkdirSync(path.join(dir, "receipts"), { recursive: true });

  const plan = {
    schema_version: "1.0",
    game_id: id,
    game_title: id,
    source_platform: from,
    target_platform: to,
    selected_path: selectedPath,
    alternative_paths: VALID_PATHS.filter((p) => p !== selectedPath).map((p) => ({
      path: p,
      feasibility: p === "embedded-emulator" ? "viable" : "experimental",
      effort: "medium",
      summary: `Alternative ${p} pathway (audit required before switching).`,
      blockers: [],
      steps: [],
    })),
    packaging: {
      mode,
      distribution: to === "android-arm64" ? "android-sideload-apk-arm64" : "pc-portable",
      package_name: `id.portify.${id.replace(/[^a-z0-9]/gi, "").toLowerCase()}`,
      min_sdk: 26,
      target_sdk: 35,
      page_size_16kb: true,
      offline_by_design: true,
      cooker_location: mode === "decoupled-shell" ? "pc-companion-pack" : "pc-build-time",
    },
    graphics: {
      backend: "vulkan",
      texture_target: "ktx2-uastc",
      shader_pipeline: "source -> glslang/DXC -> SPIR-V -> Vulkan",
      pipeline_cache: true,
    },
    pal_vfs: {
      pal_base: "sdl3",
      case_insensitive_vfs: true,
      atomic_saves: true,
      thermal_scaling: true,
    },
    milestones: [
      { id: "M0", title: "Doctor & PC Baseline Build", gate: "portify doctor feasible + PC build passes", status: "pending" },
      { id: "M1", title: "PAL & VFS Boot", gate: "Main menu boots on Android arm64-v8a", status: "pending" },
      { id: "M2", title: "Renderer & Shaders", gate: "One level renders cleanly on Adreno & Mali", status: "pending" },
      { id: "M3", title: "Lifecycle, Saves & Cooker", gate: "8-point torture tests + reproducible import SHA-256", status: "pending" },
      { id: "M4", title: "Verified Controls & Pivot", gate: "Game completable via touch + port-profile.json extracted", status: "pending" },
    ],
  };

  const profile = {
    schema_version: "1.0",
    game: { id, title: id, code_origin: "source", license: "UNKNOWN" },
    baseline: { repo_commit: getGitHead(dir), toolchain: { ndk: "r28", sdl: "3" } },
    ports: [{ from, to, path: selectedPath, status: "in_progress", recorded_at: new Date().toISOString().slice(0, 10) }],
    layers: [
      { name: "game_logic", portability: "unknown", evidence: [] },
      { name: "renderer", api: "unknown", portability: "unknown", evidence: [] },
      { name: "window_input", portability: "platform_specific", evidence: [] },
      { name: "audio", portability: "unknown", evidence: [] },
      { name: "vfs_saves", portability: "adapt", evidence: [] },
    ],
    assumptions: [{ claim: "little_endian", verified: false }],
    dependencies: [],
    patches: [],
    assets: { manifest: "assets.manifest.json", profiles: [] },
  };

  const controls = {
    schema_version: "1.0",
    hook_policy: "verified-runtime-stack",
    runtime_rules: {
      lock_pointer_per_control: true,
      release_all_on_state_change: true,
      auto_hide_on_gamepad: true,
      min_touch_target_dp: 48,
    },
    actions: ["move", "confirm", "cancel", "menu"],
    desktop_bindings: {
      move: { keyboard: ["W", "A", "S", "D"], gamepad: "left_stick" },
      confirm: { keyboard: ["Space", "Enter"], gamepad: "south" },
      cancel: { keyboard: ["Escape", "Backspace"], gamepad: "east" },
      menu: { keyboard: ["Tab"], gamepad: "start" },
    },
    states: {
      gameplay: {
        hook_verified: false,
        hook_symbol: "TBD_verify_runtime_trace",
        canvas_touch_enabled: false,
        controls: [
          { id: "stick_move", label: "Move", type: "stick", action: "move", anchor: "bottom-left", x: 96, y: 96, size: 128 },
          { id: "btn_confirm", label: "A", type: "button", action: "confirm", anchor: "bottom-right", x: 84, y: 80, size: 68 },
          { id: "btn_cancel", label: "B", type: "button", action: "cancel", anchor: "bottom-right", x: 168, y: 112, size: 60 },
          { id: "btn_menu", label: "Menu", type: "button", action: "menu", anchor: "top-right", x: 48, y: 36, size: 52 },
        ],
      },
      menu: {
        hook_verified: false,
        hook_symbol: "TBD_verify_runtime_trace",
        canvas_touch_enabled: true,
        controls: [
          { id: "direct_ui", label: "Direct Touch", type: "direct-touch", action: "confirm", anchor: "full-screen" },
          { id: "btn_back", label: "Back", type: "button", action: "cancel", anchor: "top-left", x: 48, y: 36, size: 52 },
        ],
      },
    },
  };

  fs.writeFileSync(path.join(dir, "port-plan.json"), JSON.stringify(plan, null, 2) + "\n");
  fs.writeFileSync(path.join(dir, "port-profile.json"), JSON.stringify(profile, null, 2) + "\n");
  fs.writeFileSync(path.join(dir, "controls.json"), JSON.stringify(controls, null, 2) + "\n");

  for (const [tpl, dest] of [
    ["HANDOFF.template.md", "HANDOFF.md"],
    ["MEMORY.template.md", "MEMORY.md"],
  ]) {
    const src = path.join(PORTIFY_ROOT, "templates", tpl);
    if (fs.existsSync(src) && !fs.existsSync(path.join(dir, dest))) {
      fs.copyFileSync(src, path.join(dir, dest));
    }
  }

  console.log(`[portify init] Initialized porting workspace at ${dir}`);
}

function cmdDoctor(args) {
  const projectDir = path.resolve(args.project || ".");
  const { checks, plan, profile } = validateContracts(projectDir);
  let feasibility = "feasible";

  if (profile && plan) {
    if (profile.game.code_origin === "binary_only" && plan.selected_path !== "embedded-emulator") {
      feasibility = "infeasible";
      checks.push({
        id: "doctor.code-origin",
        status: "fail",
        message: "code_origin is 'binary_only' without decomp/recomp; switch selected_path to 'embedded-emulator' or abort.",
      });
    } else {
      checks.push({
        id: "doctor.code-origin",
        status: "pass",
        message: `code_origin '${profile.game.code_origin}' compatible with path '${plan.selected_path}'`,
      });
    }

    const incompatDeps = (profile.dependencies || []).filter((d) => d.arm64 === "incompatible");
    const unverifiedDeps = (profile.dependencies || []).filter((d) => d.arm64 === "unverified");
    if (incompatDeps.length > 0 && plan.target_platform === "android-arm64") {
      feasibility = "infeasible";
      checks.push({
        id: "doctor.arm64-deps",
        status: "fail",
        message: `Incompatible arm64 dependencies: ${incompatDeps.map((d) => d.name).join(", ")}`,
      });
    } else if (unverifiedDeps.length > 0) {
      if (feasibility === "feasible") feasibility = "conditional";
      checks.push({
        id: "doctor.arm64-deps",
        status: "warn",
        message: `Unverified arm64 dependencies require audit/stubbing: ${unverifiedDeps.map((d) => d.name).join(", ")}`,
      });
    } else {
      checks.push({ id: "doctor.arm64-deps", status: "pass", message: "All declared dependencies verified or stubbed for arm64" });
    }
  }

  // Filesystem scan: case collisions & hardcoded 4096 & PC blockers
  const files = walkFiles(projectDir, 4);
  const lowerMap = new Map();
  const collisions = [];
  const hardcoded4096 = [];
  const dxbcHits = [];

  for (const f of files) {
    const rel = path.relative(projectDir, f).replace(/\\/g, "/");
    const low = rel.toLowerCase();
    if (lowerMap.has(low) && lowerMap.get(low) !== rel) {
      collisions.push(`${lowerMap.get(low)} <-> ${rel}`);
    } else {
      lowerMap.set(low, rel);
    }
    if (/\.(c|cc|cpp|h|hpp|rs|kt|java)$/i.test(f)) {
      const txt = fs.readFileSync(f, "utf8");
      if (/\b4096\b/.test(txt) && /(page|mmap|align|alloc)/i.test(txt)) {
        hardcoded4096.push(rel);
      }
      if (/DXBC/i.test(txt) && /shader/i.test(txt)) {
        dxbcHits.push(rel);
      }
    }
  }

  checks.push({
    id: "doctor.vfs-case-collisions",
    status: collisions.length ? "fail" : "pass",
    message: collisions.length ? `Case collisions found: ${collisions.join(", ")}` : "No case-sensitivity path collisions detected",
  });
  checks.push({
    id: "doctor.page-size-4096",
    status: hardcoded4096.length ? "warn" : "pass",
    message: hardcoded4096.length
      ? `Potential hardcoded 4096 page-size assumptions in: ${hardcoded4096.join(", ")}`
      : "No hardcoded 4096 page-size assumptions detected in scanned source",
  });
  if (dxbcHits.length) {
    if (feasibility === "feasible") feasibility = "conditional";
    checks.push({
      id: "doctor.dxbc-shader-trap",
      status: "warn",
      message: `DXBC shader references found in ${dxbcHits.join(", ")} — confirm GLSL/SPIR-V/source availability`,
    });
  }

  const passed = feasibility !== "infeasible" && !checks.some((c) => c.status === "fail");
  const { outPath, receipt } = writeReceipt(projectDir, "gate-doctor.json", {
    schema_version: "1.0",
    command: "doctor",
    lane: "static",
    timestamp: new Date().toISOString(),
    repo_commit: getGitHead(projectDir),
    feasibility,
    passed,
    checks,
    artifacts: [],
  });

  printSummary("doctor", receipt, outPath);
  if (!passed) process.exitCode = 1;
}

function cmdValidate(args) {
  const projectDir = path.resolve(args.project || ".");
  const { checks } = validateContracts(projectDir);
  const passed = !checks.some((c) => c.status === "fail");
  const { outPath, receipt } = writeReceipt(projectDir, "gate-validate.json", {
    schema_version: "1.0",
    command: "validate",
    lane: "static",
    timestamp: new Date().toISOString(),
    repo_commit: getGitHead(projectDir),
    passed,
    checks,
    artifacts: ["port-plan.json", "port-profile.json", "controls.json"],
  });
  printSummary("validate", receipt, outPath);
  if (!passed) process.exitCode = 1;
}

function cmdVerify(args) {
  const projectDir = path.resolve(args.project || ".");
  const lane = args.lane || "headless";
  const { checks, plan } = validateContracts(projectDir);

  if (lane === "headless") {
    // 1. Clean-shell commercial asset check
    if (plan && plan.packaging && plan.packaging.mode === "decoupled-shell") {
      const files = walkFiles(projectDir, 4);
      const forbidden = files
        .filter((f) => /\.(iso|cue|pck|rgss3a|xex|z64|v64|n64|gcm|rvz)$/i.test(f))
        .map((f) => path.relative(projectDir, f));
      checks.push({
        id: "verify.clean-shell-assets",
        status: forbidden.length ? "fail" : "pass",
        message: forbidden.length
          ? `Commercial/binary game files found in decoupled-shell workspace: ${forbidden.join(", ")}`
          : "Zero commercial/binary game archives bundled in decoupled-shell workspace",
      });
    }

    // 2. Optional 16 KB .so alignment check
    if (args["so-dir"]) {
      const soDir = path.resolve(args["so-dir"]);
      const soFiles = walkFiles(soDir, 3).filter((f) => f.endsWith(".so"));
      if (!hasTool("llvm-objdump")) {
        checks.push({ id: "verify.16kb-elf", status: "skip", message: "llvm-objdump not installed on host" });
      } else if (soFiles.length === 0) {
        checks.push({ id: "verify.16kb-elf", status: "warn", message: `No .so files found in ${soDir}` });
      } else {
        const bad = [];
        for (const so of soFiles) {
          const out = execFileSync("llvm-objdump", ["-p", so]).toString();
          const loads = out.split("\n").filter((l) => l.includes("LOAD"));
          if (loads.some((l) => !l.includes("2**14") && !l.includes("2**15") && !l.includes("2**16"))) {
            bad.push(path.basename(so));
          }
        }
        checks.push({
          id: "verify.16kb-elf",
          status: bad.length ? "fail" : "pass",
          message: bad.length ? `ELF LOAD alignment < 16 KB (2**14): ${bad.join(", ")}` : `All ${soFiles.length} .so libraries aligned to >= 16 KB`,
        });
      }
    } else {
      checks.push({ id: "verify.16kb-elf", status: "skip", message: "Pass --so-dir <dir> to run llvm-objdump 16 KB LOAD alignment check" });
    }

    // 3. Optional zipalign -P 16 check
    if (args.apk) {
      const apkPath = path.resolve(args.apk);
      if (!hasTool("zipalign")) {
        checks.push({ id: "verify.16kb-apk", status: "skip", message: "zipalign not installed on host" });
      } else {
        try {
          execFileSync("zipalign", ["-v", "-c", "-P", "16", "4", apkPath], { stdio: "pipe" });
          checks.push({ id: "verify.16kb-apk", status: "pass", message: `zipalign -P 16 verified for ${path.basename(apkPath)}` });
        } catch (err) {
          checks.push({ id: "verify.16kb-apk", status: "fail", message: `zipalign -P 16 failed for ${path.basename(apkPath)}` });
        }
      }
    } else {
      checks.push({ id: "verify.16kb-apk", status: "skip", message: "Pass --apk <file.apk> to verify zipalign -P 16 alignment" });
    }
  } else if (lane === "adb") {
    if (!hasTool("adb")) {
      checks.push({ id: "verify.adb", status: "fail", message: "adb not found in PATH" });
    } else {
      try {
        const devs = execFileSync("adb", ["devices"]).toString().trim().split("\n").slice(1).filter((l) => l.includes("\tdevice"));
        if (devs.length === 0) {
          checks.push({ id: "verify.adb-device", status: "fail", message: "No authorized Android device connected via adb" });
        } else {
          const pageSize = execFileSync("adb", ["shell", "getconf", "PAGE_SIZE"]).toString().trim();
          checks.push({ id: "verify.adb-device", status: "pass", message: `Connected device (${devs[0].split("\t")[0]}), PAGE_SIZE=${pageSize}` });
        }
      } catch (err) {
        checks.push({ id: "verify.adb-device", status: "fail", message: err.message });
      }
    }
  } else {
    checks.push({ id: `verify.${lane}`, status: "skip", message: `Lane '${lane}' runner configured via project CI / reference scripts` });
  }

  const passed = !checks.some((c) => c.status === "fail");
  const { outPath, receipt } = writeReceipt(projectDir, `gate-verify-${lane}.json`, {
    schema_version: "1.0",
    command: "verify",
    lane,
    timestamp: new Date().toISOString(),
    repo_commit: getGitHead(projectDir),
    passed,
    checks,
    artifacts: args.apk ? [args.apk] : [],
  });

  printSummary(`verify (${lane})`, receipt, outPath);
  if (!passed) process.exitCode = 1;
}

function cmdPivot(args) {
  const projectDir = path.resolve(args.project || ".");
  const target = args.to || "android-arm64";
  const profileRes = readJsonSafe(path.join(projectDir, "port-profile.json"));
  if (!profileRes.ok) {
    console.error(profileRes.error);
    process.exit(1);
  }
  const pr = profileRes.data;
  const head = getGitHead(projectDir);
  const stale = pr.baseline.repo_commit !== "untracked" && head !== "untracked" && pr.baseline.repo_commit !== head;

  const counts = { agnostic: 0, adapt: 0, platform_specific: 0, unknown: 0 };
  for (const l of pr.layers || []) counts[l.portability] = (counts[l.portability] || 0) + 1;
  const total = (pr.layers || []).length || 1;
  const auditedReusePct = counts.unknown > 0 ? null : Math.round((counts.agnostic / total) * 100);

  const checks = [
    {
      id: "pivot.baseline-commit",
      status: stale ? "warn" : "pass",
      message: stale
        ? `Evidence stale: profile commit (${pr.baseline.repo_commit}) != HEAD (${head})`
        : `Baseline commit verified (${pr.baseline.repo_commit})`,
    },
    {
      id: "pivot.layer-audit",
      status: counts.unknown > 0 ? "warn" : "pass",
      message:
        counts.unknown > 0
          ? `${counts.unknown} layer(s) still 'unknown' — audit before quoting reuse percentage`
          : `Audited direct reuse for ${target}: ${auditedReusePct}% (${counts.agnostic}/${total} agnostic, ${counts.adapt} adapt, ${counts.platform_specific} rewrite)`,
    },
  ];

  const { outPath, receipt } = writeReceipt(projectDir, "gate-pivot.json", {
    schema_version: "1.0",
    command: "pivot",
    lane: "static",
    timestamp: new Date().toISOString(),
    repo_commit: head,
    passed: true,
    checks,
    artifacts: ["port-profile.json"],
  });
  printSummary(`pivot -> ${target}`, receipt, outPath);
}

function cmdReport(args) {
  const projectDir = path.resolve(args.project || ".");
  const outFile = path.resolve(args.out || path.join(projectDir, "portify-dashboard.html"));
  const tplPath = path.join(PORTIFY_ROOT, "assets", "dashboard.template.html");

  if (!fs.existsSync(tplPath)) {
    console.error(`Missing HTML template: ${tplPath}`);
    process.exit(1);
  }

  const plan = readJsonSafe(path.join(projectDir, "port-plan.json")).data || null;
  const profile = readJsonSafe(path.join(projectDir, "port-profile.json")).data || null;
  const controls = readJsonSafe(path.join(projectDir, "controls.json")).data || null;

  const receipts = [];
  const rDir = path.join(projectDir, "receipts");
  if (fs.existsSync(rDir)) {
    for (const f of fs.readdirSync(rDir).filter((x) => x.endsWith(".json")).sort()) {
      const r = readJsonSafe(path.join(rDir, f));
      if (r.ok) receipts.push({ file: f, ...r.data });
    }
  }

  const payload = {
    generated_at: new Date().toISOString(),
    portify_version: "0.1.0",
    plan,
    profile,
    controls,
    receipts,
  };

  const tpl = fs.readFileSync(tplPath, "utf8");
  const safeJson = JSON.stringify(payload).replace(/<\/script>/gi, "<\\/script>");
  const html = tpl.replace("/*__PORTIFY_DATA__*/null", safeJson);

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, html, "utf8");
  console.log(`[portify report] Interactive dashboard generated: ${outFile}`);
}

function printSummary(label, receipt, outPath) {
  console.log(`\n=== portify ${label} ===`);
  if (receipt.feasibility) console.log(`Feasibility : ${receipt.feasibility.toUpperCase()}`);
  console.log(`Status      : ${receipt.passed ? "PASSED" : "FAILED"}`);
  for (const c of receipt.checks) {
    const icon = c.status === "pass" ? "[PASS]" : c.status === "warn" ? "[WARN]" : c.status === "skip" ? "[SKIP]" : "[FAIL]";
    console.log(`  ${icon} ${c.id}: ${c.message}`);
  }
  console.log(`Receipt     : ${outPath}`);
  console.log(`SHA-256     : ${receipt.digest_sha256.slice(0, 16)}...\n`);
}

function printHelp() {
  console.log(`portify v0.1.0 — Gated Cross-Platform Game Porting CLI

Usage:
  portify init     --dir <dir> --id <game-id> [--from ps2] [--to android-arm64] [--path decomp-reimpl] [--mode decoupled-shell]
  portify doctor   --project <dir>
  portify validate --project <dir>
  portify verify   --project <dir> [--lane headless|adb|avd|pc|parity] [--so-dir <dir>] [--apk <file.apk>]
  portify pivot    --project <dir> --to <android-arm64|windows-x64|linux-x64>
  portify report   --project <dir> [--out <dashboard.html>]
`);
}

const args = parseArgs(process.argv.slice(2));
const cmd = args._[0];

switch (cmd) {
  case "init":
    cmdInit(args);
    break;
  case "doctor":
    cmdDoctor(args);
    break;
  case "validate":
    cmdValidate(args);
    break;
  case "verify":
    cmdVerify(args);
    break;
  case "pivot":
    cmdPivot(args);
    break;
  case "report":
    cmdReport(args);
    break;
  default:
    printHelp();
    break;
}
