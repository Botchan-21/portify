/**
 * portify `recipegame.json` Generator (v2.1.0)
 *
 * Synthesizes a portable, zero-asset `recipegame.json` contract from `port-plan.json`,
 * `port-profile.json`, and optional `--source` probe results so end users can convert their
 * legally owned original copy (.zip, .rar, folder, or single file) into a shell-ready
 * Game Pack ZIP directly inside `portify-pack` (GitHub Pages browser converter).
 */

const SHELL_PRESETS = {
  capacitor: {
    shell_type: "rpgmv-webview",
    label: "Original PC RPG Maker MV/MZ folder or archive (.zip, .rar)",
    accepted_formats: ["zip", "rar", "folder"],
    must_exist: ["index.html"],
    any_of: ["js/rpg_core.js", "js/rmmz_core.js", "www/js/rpg_core.js", "www/js/rmmz_core.js"],
    exclude_globs: ["*.exe", "*.dll", "nw.pak", "icudtl.dat", "d3dcompiler_*.dll", "ffmpeg.dll"],
    max_texture_dim: 2048,
    import_hint: "Open the Android APK shell -> tap 'Import Game Pack' -> select the downloaded ZIP via Android SAF.",
  },
  godot: {
    shell_type: "godot-decoupled",
    label: "Original PC Godot game folder, .pck file, or archive (.zip, .rar)",
    accepted_formats: ["zip", "rar", "folder", "pck"],
    must_exist: [],
    any_of: ["*.pck"],
    exclude_globs: ["*.exe", "*.dll", "*.x86_64"],
    max_texture_dim: 2048,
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
    exclude_globs: ["*.exe", "*.dll", "steam_api*.dll"],
    max_texture_dim: 2048,
    import_hint: "Import the generated Game Pack ZIP into the GameMaker runner shell (or extract into PortMaster gamedata/).",
  },
  fna: {
    shell_type: "fna-monogame-sdl3",
    label: "Original XNA/FNA/MonoGame PC game folder or archive (.zip, .rar)",
    accepted_formats: ["zip", "rar", "folder"],
    must_exist: [],
    any_of: ["Content/*", "*.xnb", "FNA.dll", "MonoGame.Framework.dll"],
    exclude_globs: ["steam_api*.dll", "CSteamworks.dll", "d3d*.dll"],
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
    exclude_globs: ["*.exe", "*.dll", "lib/windows-*", "lib/py3-windows-*"],
    max_texture_dim: 2048,
    import_hint: "Import the Game Pack ZIP into the Ren'Py Android shell via SAF.",
  },
};

/**
 * Generate a schema-valid `recipegame.json` object for a portify project.
 */
export function generateRecipeGame({
  plan,
  profile,
  portifyVersion = "2.1.0",
  targetProfile = "tier-4gb-mid",
  webConverterUrl = "https://botchan-21.github.io/portify-pack/",
}) {
  const gameId = plan?.game_id || profile?.game?.id || "game";
  const gameTitle = plan?.game_title || plan?.packaging?.app_name || gameId;
  const sourcePlatform = plan?.source_platform || "windows-x64";
  const targetPlatform = plan?.target_platform || "android-arm64";
  const selectedPath = plan?.selected_path || "engine-runtime-swap";
  const palBase = plan?.pal_vfs?.pal_base || "sdl3";

  const isN64 = sourcePlatform.toLowerCase() === "n64";
  const isStaticRecomp = selectedPath === "static-recomp";
  const isConsole = /^(n64|psp|ps2|ps1|gc|wii|xbox360|3ds|nds|gba|nes|snes)$/.test(sourcePlatform.toLowerCase());

  const preset = SHELL_PRESETS[palBase] || null;

  let shellType = preset?.shell_type || (targetPlatform === "linux-arm64" ? "linux-arm64-portmaster" : `${selectedPath}-${palBase}`);
  let label =
    preset?.label ||
    (isN64
      ? "Original N64 ROM (.z64, .v64, .n64) or archive (.zip, .rar)"
      : isConsole
      ? `Original ${sourcePlatform.toUpperCase()} disc/ROM image (.iso, .bin, .cso, .zip, .rar)`
      : "Original game folder or archive (.zip, .rar)");

  let acceptedFormats = preset?.accepted_formats
    ? [...preset.accepted_formats]
    : isN64
    ? ["z64", "v64", "n64", "zip", "rar"]
    : isConsole
    ? ["iso", "bin", "cso", "pbp", "zip", "rar", "folder"]
    : ["zip", "rar", "folder"];

  const mustExist = preset?.must_exist ? [...preset.must_exist] : [];
  const anyOf = preset?.any_of ? [...preset.any_of] : [];
  const excludeGlobs = preset?.exclude_globs ? [...preset.exclude_globs] : ["*.exe", "steam_api*.dll"];

  const steps = [
    { op: "reject_drm" },
    { op: "validate_files" },
    {
      op: "normalize_paths",
      fix_backslash: true,
      lowercase_paths: false,
      strip_crlf_ext: [".tsv", ".csv", ".ini", ".cfg", ".sh"],
    },
  ];

  if (isN64) {
    steps.push({ op: "byteswap_n64" });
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
