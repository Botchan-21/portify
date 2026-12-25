/** `portify init` */
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { VALID_PATHS, VALID_TARGETS, VALID_PACKAGING_MODES, VALID_INPUT_PARADIGMS } from "../lib/schema.mjs";
import { generateRecipeGame } from "../lib/recipe.mjs";
import { PORTIFY_ROOT, VERSION, SHELL_TEMPLATE_MAP, getGitInfo, copyDirRecursive } from "./_shared.mjs";

export async function resolveLocalizationDeclaration(args, { interactive = false, ask = null } = {}) {
  if (args.localization === undefined) {
    if (!interactive) return undefined;
    if (typeof ask !== "function") throw new Error("interactive localization requires a prompt function");

    let choice = "";
    while (!["yes", "y", "no", "n", "later", "l"].includes(choice)) {
      choice = String(await ask("Optional: use Portify's 3-pass localization workflow? [yes/no/later]: "))
        .trim()
        .toLowerCase();
    }
    if (choice === "later" || choice === "l") return { mode: "deferred" };
    if (choice === "yes" || choice === "y") {
      const sourceLanguage = String(await ask("Source language (for example, ja): ")).trim();
      const targetLanguage = String(await ask("Target language (for example, id): ")).trim();
      if (!sourceLanguage || !targetLanguage) throw new Error("both source and target language are required");
      return { mode: "translated", source_language: sourceLanguage, target_language: targetLanguage };
    }

    const reason = String(await ask("Why is localization not applicable? ")).trim();
    if (!reason) throw new Error("a reason is required when localization is not applicable");
    return { mode: "not_applicable", reason };
  }

  const mode = String(args.localization).replace("-", "_");
  if (mode === "later" || mode === "deferred") return { mode: "deferred" };
  if (mode === "translated") {
    if (!String(args["from-lang"] || "").trim() || !String(args["to-lang"] || "").trim()) {
      throw new Error("--localization translated requires --from-lang <lang> and --to-lang <lang>");
    }
    return {
      mode,
      source_language: String(args["from-lang"]).trim(),
      target_language: String(args["to-lang"]).trim(),
    };
  }
  if (mode === "not_applicable") {
    const reason = String(args["loc-reason"] || "").trim();
    if (!reason) throw new Error('--localization not-applicable requires --loc-reason "<why no translation is in scope>"');
    return { mode, reason };
  }
  throw new Error(`Unknown --localization '${args.localization}'. Valid modes: translated, not-applicable, later`);
}

async function promptLocalizationDeclaration(args) {
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY && args.localization === undefined);
  if (!interactive) return resolveLocalizationDeclaration(args);

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await resolveLocalizationDeclaration(args, {
      interactive: true,
      ask: async (message) => {
        const answer = await rl.question(message);
        if (rl.closed) throw new Error("input ended before the localization decision was complete");
        return answer;
      },
    });
  } finally {
    rl.close();
  }
}

function resolveDefaultInputMode(args, templateKey, from) {
  if (args["input-mode"]) {
    const mode = String(args["input-mode"]).toLowerCase();
    if (!VALID_INPUT_PARADIGMS.includes(mode)) {
      console.error(`Unknown --input-mode '${mode}'. Valid modes: ${VALID_INPUT_PARADIGMS.join(", ")}`);
      process.exit(2);
    }
    return mode;
  }
  if (templateKey === "rpgmv" || templateKey === "renpy") return "hybrid";
  if (from === "windows-x64" || from === "linux-x64" || from === "macos-arm64") return "trackpad-cursor";
  return "virtual-gamepad";
}

