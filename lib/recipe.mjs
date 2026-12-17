/**
 * portify `recipegame.json` Generator (v2.2.0)
 *
 * Synthesizes a portable, zero-asset `recipegame.json` contract from `port-plan.json`,
 * `port-profile.json`, and optional `--source` probe results so end users can convert their
 * legally owned original copy (.zip, .rar, folder, or single file) into a shell-ready
 * Game Pack ZIP directly inside `portify-pack` (https://botchan-21.github.io/portify-pack/).
 */

const SHELL_PRESETS = {
  capacitor: {
    shell_type: "rpgmv-webview",
    label: "Original PC RPG Maker MV/MZ folder or archive (.zip, .rar)",
    accepted_formats: ["zip", "rar", "folder"],
    must_exist: ["index.html"],
    any_of: ["js/rpg_core.js", "js/rmmz_core.js"],
    exclude_globs: [
      "*.exe",
      "*.dll",
      "*.pak",
      "*.bin",
      "icudtl.dat",
      "credits.html",
      "debug.log",
      "locales/**",
      "swiftshader/**",
    ],
    max_texture_dim: 2048,
    extra_pre_validate_steps: [{ op: "flatten_rpgmv_www", inject_shim: true }],
    import_hint: "Open the Android APK shell -> tap 'Import Game Pack' -> select the downloaded ZIP via Android SAF.",
  },
  godot: {
    shell_type: "godot-decoupled",
    label: "Original PC Godot game folder, .pck, self-contained .exe, or archive (.zip, .rar)",
    accepted_formats: ["zip", "rar", "folder", "pck", "exe"],
    must_exist: [],
    any_of: ["*.pck"],
    exclude_globs: ["*.exe", "*.dll", "*.x86_64"],
    max_texture_dim: 2048,
    extra_pre_validate_steps: [{ op: "carve_embedded_pck" }],
    import_hint: "Open the Godot decoupled APK shell -> import the generated Game Pack ZIP via SAF.",
  },
  "mkxp-z": {
    shell_type: "mkxpz-rgss3",
    label: "Original RPG Maker XP/VX/VX Ace folder or archive (.zip, .rar)",
    accepted_formats: ["zip", "rar", "folder", "rgss3a", "rgss2a", "rgssad"],
    must_exist: [],
    any_of: ["Game.rgss3a", "Game.rgss2a", "Game.rgssad", "Data/Scripts.rvdata2", "Data/Scripts.rxdata"],
    exclude_globs: ["*.exe", "RGSS*.dll", "steam_api*.dll"],
    max_texture_dim: 2048,
    import_hint: "Open the mkxp-z Android shell -> import the Game Pack ZIP via SAF (existing Save*.rvdata2 files are preserved).",
  },
  "gmloader-next": {
    shell_type: "gamemaker-runner",
    label: "Original GameMaker VM game folder, data.win/game.unx, or archive (.zip, .rar)",
    accepted_formats: ["zip", "rar", "folder", "win", "unx", "droid"],
    must_exist: [],
    any_of: ["data.win", "game.unx", "game.droid", "game.ios"],
    exclude_globs: ["*.exe", "*.dll", "steam_api*.dll", "options.ini"],
    max_texture_dim: 2048,
    extra_post_validate_steps: [{ op: "remap_gmloader", assets_prefix: "assets" }],
    import_hint: "Import the generated Game Pack ZIP into the GameMaker runner shell (or place as gamedata/game.port for gmloader-next).",
  },
  fna: {
    shell_type: "fna-monogame-sdl3",
    label: "Original XNA/FNA/MonoGame PC game folder or archive (.zip, .rar)",
    accepted_formats: ["zip", "rar", "folder"],
    must_exist: [],
    any_of: ["Content/**", "*.xnb", "FNA.dll", "MonoGame.Framework.dll"],
    exclude_globs: ["steam_api*.dll", "CSteamworks.dll", "d3d*.dll", "SDL2.dll", "FAudio.dll", "FNA3D.dll"],
    max_texture_dim: 2048,
    import_hint: "Import the Game Pack ZIP into the FNA/MonoGame Android shell (or PortMaster gamedata/).",
  },
  love2d: {
    shell_type: "love2d-decoupled",
    label: "Original LÖVE (.love) file, Lua folder, or archive (.zip, .rar)",
    accepted_formats: ["zip", "rar", "folder", "love"],
    must_exist: [],
    any_of: ["*.love", "main.lua"],
    exclude_globs: ["*.exe", "*.dll"],
    max_texture_dim: 2048,
    import_hint: "Import the Game Pack ZIP into the LÖVE Android shell via SAF.",
  },
  renpy: {
    shell_type: "renpy-decoupled",
    label: "Original Ren'Py game folder (game/) or archive (.zip, .rar)",
    accepted_formats: ["zip", "rar", "folder", "rpa"],
    must_exist: [],
    any_of: ["game/*.rpa", "game/*.rpy", "game/*.rpyc", "*.rpa"],
    exclude_globs: ["*.exe", "*.dll", "lib/windows-*/**", "lib/py3-windows-*/**"],
    max_texture_dim: 2048,
    import_hint: "Import the Game Pack ZIP into the Ren'Py Android shell via SAF.",
  },
};

