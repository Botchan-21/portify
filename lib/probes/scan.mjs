/** Source probes: scan (split from lib/probes.mjs in v3.11.1 Phase C; behavior unchanged). */
import fs from "node:fs";
import path from "node:path";
import { readBytesAt, inspectPeArch, inspectPeDetails } from "../archive-elf.mjs";
import { walkFiles } from "./walk.mjs";
import { parseUnityVerTuple, verLt, inspectPckHeader, inspectGameMakerArchive, estimateSourceFootprint } from "./engine-archives.mjs";
import { detectXex, detectApkArm32Only } from "./console-formats.mjs";
import { detectPsPkg, isPsLicenseName, psPkgChecks } from "./ps-pkg.mjs";
import { probeConsoleImage } from "./console-image.mjs";

export function scanSourceGameDir(sourcePath) {
  if (!fs.existsSync(sourcePath)) {
    return {
      checks: [{ id: "doctor.source-scan", status: "fail", message: `Source path not found: ${sourcePath}` }],
      forceConditional: false,
    };
  }
  const st = fs.statSync(sourcePath);
  if (st.isFile()) {
    return probeConsoleImage(sourcePath);
  }

  const checks = [];
  const files = walkFiles(sourcePath, 6) // v3.10.1: default ignores own build artifacts (build/dist/.gradle);
  const rels = files.map((f) => path.relative(sourcePath, f).replace(/\\/g, "/"));
  const lowerRels = rels.map((r) => r.toLowerCase());

  const engines = [];
  const middlewares = [];

  // RPG Maker MV / MZ / XP / VX / VX Ace
  if (lowerRels.some((r) => r.endsWith("js/rpg_core.js"))) engines.push("RPG Maker MV");
  if (lowerRels.some((r) => r.endsWith("js/rmmz_core.js"))) engines.push("RPG Maker MZ");
  if (lowerRels.some((r) => r.endsWith("game.rgss3a"))) engines.push("RPG Maker VX Ace (RGSS3)");
  if (lowerRels.some((r) => r.endsWith("game.rgss2a"))) engines.push("RPG Maker VX (RGSS2)");
  if (lowerRels.some((r) => r.endsWith("game.rgssad"))) engines.push("RPG Maker XP (RGSS1)");

  // Godot 3 vs Godot 4 vs Wwise (.pck magic header inspection — never trust extension alone!)
  let godotMajorDetected = null;
  let godotMinorDetected = null;
  let godotEncrypted = false;
  const hasGodotMono = lowerRels.some((r) => r.includes("/data_") && r.endsWith(".dll")) ||
    lowerRels.some((r) => r.endsWith("godotsharp.dll") || r.includes(".godot/mono/"));
  for (let i = 0; i < files.length; i++) {
    if ((lowerRels[i].endsWith(".pck") && !lowerRels[i].endsWith("scene.pck")) || (!rels[i].includes("/") && lowerRels[i].endsWith(".exe"))) {
      const pck = inspectPckHeader(files[i]);
      if (pck.kind === "godot") {
        godotMajorDetected = pck.major;
        godotMinorDetected = pck.minor;
        if (pck.encrypted) godotEncrypted = true;
        const label = `Godot ${pck.engineVersion}${hasGodotMono ? " (.NET/Mono)" : ""} (PCK v${pck.packFormat})`;
        if (!engines.includes(label)) engines.push(label);
      } else if (pck.kind === "wwise" && !middlewares.includes("Audiokinetic Wwise")) {
        middlewares.push("Audiokinetic Wwise");
      }
    }
  }
  if (godotMajorDetected === 3) {
    checks.push({
      id: "doctor.godot3-runtime-mismatch",
      status: "warn",
      message: "Detected Godot 3.x PCK archive — do NOT use the Godot 4 starter shell (`godot4-decoupled`); pair with `godot3-decoupled` (16 KB-aligned Godot 3.6 Android template) or PortMaster `frt_3.x`.",
      repair_hint: "Initialize with `--template godot3` and build a 16 KB-aligned Godot 3.6 arm64-v8a template (NDK r28+).",
    });
  } else if (godotMajorDetected === 4 && hasGodotMono) {
    checks.push({
      id: "doctor.godot4-mono-abi",
      status: "warn",
      message: `Detected Godot 4.${godotMinorDetected ?? "x"} .NET/Mono C# assemblies — standard GDScript-only Godot template will fail to boot.`,
      repair_hint: "Match exact Godot 4.x .NET/Mono export template (`portify runtime match`) and ship arm64 .NET runtime.",
    });
  }
  let hasEncryptedArchive = false;
  if (godotEncrypted) {
    hasEncryptedArchive = true;
    checks.push({
      id: "doctor.encrypted-archive",
      status: "fail",
      message: "Godot GDPC archive has encryption flag set (pack_flags & 1) — encrypted commercial packs cannot be legally unpacked or runtime-swapped without developer permission.",
      repair_hint: "BLOCKED_PROVEN (legal): stop unless the user holds official unencrypted source/assets; do not attempt encryption bypass.",
    });
  }

  // Visual Novel Engines
  const isEntis = lowerRels.some((r) => /\.(noa|csx|eri|mio|mei)$/.test(r));
  const isKiriKiri = lowerRels.some((r) => r.endsWith(".xp3"));
  const isRenPy = lowerRels.some((r) => r.endsWith(".rpa") || r.endsWith("renpy/common"));
  const isNScripter = lowerRels.some((r) => r.endsWith(".nsa") || r.endsWith("nscript.dat") || r.endsWith("0.txt"));
  const isSiglus = lowerRels.some((r) => r.endsWith("scene.pck") || r.endsWith("seen.txt"));
  if (isEntis) engines.push("Entis GLS / Cotopha (VN)");
  if (isKiriKiri) engines.push("KiriKiri / KirikiriZ (VN)");
  if (isRenPy) engines.push("Ren'Py (VN)");
  if (isNScripter) engines.push("NScripter / ONScripter (VN)");
  if (isSiglus) engines.push("Siglus / RealLive (VN)");

  // Unity Mono vs Unity IL2CPP disambiguation
  const hasUnityData = lowerRels.some(
    (r) =>
      r.endsWith("/maindata") ||
      r === "maindata" ||
      r.endsWith("/globalgamemanagers") ||
      r === "globalgamemanagers" ||
      r.endsWith("/data.unity3d") ||
      r === "data.unity3d"
  );
  const isUnityIl2Cpp = lowerRels.some(
    (r) =>
      r.endsWith("gameassembly.dll") ||
      r.endsWith("libil2cpp.so") ||
      r.endsWith("il2cpp_data/metadata/global-metadata.dat")
  );
  const isUnityMono = !isUnityIl2Cpp && (lowerRels.some((r) => r.includes("managed/assembly-csharp.dll")) || hasUnityData);
  const isUnity = isUnityIl2Cpp || isUnityMono;

  if (isUnityIl2Cpp) {
    engines.push("Unity IL2CPP");
    checks.push({
      id: "doctor.unity-il2cpp-aot",
      status: "warn",
      message: "Unity IL2CPP build detected (GameAssembly.dll / global-metadata.dat). C# CIL `dnlib` StubPatcher is NOT applicable because game scripts are AOT-compiled native code.",
      repair_hint: "Do not attempt dnlib CIL patching; evaluate native symbol shims, Cpp2IL analysis + engine-rebuild, or embedded-emulator.",
    });
    const metaDatIdx = lowerRels.findIndex((r) => r.endsWith("global-metadata.dat"));
    if (metaDatIdx !== -1) {
      const mh = readBytesAt(files[metaDatIdx], 0, 8);
      if (mh.length >= 4 && mh.readUInt32LE(0) !== 0xfab11baf) {
        hasEncryptedArchive = true;
        checks.push({
          id: "doctor.unity-encrypted-metadata",
          status: "fail",
          message: `Unity global-metadata.dat has non-standard/encrypted magic (0x${mh.readUInt32LE(0).toString(16)}, expected 0xfab11baf) — encrypted IL2CPP metadata blocks clean porting.`,
          repair_hint: "BLOCKED_PROVEN (legal) for clean-room porting; do not attempt DRM/encryption bypass.",
        });
      }
    }
  } else if (isUnityMono) {
    engines.push("Unity Mono");
  }

  // Unreal Engine 4/5, GameMaker, XNA/FNA/MonoGame, Love2D
  const isUnreal = lowerRels.some(
    (r) => (r.includes("/content/paks/") && /\.(pak|utoc|ucas)$/.test(r)) || r.endsWith("ue4game.exe") || r.endsWith("unrealengine")
  );
  if (isUnreal) {
    engines.push("Unreal Engine");
    checks.push({
      id: "doctor.unreal-binary-only",
      status: "warn",
      message: "Unreal Engine binary build (.pak / IoStore) detected — engine-runtime-swap across desktop/mobile UE binaries has no known route without project C++/Blueprint source (FRONTIER for that path, not proven impossible).",
      repair_hint: "Use `engine-rebuild` if UE source project is available, or `embedded-emulator` / PC translation layer.",
    });
  }

  let gmInfo = null;
  const gmIdx = lowerRels.findIndex((r) => /(^|\/)(data\.win|game\.unx|game\.ios|game\.droid)$/.test(r));
  if (gmIdx !== -1) {
    gmInfo = inspectGameMakerArchive(files[gmIdx]);
    if (gmInfo) {
      const bcLabel = gmInfo.bytecodeVersion !== null ? `BC${gmInfo.bytecodeVersion}` : "GEN8";
      engines.push(`GameMaker (${gmInfo.mode.toUpperCase()} / ${bcLabel})`);
      if (gmInfo.mode === "yyc") {
        checks.push({
          id: "doctor.gamemaker-yyc-aot",
          status: "warn",
          message: `GameMaker archive '${rels[gmIdx]}' is YYC native C++ AOT (empty CODE chunk) — incompatible with VM bytecode runners (gmloader-next / libyoyo VM swap).`,
          repair_hint: "Do not use gamemaker-runner/gmloader-next VM swap; evaluate Box64/FEX translation on Tier-4 hardware or embedded-emulator.",
        });
      } else {
        checks.push({
          id: "doctor.gamemaker-vm",
          status: "pass",
          message: `GameMaker VM bytecode verified (${bcLabel}, ${gmInfo.codeEntryCount} scripts, ${gmInfo.texturePages} texture pages) — high feasibility via gamemaker-runner / gmloader-next.`,
        });
      }
    } else {
      const gmHead = readBytesAt(files[gmIdx], 0, 64).toString("ascii");
      if (gmHead.startsWith("FORM") && gmHead.includes("GEN8")) {
        engines.push("GameMaker (FORM/GEN8)");
      }
    }
  }

  if (lowerRels.some((r) => /(fna\.dll|monogame\.framework\.dll|microsoft\.xna\.framework\.dll)$/.test(r))) {
    engines.push("XNA / FNA / MonoGame");
  }
  if (lowerRels.some((r) => r.endsWith(".love")) || (lowerRels.includes("main.lua") && lowerRels.includes("conf.lua"))) {
    engines.push("LÖVE (Love2D)");
  }
  if (lowerRels.some((r) => r.endsWith("cmakelists.txt"))) engines.push("Native C/C++ (CMake)");

  // Commercial Audio/Video Middleware Probes (FMOD, Wwise, CRIWARE, Bink)
  if (lowerRels.some((r) => /(fmod|fmodstudio)[^/]*\.(dll|so|dylib)$/.test(r) || /\.(bank|fsb)$/.test(r))) {
    middlewares.push("FMOD");
  }
  if (lowerRels.some((r) => /aksoundengine[^/]*\.(dll|so)$/.test(r) || /\.bnk$/.test(r))) {
    if (!middlewares.includes("Audiokinetic Wwise")) middlewares.push("Audiokinetic Wwise");
  }
  if (lowerRels.some((r) => /\.(cpk|acb|awb|usm)$/.test(r) || /cri_(ware|mana|atom)/.test(r))) {
    middlewares.push("CRIWARE (ADX2/Sofdec2)");
  }
  if (lowerRels.some((r) => /\.(bik|bk2)$/.test(r) || /bink2?\w*\.dll$/.test(r))) {
    middlewares.push("RAD Bink Video");
  }

  checks.push({
    id: "doctor.source-engine",
    status: "pass",
    message: engines.length
      ? `Detected engine(s) in source: ${engines.join(", ")} (${files.length} files scanned)`
      : `Scanned ${files.length} files (custom/unknown engine)`,
  });

  if (middlewares.length > 0) {
    checks.push({
      id: "doctor.commercial-middleware",
      status: "warn",
      message: `Detected proprietary middleware: ${middlewares.join(", ")} — verify arm64-v8a 16 KB runtime library availability or transcode media streams in the PC Asset Cooker.`,
      repair_hint: "Audit arm64-v8a .so availability for FMOD/Wwise/CRIWARE or transcode .usm/.bik -> H.264 .mp4 and .acb/.fsb -> Opus/PCM.",
    });
  }

  // Generational console binary executables (DOL/REL, RPX, NSO/NRO, XBE, XEX, EBOOT.BIN/SELF, VPK, IPA)
  const consoleBins = [];
  for (let i = 0; i < files.length; i++) {
    const low = lowerRels[i];
    const isCandidate = /\.(dol|rel|rpx|rpl|nso|nro|nsp|xbe|xex|vpk|ipa)$/.test(low) || /eboot\.bin$/.test(low);
    if (!isCandidate) continue;
    let st; try { st = fs.statSync(files[i]); } catch { continue; }
    if (st.size < 16) continue;
    const head = readBytesAt(files[i], 0, Math.min(0x200, st.size));
    const probes = [
      detectDolRel, detectRpxRpl, detectNsoNroNsp, detectCia3dsNds,
      detectXbe, (f, h) => detectXex(h), detectEbootSelf, detectVpk, detectIpaMachO,
    ];
    for (const p of probes) {
      let r = null; try { r = p(files[i], head, st); } catch {}
      if (r && r.kind) {
        consoleBins.push({ rel: rels[i], ...r });
        break;
      }
    }
  }
  if (consoleBins.length > 0) {
    checks.push({
      id: "doctor.console-binaries",
      status: "pass",
      message: `Detected console binary executable(s): ${consoleBins.slice(0, 6).map((b) => `${b.rel} [${b.kind}]`).join("; ")}`,
    });
  }

  // Root .exe PE architecture & DRM wrapper section probe (SteamStub `.bind`, VMProtect, Denuvo, Themida)
  const exeArchs = [];
  const drmHits = [];
  const apkHits = [];
  for (let i = 0; i < files.length; i++) {
    const low = lowerRels[i];
    if (!rels[i].includes("/") && low.endsWith(".apk")) {
      const apk = detectApkArm32Only(files[i]);
      if (apk) apkHits.push(`${rels[i]}: ${apk.arm32Only ? "ARM32-only (armeabi-v7a)" : apk.abis.join(", ")}`);
    }
    if (!rels[i].includes("/") && lowerRels[i].endsWith(".exe")) {
      const pe = inspectPeDetails(files[i]);
      if (pe) {
        exeArchs.push(`${rels[i]} (${pe.arch}${pe.hasClrHeader ? "/CLR" : ""})`);
        if (pe.drmMarkers.length > 0) {
          drmHits.push(`${rels[i]}: ${pe.drmMarkers.join(", ")}`);
        }
      }
    }
  }
  if (exeArchs.length > 0) {
    checks.push({
      id: "doctor.pe-executables",
      status: "pass",
      message: `Detected Windows PE executable(s): ${exeArchs.slice(0, 5).join(", ")}`,
    });
  }
  if (apkHits.length > 0) {
    const arm32Only = apkHits.some((h) => h.includes("ARM32-only"));
    checks.push({
      id: "doctor.apk-abi",
      status: arm32Only ? "warn" : "pass",
      message: `Detected Android APK(s): ${apkHits.join("; ")}`,
      ...(arm32Only
        ? { repair_hint: "ARM32-only APK installs fail on Snapdragon 8 Elite (arm32 dropped). Use static-recomp (ARM32→ARM64) for clean revival, or keep android-armv7-legacy for older devices." }
        : {}),
    });
  }
  const hasDrm = drmHits.length > 0;
  if (hasDrm) {
    checks.push({
      id: "doctor.drm-encrypted-binary",
      status: "fail",
      message: `DRM wrapper detected in executable (${drmHits.join("; ")}) — stubbing steam_api DLLs will NOT bypass DRM, and DRM stripping is strictly prohibited.`,
      repair_hint: "BLOCKED_PROVEN (legal) on this SKU; switch to a DRM-free store release (e.g. GOG or itch.io) if available. Do not attempt DRM bypass.",
    });
  }

  // Japanese VN / Shift-JIS (CP932) encoding warning
  const hasNonAsciiNames = rels.some((r) => /[^\x00-\x7f]/.test(r));
  if (isEntis || isKiriKiri || isNScripter || isSiglus || hasNonAsciiNames) {
    checks.push({
      id: "doctor.encoding-shift-jis",
      status: "warn",
      message: "Japanese VN engine or non-ASCII filenames detected — verify Shift-JIS / CP932 -> UTF-8 conversion in VFS, archive reader, and text renderer.",
    });
  }

  // Deep Unity Binary Probe (supports Unity 4/5/2017–2023 + Unity 6 `6000.x` + UnityFS 64 KB header window)
  if (isUnity) {
    const metaIdx = lowerRels.findIndex(
      (r) =>
        r.endsWith("/globalgamemanagers") ||
        r === "globalgamemanagers" ||
        r.endsWith("/maindata") ||
        r === "maindata" ||
        r.endsWith("/data.unity3d") ||
        r === "data.unity3d"
    );
    let unityTup = null;
    if (metaIdx !== -1) {
      const head = readBytesAt(files[metaIdx], 0, 65536).toString("latin1");
      const vm = head.match(/\b((?:6000|20\d{2}|[45])\.\d+\.\d+[abfp]\d+)\b/);
      if (vm) {
        const verStr = vm[1];
        unityTup = parseUnityVerTuple(verStr);
        checks.push({ id: "doctor.unity-version", status: "pass", message: `Detected Unity version ${verStr} from ${rels[metaIdx]}` });
        if (unityTup && verLt(unityTup, [2017, 4, 0])) {
          checks.push({
            id: "doctor.unity-arm64-gap",
            status: "warn",
            message: `Unity ${verStr} (< 2017.4) has NO arm64-v8a Android runtime. Gate 1 Constraint Relaxation: Option A = keep arm64-v8a + 16 KB (embedded-emulator); Option B = explicitly relax to android-armv7-legacy (32-bit, 4 KB, legacy devices only) to unlock engine-runtime-swap.`,
          });
        } else if (unityTup && verLt(unityTup, [2022, 3, 56])) {
          checks.push({
            id: "doctor.unity-16kb-gap",
            status: "warn",
            message: `Unity ${verStr} (< 2022.3.56f1) lacks native 16 KB page alignment in stock Android player binaries.`,
          });
        }
      }
    }

    const shaderCandidates = files.filter((f, idx) =>
      /(sharedassets0\.assets|resources\.assets|maindata)$/i.test(lowerRels[idx])
    );
    let sawPcShader = false;
    let sawGlesShader = false;
    for (const sf of shaderCandidates) {
      const chunk = readBytesAt(sf, 0, 2 * 1024 * 1024).toString("latin1");
      if (/SubProgram\s+"(d3d9|d3d11|d3d11_9x)/i.test(chunk) || /\bDXBC\b/.test(chunk)) sawPcShader = true;
      if (/SubProgram\s+"(gles|gles3|vulkan)/i.test(chunk) || /#version\s+3\d\d\s+es/.test(chunk)) sawGlesShader = true;
    }
    if (sawPcShader && !sawGlesShader) {
      checks.push({
        id: "doctor.unity-dxbc-only",
        status: "warn",
        message: "PC-only Unity shaders detected (d3d9/d3d11/DXBC, 0 GLES/ESSL subprograms). Evaluate Unity Shader Fallback & Runtime Remapping in references/asset-shader-pipeline.md.",
      });
    } else if (sawGlesShader) {
      checks.push({ id: "doctor.unity-shaders", status: "pass", message: "Detected mobile GLES/ESSL/Vulkan shader SubPrograms in Unity assets." });
    }

    const ogvCount = lowerRels.filter((r) => r.endsWith(".ogv")).length;
    if (ogvCount > 0) {
      checks.push({
        id: "doctor.unity-movietexture-ogv",
        status: "warn",
        message: `Detected ${ogvCount} .ogv MovieTexture video(s) — Unity Android does not support desktop MovieTexture; convert to H.264 .mp4.`,
      });
    }
    let unityRawCount = 0;
    for (let i = 0; i < files.length; i++) {
      if (/\.(unity3d|assetbundle|bundle)$/i.test(lowerRels[i])) {
        if (readBytesAt(files[i], 0, 16).toString("ascii").startsWith("UnityRaw")) unityRawCount++;
      }
    }
    if (unityRawCount > 0) {
      checks.push({
        id: "doctor.unity-raw-bundles",
        status: "warn",
        message: `Detected ${unityRawCount} UnityRaw AssetBundle(s) — verify compression/memory budget on Android.`,
      });
    }
    const pluginDlls = [];
    for (let i = 0; i < files.length; i++) {
      if (lowerRels[i].includes("plugins/") && lowerRels[i].endsWith(".dll")) {
        const arch = inspectPeArch(files[i]);
        if (arch) pluginDlls.push(`${path.basename(files[i])} (${arch})`);
      }
    }
    if (pluginDlls.length > 0) {
      checks.push({
        id: "doctor.unity-native-plugins",
        status: "warn",
        message: `Native desktop DLLs in Plugins/: ${pluginDlls.slice(0, 8).join(", ")} — require ARM replacement or clean stubbing.`,
      });
    }
  }

  // RPG Maker MV/MZ traps
  const oggCount = lowerRels.filter((r) => r.endsWith(".ogg") || r.endsWith(".rpgmvo")).length;
  const m4aCount = lowerRels.filter((r) => r.endsWith(".m4a") || r.endsWith(".rpgmvm")).length;
  if ((engines.includes("RPG Maker MV") || engines.includes("RPG Maker MZ")) && oggCount > 0 && m4aCount === 0) {
    checks.push({
      id: "doctor.rpgmv-ogg-trap",
      status: "warn",
      message: `Found ${oggCount} .ogg audio files and 0 .m4a files! Override AudioManager.audioFileExt() on mobile to prevent 100% audio 404s.`,
    });
  }
  const plusPlugins = rels.filter((r) => /plugins\/.*\+.*\.js$/i.test(r));
  if (plusPlugins.length > 0) {
    checks.push({
      id: "doctor.rfc3986-plus-filenames",
      status: "warn",
      message: `Found ${plusPlugins.length} plugin(s) with '+' in filename (e.g. ${path.basename(plusPlugins[0])}). Use RFC 3986 Uri.decode, NOT URLDecoder.decode!`,
    });
  }
  if (lowerRels.some((r) => r.endsWith("disablemouse.js"))) {
    checks.push({
      id: "doctor.disable-mouse-plugin",
      status: "warn",
      message: "Detected DisableMouse.js — canvas taps will be ignored; overlay must inject keyboard/gamepad events.",
    });
  }
  if (lowerRels.some((r) => r.endsWith("srd_translationengine.js"))) {
    checks.push({
      id: "doctor.srd-process-shim",
      status: "warn",
      message: "Detected SRD_TranslationEngine.js — inject window.process = { versions: { 'node-webkit': '0.0.0' } } before js/plugins.js.",
    });
  }
  // NW.js require scan (v3.10.0): plugins/managers written for the NW.js
  // desktop runtime call require('fs') etc., which throws in WebView
  // (the Felvidek autosave crash). Pattern scan only: comments/strings
  // can false-positive, dynamic require can be missed.
  if (engines.includes("RPG Maker MV") || engines.includes("RPG Maker MZ")) {
    const nwPatterns = [
      /require\(\s*['"](?:fs|path|os|child_process|nw[^'"]*)['"]\s*\)/,
      /\bnw\.(?:Window|App|Shell|require)\b/,
      /process\.versions\[\s*['"]node-webkit['"]\s*\]/,
    ];
    const nwHits = [];
    rels.forEach((rel, idx) => {
      const lower = lowerRels[idx];
      const inScope = /(^|\/)js\/plugins\/[^/]+\.js$/.test(lower) || /(^|\/)js\/rpg_managers\.js$/.test(lower) || /(^|\/)js\/rmmz_managers\.js$/.test(lower);
      if (!inScope) return;
      let text = "";
      try {
        if (fs.statSync(files[idx]).size > 2 * 1024 * 1024) return;
        text = fs.readFileSync(files[idx], "utf8");
      } catch { return; }
      // The stock MV managers legitimately branch on node-webkit; only
      // flag managers when they also require() Node modules.
      const isManager = /_managers\.js$/.test(lower);
      const pats = isManager ? nwPatterns.slice(0, 2) : nwPatterns;
      if (pats.some((re) => re.test(text))) nwHits.push(path.basename(rel));
    });
    if (nwHits.length > 0) {
      checks.push({
        id: "doctor.rpgmv-nwjs-require",
        status: "warn",
        message: `NW.js/Node require pattern in ${nwHits.length} RPG Maker file(s): ${nwHits.slice(0, 6).join(", ")}${nwHits.length > 6 ? ` (+${nwHits.length - 6} more)` : ""}. require('fs')-style storage throws in WebView (autosave crash class). Pattern scan: comments/strings can false-positive; dynamically built require() can be missed.`,
        repair_hint: "Ship the storage bridge in templates/shells/rpgmv-webview/portify-rpgmv-shim.js (redirects StorageManager to WebView storage when require is unavailable) or patch the plugin; verify save/load/backup/autosave on device.",
      });
    }
  }
  const encryptedMv = lowerRels.filter((r) => r.endsWith(".rpgmvp") || r.endsWith(".rpgmvo")).length;
  if (encryptedMv > 0) {
    checks.push({
      id: "doctor.rpgmv-encrypted",
      status: "pass",
      message: `Detected ${encryptedMv} encrypted RPG Maker MV assets (.rpgmvp/.rpgmvo).`,
    });
  }
  if (lowerRels.some((r) => r.includes("steam_api"))) {
    checks.push({
      id: "doctor.steamworks-detected",
      status: "warn",
      message: "Detected Steamworks DLL in source — requires honest offline-Steam stub (SteamAPI_Init=false, RestartAppIfNecessary=false; never spoof ownership or bundle Steam emulators).",
      repair_hint: "Verify game launches without Steam client or use compliant offline stub in references/stubbing-kit.md; prefer GOG/itch.io DRM-free SKU when available.",
    });
  }
  const ddsCount = lowerRels.filter((r) => r.endsWith(".dds")).length;
  if (ddsCount > 0) {
    checks.push({
      id: "doctor.s3tc-dds-textures",
      status: "warn",
      message: `Detected ${ddsCount} .dds (likely S3TC/BCn) textures — schedule PC Asset Cooker transcoding to ASTC/ETC2/KTX2.`,
    });
  }

  // PlayStation PKG files inside a source directory: same rule as the
  // single-file probe. A decrypted dump (sce_sys/eboot) is not a PKG.
  const pkgIdx = lowerRels.findIndex((r) => r.endsWith(".pkg"));
  if (pkgIdx !== -1) {
    const pkgHead = readBytesAt(files[pkgIdx], 0, 0x100);
    const pkg = detectPsPkg(pkgHead);
    if (pkg) {
      const licensePresent = rels.some((r) => isPsLicenseName(r));
      const pkgSizeMb = (fs.statSync(files[pkgIdx]).size / (1024 * 1024)).toFixed(1);
      checks.push(
        ...psPkgChecks({
          base: rels[pkgIdx],
          sizeMb: pkgSizeMb,
          pkg,
          licensePresent,
        }).filter((c) => c.id !== "doctor.source-image")
      );
      if (!licensePresent) hasEncryptedArchive = true;
    }
  }

  const footprint = estimateSourceFootprint(files, lowerRels);
  const hasPcOnlyShaders = checks.some((c) => c.id === "doctor.unity-dxbc-only");
  const forceInfeasible = hasDrm || hasEncryptedArchive;

  return {
    checks,
    forceConditional: checks.some((c) => c.status === "warn"),
    forceInfeasible,
    meta: {
      engines,
      middlewares,
      hasGodotMono,
      godotMajor: godotMajorDetected,
      godotMinor: godotMinorDetected,
      gmMode: gmInfo?.mode || null,
      isUnityIl2Cpp,
      isUnreal,
      hasDrm,
      hasEncryptedArchive,
      hasPcOnlyShaders,
      footprint,
    },
  };
}