function buildControlsTemplate(inputMode) {
  const baseRules = {
    lock_pointer_per_control: true,
    // Buttons release on state change; an active stick mid-drag survives.
    release_all_on_state_change: true,
    stick_survives_state_change: true,
    auto_hide_on_gamepad: true,
    min_touch_target_dp: 48,
  };
  const baseDesktop = {
    move: { keyboard: ["W", "A", "S", "D"], gamepad: "left_stick" },
    confirm: { keyboard: ["Space", "Enter"], mouse: "left_click", gamepad: "south" },
    cancel: { keyboard: ["Escape", "Backspace"], mouse: "right_click", gamepad: "east" },
    menu: { keyboard: ["Tab"], gamepad: "start" },
  };
  const pcZoomConfig = {
    enabled: true,
    min_scale: 1.0,
    max_scale: 3.0,
    pan_fingers: 2,
    double_tap_reset: true,
    quick_reset_button: true,
    inverse_coordinate_remap: true,
    lock_during_fast_gameplay: false,
  };

  if (inputMode === "direct-touch" || inputMode === "gesture-only") {
    return {
      schema_version: "1.0",
      hook_policy: "verified-runtime-stack",
      input_paradigm: inputMode,
      viewport_zoom: pcZoomConfig,
      touch_gestures: {
        cursor_mode: "direct-tap",
        right_click_gesture: "two-finger-tap",
        scroll_gesture: "two-finger-drag",
        virtual_keyboard_trigger: "three-finger-tap",
      },
      runtime_rules: baseRules,
      actions: ["move", "confirm", "cancel", "menu", "zoom_reset"],
      desktop_bindings: baseDesktop,
      states: {
        gameplay: {
          input_paradigm: inputMode,
          hook_verified: false,
          hook_symbol: "TBD_verify_via_portify_trace",
          canvas_touch_enabled: true,
          controls: [],
        },
        menu: {
          input_paradigm: "direct-touch",
          hook_verified: false,
          hook_symbol: "TBD_verify_via_portify_trace",
          canvas_touch_enabled: true,
          controls: [],
        },
      },
    };
  }

  if (inputMode === "trackpad-cursor") {
    return {
      schema_version: "1.0",
      hook_policy: "verified-runtime-stack",
      input_paradigm: "trackpad-cursor",
      viewport_zoom: pcZoomConfig,
      touch_gestures: {
        cursor_mode: "trackpad-relative",
        right_click_gesture: "two-finger-tap",
        scroll_gesture: "two-finger-drag",
        virtual_keyboard_trigger: "floating-button",
      },
      runtime_rules: baseRules,
      actions: ["move", "confirm", "cancel", "menu", "zoom_reset", "keyboard"],
      desktop_bindings: baseDesktop,
      states: {
        gameplay: {
          input_paradigm: "trackpad-cursor",
          hook_verified: false,
          hook_symbol: "TBD_verify_via_portify_trace",
          canvas_touch_enabled: true,
          controls: [
            { id: "btn_zoom_reset", label: "1x", type: "zoom-reset", action: "zoom_reset", anchor: "top-left", x: 48, y: 36, size: 48 },
            { id: "btn_keyboard", label: "KB", type: "keyboard-toggle", action: "keyboard", anchor: "top-right", x: 108, y: 36, size: 48 },
            { id: "btn_menu", label: "Menu", type: "button", action: "menu", anchor: "top-right", x: 48, y: 36, size: 48 },
          ],
        },
        menu: {
          input_paradigm: "direct-touch",
          hook_verified: false,
          hook_symbol: "TBD_verify_via_portify_trace",
          canvas_touch_enabled: true,
          controls: [],
        },
      },
    };
  }

  if (inputMode === "hybrid") {
    return {
      schema_version: "1.0",
      hook_policy: "verified-runtime-stack",
      input_paradigm: "hybrid",
      viewport_zoom: pcZoomConfig,
      touch_gestures: {
        cursor_mode: "direct-tap",
        right_click_gesture: "two-finger-tap",
        scroll_gesture: "two-finger-drag",
        virtual_keyboard_trigger: "floating-button",
      },
      runtime_rules: baseRules,
      actions: ["move", "confirm", "cancel", "menu", "zoom_reset"],
      desktop_bindings: baseDesktop,
      states: {
        gameplay: {
          input_paradigm: "hybrid",
          hook_verified: false,
          hook_symbol: "TBD_verify_via_portify_trace",
          canvas_touch_enabled: true,
          controls: [
            { id: "direct_canvas", label: "Direct Touch", type: "direct-touch", action: "confirm", anchor: "full-screen" },
            { id: "btn_zoom_reset", label: "1x", type: "zoom-reset", action: "zoom_reset", anchor: "top-left", x: 48, y: 36, size: 48 },
            { id: "btn_cancel", label: "Back", type: "button", action: "cancel", anchor: "bottom-right", x: 56, y: 56, size: 52 },
            { id: "btn_menu", label: "Menu", type: "button", action: "menu", anchor: "top-right", x: 48, y: 36, size: 48 },
          ],
        },
        menu: {
          input_paradigm: "direct-touch",
          hook_verified: false,
          hook_symbol: "TBD_verify_via_portify_trace",
          canvas_touch_enabled: true,
          controls: [
            { id: "direct_ui", label: "Direct Touch", type: "direct-touch", action: "confirm", anchor: "full-screen" },
            { id: "btn_back", label: "Back", type: "button", action: "cancel", anchor: "top-left", x: 48, y: 36, size: 52 },
          ],
        },
      },
    };
  }

  return {
    schema_version: "1.0",
    hook_policy: "verified-runtime-stack",
    input_paradigm: "virtual-gamepad",
    runtime_rules: baseRules,
    actions: ["move", "confirm", "cancel", "menu"],
    desktop_bindings: baseDesktop,
    states: {
      gameplay: {
        input_paradigm: "virtual-gamepad",
        hook_verified: false,
        hook_symbol: "TBD_verify_via_portify_trace",
        canvas_touch_enabled: false,
        controls: [
          { id: "stick_move", label: "Move", type: "stick", action: "move", anchor: "bottom-left", x: 96, y: 96, size: 128 },
          { id: "btn_confirm", label: "A", type: "button", action: "confirm", anchor: "bottom-right", x: 84, y: 80, size: 68 },
          { id: "btn_cancel", label: "B", type: "button", action: "cancel", anchor: "bottom-right", x: 168, y: 112, size: 60 },
          { id: "btn_menu", label: "Menu", type: "button", action: "menu", anchor: "top-right", x: 48, y: 36, size: 52 },
        ],
      },
      menu: {
        input_paradigm: "direct-touch",
        hook_verified: false,
        hook_symbol: "TBD_verify_via_portify_trace",
        canvas_touch_enabled: true,
        controls: [
          { id: "direct_ui", label: "Direct Touch", type: "direct-touch", action: "confirm", anchor: "full-screen" },
          { id: "btn_back", label: "Back", type: "button", action: "cancel", anchor: "top-left", x: 48, y: 36, size: 52 },
        ],
      },
    },
  };
}