function inferPresetKeyFromSource(sourceScan, palBase) {
  if (SHELL_PRESETS[palBase]) return palBase;
  const eng = (sourceScan?.meta?.engines || []).join(" ").toLowerCase();
  if (!eng) return null;
  if (eng.includes("rpg maker mv") || eng.includes("rpg maker mz")) return "capacitor";
  if (eng.includes("rgss")) return "mkxp-z";
  if (eng.includes("godot")) return "godot";
  if (eng.includes("gamemaker")) return "gmloader-next";
  if (eng.includes("fna") || eng.includes("monogame") || eng.includes("xna")) return "fna";
  if (eng.includes("love") || eng.includes("löve")) return "love2d";
  if (eng.includes("ren'py")) return "renpy";
  return null;
}

/**
 * Generate a schema-valid `recipegame.json` object for a portify project.
 */
export function generateRecipeGame({
  plan,
  profile,
  sourceScan = null,
  portifyVersion = "2.2.0",
  targetProfile = "tier-4gb-mid",
  webConverterUrl = "https://botchan-21.github.io/portify-pack/",
}) {
  const gameId = plan?.game_id || profile?.game?.id || "game";
  const gameTitle = plan?.game_title || plan?.packaging?.app_name || gameId;
  const sourcePlatform = plan?.source_platform || "windows-x64";
  const targetPlatform = plan?.target_platform || "android-arm64";
  const selectedPath = plan?.selected_path || "engine-runtime-swap";
  const palBase = plan?.pal_vfs?.pal_base || "sdl3";

  const srcLow = sourcePlatform.toLowerCase();
  const isN64 = srcLow === "n64";
  const isOpticalConsole = /^(ps1|ps2|psp|saturn|dc|dreamcast|gc|wii|segacd)$/.test(srcLow);
  const isCartridgeConsole = /^(n64|nes|snes|gba|nds|3ds|md|genesis)$/.test(srcLow);
  const isConsole = isOpticalConsole || isCartridgeConsole || srcLow === "xbox360";
  const isStaticRecomp = selectedPath === "static-recomp";

  const presetKey = inferPresetKeyFromSource(sourceScan, palBase);
  const preset = presetKey ? SHELL_PRESETS[presetKey] : null;

  let shellType = preset?.shell_type || (targetPlatform === "linux-arm64" ? "linux-arm64-portmaster" : `${selectedPath}-${palBase}`);
  if (presetKey === "godot" && sourceScan?.meta?.godotMajor === 3) {
    shellType = "godot3-decoupled";
  }

  const label =
    preset?.label ||
    (isN64
      ? "Original N64 ROM (.z64, .v64, .n64) or archive (.zip, .rar)"
      : isOpticalConsole
      ? `Original ${sourcePlatform.toUpperCase()} optical disc image (.iso, .bin, .cue, .cso, .chd, .zip, .rar)`
      : isConsole
      ? `Original ${sourcePlatform.toUpperCase()} ROM/image (.zip, .rar)`
      : "Original game folder or archive (.zip, .rar)");

  const acceptedFormats = preset?.accepted_formats
    ? [...preset.accepted_formats]
    : isN64
    ? ["z64", "v64", "n64", "zip", "rar"]
    : isOpticalConsole
    ? ["iso", "bin", "cue", "cso", "chd", "pbp", "zip", "rar", "folder"]
    : isConsole
    ? ["zip", "rar", "folder"]
    : ["zip", "rar", "folder"];

  const mustExist = preset?.must_exist ? [...preset.must_exist] : [];
  const anyOf = preset?.any_of ? [...preset.any_of] : [];
  const excludeGlobs = preset?.exclude_globs ? [...preset.exclude_globs] : ["*.exe", "steam_api*.dll"];

  const steps = [{ op: "reject_drm" }];
  if (preset?.extra_pre_validate_steps) {
    for (const s of preset.extra_pre_validate_steps) steps.push({ ...s });
  }
  steps.push({ op: "validate_files" });
  if (preset?.extra_post_validate_steps) {
    for (const s of preset.extra_post_validate_steps) steps.push({ ...s });
  }
  if (isOpticalConsole) {
    steps.push({ op: "verify_disc_geometry" });
  }
  steps.push({
    op: "normalize_paths",
    fix_backslash: true,
    lowercase_paths: false,
    strip_crlf_ext: [".tsv", ".csv", ".ini", ".cfg", ".sh"],
  });

  if (isN64) {
    steps.push({ op: "byteswap_n64" });
  }
  if (isCartridgeConsole) {
    steps.push({ op: "apply_clean_patch" });
  }

  const maxTexDim =
    targetProfile === "tier-1gb-handheld"
      ? 1024
      : targetProfile === "tier-8gb-flagship"
      ? 4096
      : preset?.max_texture_dim || 2048;

  if (!isConsole) {
    steps.push({ op: "downscale_png", max_texture_dim: maxTexDim });
  }

  const packFilename = `${gameId.replace(/[^a-z0-9_-]/gi, "-").toLowerCase()}-portify-pack.zip`;
  steps.push({ op: "emit_manifest", target_profile: targetProfile });
  steps.push({ op: "pack_zip", output_name: packFilename });

  const importHint =
    preset?.import_hint ||
    (targetPlatform === "linux-arm64"
      ? `Extract ${packFilename} into your PortMaster ports/${gameId}/gamedata/ directory.`
      : `Open ${gameTitle} APK shell on Android -> tap 'Import Game Pack' -> select ${packFilename} via SAF.`);

  return {
    schema_version: "1.0",
    portify_version: portifyVersion,
    generated_at: new Date().toISOString(),
    game_id: gameId,
    game_title: gameTitle,
    source_platform: sourcePlatform,
    target_platform: targetPlatform,
    selected_path: selectedPath,
    web_converter_url: webConverterUrl,
    shell: {
      package_name: plan?.packaging?.package_name || `id.portify.${gameId.replace(/[^a-z0-9]/gi, "").toLowerCase()}`,
      shell_type: shellType,
      min_shell_version: "1.0.0",
      game_abi_version: isStaticRecomp ? 1 : null,
      requires_native_recomp_so: isStaticRecomp,
      ...(isStaticRecomp
        ? {
            native_recomp_note:
              "Static-recomp ports convert game assets in browser, but native recompiled code (lib<game>_code.so) must be built with the port's PC/NDK recompiler script.",
          }
        : {}),
    },
    ...(plan?.source_identity
      ? {
          source_identity: {
            title_id: plan.source_identity.title_id,
            region: plan.source_identity.region,
            revision: plan.source_identity.revision,
            expected_hashes: plan.source_identity.expected_hashes,
            required_branch_or_update: plan.source_identity.required_branch_or_update,
          },
        }
      : {}),
    ...(plan?.collection
      ? {
          collection: {
            title: plan.collection.title,
            shared_runtime: plan.collection.shared_runtime,
            games: plan.collection.games,
          },
        }
      : {}),
    input: {
      label,
      accepted_formats: acceptedFormats,
      auto_strip_root_folder: true,
      case_insensitive_match: true,
      must_exist: mustExist,
      any_of: anyOf,
      optional_files: [],
      exclude_globs: excludeGlobs,
    },
    steps,
    output: {
      pack_filename: packFilename,
      format: "zip",
      target_profile: targetProfile,
      import_hint: importHint,
    },
  };
}