export async function cmdInit(args) {
  const dir = path.resolve(args.dir || "./ports/new-port");
  const id = args.id || path.basename(dir);
  const from = args.from || "ps2";
  const to = args.to || "android-arm64";
  if (!VALID_TARGETS.includes(to)) {
    console.error(`Unknown --to target '${to}'. Valid targets: ${VALID_TARGETS.join(", ")}`);
    process.exit(2);
  }
  const selectedPath = args.path ? String(args.path) : "decomp-reimpl";
  if (!VALID_PATHS.includes(selectedPath)) {
    console.error(`Unknown --path '${selectedPath}'. Valid paths: ${VALID_PATHS.join(", ")}`);
    process.exit(2);
  }
  const mode = args.mode ? String(args.mode) : "decoupled-shell";
  if (!VALID_PACKAGING_MODES.includes(mode)) {
    console.error(`Unknown --mode '${mode}'. Valid modes: ${VALID_PACKAGING_MODES.join(", ")}`);
    process.exit(2);
  }
  const templateKey = args.template ? String(args.template).toLowerCase() : null;
  if (templateKey && !SHELL_TEMPLATE_MAP[templateKey]) {
    console.error(`Unknown --template '${templateKey}'. Supported: ${Object.keys(SHELL_TEMPLATE_MAP).join(", ")}`);
    process.exit(2);
  }
  const inputMode = resolveDefaultInputMode(args, templateKey, from);
  let localizationDecl;
  try {
    localizationDecl = await promptLocalizationDeclaration(args);
  } catch (err) {
    console.error(err.message);
    process.exitCode = 2;
    return;
  }
  const requiresCooker = Boolean(args["requires-cooker"]);
  const withRecipe = Boolean(args["with-recipe"]) || requiresCooker;

  fs.mkdirSync(path.join(dir, "receipts"), { recursive: true });
  const isAndroid = to === "android-arm64" || to === "android-armv7-legacy";

  const plan = {
    schema_version: "1.0",
    portify_version: VERSION,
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
      distribution:
        to === "android-arm64"
          ? "android-sideload-apk-arm64"
          : to === "android-armv7-legacy"
          ? "android-sideload-apk-armv7-legacy"
          : "pc-portable",
      package_name: `id.portify.${id.replace(/[^a-z0-9]/gi, "").toLowerCase() || "game"}`,
      app_name: id,
      icon_source: "Extract original game icon from game executable/assets at build time",
      shell_dir: templateKey ? "shell" : ".",
      ...(isAndroid ? { min_sdk: to === "android-armv7-legacy" ? 21 : 26, target_sdk: to === "android-armv7-legacy" ? 28 : 35 } : {}),
      page_size_16kb: to === "android-arm64",
      offline_by_design: true,
      requires_cooker: requiresCooker,
      cooker_reason: requiresCooker
        ? "Explicitly flagged for pre-processing via cooker / portify-pack"
        : "Direct Import by default (streaming ZIP / native assets; run portify recipe on-demand if conversion needed)",
      cooker_location: mode === "decoupled-shell" ? "pc-companion-pack" : "pc-build-time",
    },
    graphics: {
      backend: to === "macos-arm64" ? "metal" : "vulkan",
      texture_target: isAndroid ? "ktx2-uastc" : "bcn",
      shader_pipeline: "source -> glslang/DXC -> SPIR-V -> Vulkan",
      pipeline_cache: true,
    },
    pal_vfs: {
      pal_base:
        templateKey === "rpgmv"
          ? "capacitor"
          : templateKey === "godot4" || templateKey === "godot3"
          ? "godot"
          : templateKey === "mkxpz"
          ? "mkxp-z"
          : templateKey === "gamemaker"
          ? "gmloader-next"
          : templateKey === "fna"
          ? "fna"
          : templateKey === "love2d"
          ? "love2d"
          : templateKey === "renpy"
          ? "renpy"
          : "sdl3",
      case_insensitive_vfs: true,
      atomic_saves: true,
      thermal_scaling: isAndroid,
    },
    ...(localizationDecl ? { localization: localizationDecl } : {}),
    milestones: [
      { id: "M0", title: "Doctor & PC Baseline Build", gate: "portify doctor feasible + PC build passes", status: "pending" },
      { id: "M1", title: "PAL & VFS Boot", gate: "Main menu boots on target platform", status: "pending" },
      { id: "M2", title: "Renderer & Shaders", gate: "One level renders cleanly across target GPUs", status: "pending" },
      { id: "M3", title: "Lifecycle, Saves & Cooker", gate: "8-point torture tests + reproducible import SHA-256", status: "pending" },
      { id: "M4", title: "Verified Controls & Pivot", gate: "Game completable via controls + port-profile.json extracted", status: "pending" },
    ],
  };

  const git = getGitInfo(dir);
  const profile = {
    schema_version: "1.0",
    game: { id, title: id, code_origin: "source", license: "UNKNOWN" },
    baseline: { repo_commit: git.commit, toolchain: { ndk: "r28", sdl: "3" } },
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

  const controls = buildControlsTemplate(inputMode);

  fs.writeFileSync(path.join(dir, "port-plan.json"), JSON.stringify(plan, null, 2) + "\n", "utf8");
  fs.writeFileSync(path.join(dir, "port-profile.json"), JSON.stringify(profile, null, 2) + "\n", "utf8");
  fs.writeFileSync(path.join(dir, "controls.json"), JSON.stringify(controls, null, 2) + "\n", "utf8");
  if (withRecipe) {
    const recipe = generateRecipeGame({ plan, profile, portifyVersion: VERSION });
    fs.writeFileSync(path.join(dir, "recipegame.json"), JSON.stringify(recipe, null, 2) + "\n", "utf8");
  }

  for (const [tpl, dest] of [
    ["HANDOFF.template.md", "HANDOFF.md"],
    ["MEMORY.template.md", "MEMORY.md"],
  ]) {
    const src = path.join(PORTIFY_ROOT, "templates", tpl);
    if (fs.existsSync(src) && !fs.existsSync(path.join(dir, dest))) {
      fs.copyFileSync(src, path.join(dir, dest));
    }
  }

  // Copy drop-in native C/C++ instrumentation SDK header for native/recomp/decomp paths
  if (["static-recomp", "decomp-reimpl", "engine-rebuild"].includes(selectedPath)) {
    const palHdr = path.join(PORTIFY_ROOT, "templates", "sdk", "portify_pal.h");
    if (fs.existsSync(palHdr)) {
      const includeDir = path.join(dir, "include");
      fs.mkdirSync(includeDir, { recursive: true });
      const destHdr = path.join(includeDir, "portify_pal.h");
      if (!fs.existsSync(destHdr)) fs.copyFileSync(palHdr, destHdr);
    }
  }

  if (templateKey) {
    const tplFolder = SHELL_TEMPLATE_MAP[templateKey];
    const tplSrc = path.join(PORTIFY_ROOT, "templates", "shells", tplFolder);
    if (fs.existsSync(tplSrc)) {
      copyDirRecursive(tplSrc, path.join(dir, "shell"));
      console.log(`[portify init] Copied starter shell template '${tplFolder}' -> ${path.join(dir, "shell")}`);
    }
  }

  console.log(`[portify init] Initialized porting workspace at ${dir}`);
  if (!localizationDecl) {
    console.log("[portify init] No localization declaration recorded (non-interactive, no --localization flag); validate/verify remain INCOMPLETE until one is declared.");
  } else if (localizationDecl.mode === "deferred") {
    console.log("[portify init] Localization decision explicitly deferred (recorded as mode \"deferred\"); validate/verify remain INCOMPLETE until it becomes translated or not_applicable.");
  }
}
