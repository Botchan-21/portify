/** `portify verify` headless lane (split from commands/verify.mjs in v3.11.1 Phase C; behavior unchanged).
 * Mutates checks/required in place, exactly as the inline branch did. */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execToolSync } from "../../lib/exec-tool.mjs";
import { readJsonSafe } from "../../lib/schema.mjs";
import { listZipEntries, extractZipEntries, inspectElfFile, auditElfDependencyClosure } from "../../lib/archive-elf.mjs";
import { walkFiles, detectCommercialBinaryMagic } from "../../lib/probes.mjs";
import { inspectContainerIndex } from "../../lib/container-index.mjs";
import { auditLinuxArm64PortMasterShell, detectSteamEmulatorArtifacts } from "../../lib/tooling.mjs";
import { EXEC_MAX_BUFFER, GENERIC_APP_NAMES, COMMERCIAL_ASSET_REGEX, GENERIC_BINARY_EXT_REGEX, CLEAN_SHELL_IGNORED_DIRS, resolveTool } from "../_shared.mjs";

export function runHeadlessLane({ args, projectDir, plan, checks, required, apkPath, apkSha }) {
  const isAndroidTarget = plan && (plan.target_platform === "android-arm64" || plan.target_platform === "android-armv7-legacy");
  const isLegacy32 = plan && plan.target_platform === "android-armv7-legacy";
  const minSdk = plan?.packaging?.min_sdk ?? 26;

  // v3.0.0 source_identity manifest check (strict dump pinning)
  if (plan?.source_identity) {
    const si = plan.source_identity;
    const siErrs = [];
    if (si.expected_hashes) {
      for (const [algo, val] of Object.entries(si.expected_hashes)) {
        if (algo === "sha256" && !/^[0-9a-f]{64}$/i.test(val)) siErrs.push(`sha256 '${val}' malformed`);
        if (algo === "sha1" && !/^[0-9a-f]{40}$/i.test(val)) siErrs.push(`sha1 '${val}' malformed`);
        if (algo === "crc32" && !/^[0-9a-f]{8}$/i.test(val)) siErrs.push(`crc32 '${val}' malformed`);
      }
    }
    checks.push({
      id: "verify.source-identity",
      status: siErrs.length ? "fail" : "pass",
      message: siErrs.length
        ? `Invalid source_identity hashes: ${siErrs.join("; ")}`
        : `source_identity declared (title_id=${si.title_id || "-"}, region=${si.region || "-"}, revision=${si.revision || "-"})`,
    });
  }

  // v3.0.0 ARM32-only libs gate already handled above with required.push("verify.arm32-only-libs")

  // 1. Original APK branding check
  if (isAndroidTarget) {
    required.push("verify.apk-branding");
    const appName = (plan.packaging?.app_name || "").trim();
    const iconSource = (plan.packaging?.icon_source || "").trim();
    if (!appName || GENERIC_APP_NAMES.has(appName.toLowerCase())) {
      checks.push({
        id: "verify.apk-branding",
        status: "fail",
        message: `packaging.app_name ('${appName || "missing"}') must be the original game title, not a generic placeholder`,
      });
    } else if (!iconSource) {
      checks.push({
        id: "verify.apk-branding",
        status: "warn",
        message: `packaging.app_name='${appName}' set, but packaging.icon_source is missing (APK must use original game icon)`,
      });
    } else {
      checks.push({
        id: "verify.apk-branding",
        status: "pass",
        message: `Original APK branding configured: app_name='${appName}', icon_source='${iconSource}'`,
      });
    }
  }

  if (isLegacy32) {
    checks.push({
      id: "verify.legacy-armv7-relaxation",
      status: "warn",
      message: "Target is android-armv7-legacy (32-bit, 4 KB page size). Incompatible with 64-bit-only and 16 KB-only devices.",
    });
  }

  // 2. Strict clean-shell commercial asset check
  let apkEntries = null;
  if (apkPath && fs.existsSync(apkPath)) {
    try {
      apkEntries = listZipEntries(apkPath);
    } catch (err) {
      checks.push({ id: "verify.apk-zip-parse", status: "fail", message: `Invalid APK/ZIP structure: ${err.message}` });
    }
  }

  // v3.10.1: container-index verification, required for Android
  // headless. Bundled mode no longer skips APK contents, and headless
  // without the final APK is INCOMPLETE, never PASSED without artifact.
  if (isAndroidTarget) {
    required.push("verify.container-index");
    if (!apkPath || !fs.existsSync(apkPath)) {
      checks.push({
        id: "verify.container-index",
        status: "warn",
        message: "No --apk supplied: headless cannot verify the final artifact's container index, so the verdict is INCOMPLETE (boot also untested)",
        repair_hint: "Pass --apk <final.apk>; two field ports passed headless without artifact checks and force-closed on device.",
      });
    } else {
      const ci = inspectContainerIndex(apkPath, { plan, deep: Boolean(args.deep) });
      checks.push({
        id: "verify.container-index",
        status: ci.status,
        message: ci.summary,
        ...(ci.repair_hint ? { repair_hint: ci.repair_hint } : {}),
      });
    }
  }

  // v3.0.0 ARM32-only libs detection: armeabi-v7a present without arm64-v8a on an arm64 target
  if (apkEntries && plan?.target_platform === "android-arm64") {
    const hasV7a = apkEntries.some((e) => /^lib\/armeabi-v7a\/.+\.so$/i.test(e.name));
    const hasV8a = apkEntries.some((e) => /^lib\/arm64-v8a\/.+\.so$/i.test(e.name));
    if (hasV7a && !hasV8a) {
      required.push("verify.arm32-only-libs");
      checks.push({
        id: "verify.arm32-only-libs",
        status: "fail",
        message: "APK contains only armeabi-v7a native libs (no arm64-v8a) — installs fail on Snapdragon 8 Elite and other ARM32-dropped SoCs.",
        repair_hint: "Recompile native code ARM32→ARM64 via static-recomp, or target android-armv7-legacy for legacy 32-bit devices only.",
      });
    } else if (hasV7a && hasV8a) {
      checks.push({ id: "verify.arm32-only-libs", status: "pass", message: "APK ships both armeabi-v7a and arm64-v8a native libs" });
    }
  }

  // v3.11.0: dex-only shell marker. No native libs at all means arm64
  // native runtime was never exercised; label it instead of letting a
  // dex-only APK look arm64-proven. Warn only: WebView shells are a
  // legitimate shape, the label is the honesty.
  if (apkEntries && plan?.target_platform === "android-arm64") {
    const nativeLibs = apkEntries.filter((e) => /^lib\/.+\.so$/i.test(e.name));
    const arm64Libs = nativeLibs.filter((e) => /^lib\/arm64-v8a\/.+\.so$/i.test(e.name));
    checks.push({
      id: "verify.arm64-runtime",
      status: arm64Libs.length > 0 ? "pass" : "warn",
      message: arm64Libs.length > 0
        ? `APK ships ${arm64Libs.length} arm64-v8a native lib(s); arm64 runtime still requires a device/AVD lane to prove loading`
        : nativeLibs.length === 0
          ? "dex-only: arm64 native runtime untested (APK ships no .so; WebView/dex shell only)"
          : "APK ships native libs but none for arm64-v8a: arm64 native runtime untested",
    });
  }

  // v3.0.0 recomp-progress.json validation (if present in project)
  const rpPath = path.join(projectDir, "recomp-progress.json");
  if (fs.existsSync(rpPath)) {
    const rpRes = readJsonSafe(rpPath);
    if (rpRes.ok) {
      const p = rpRes.data;
      const rpErrs = [];
      const total = Number(p.total_functions || 0);
      const rec = Number(p.recompiled_functions || 0);
      const ver = Number(p.verified_functions || 0);
      const fb = Number(p.fallback_functions || 0);
      if (rec + fb > total) rpErrs.push(`recompiled(${rec})+fallback(${fb}) > total(${total})`);
      if (ver > rec) rpErrs.push(`verified(${ver}) > recompiled(${rec})`);
      checks.push({
        id: "verify.recomp-progress",
        status: rpErrs.length ? "fail" : "pass",
        message: rpErrs.length
          ? `recomp-progress.json inconsistent: ${rpErrs.join("; ")}`
          : `recomp-progress.json consistent (${rec}/${total} recompiled, ${ver} verified, ${fb} fallback)`,
      });
    } else {
      checks.push({ id: "verify.recomp-progress", status: "fail", message: `Invalid recomp-progress.json: ${rpRes.error}` });
    }
  }

  if (plan && plan.packaging && plan.packaging.mode === "decoupled-shell") {
    required.push("verify.clean-shell-assets");
    const shellDir = args["shell-dir"]
      ? path.resolve(args["shell-dir"])
      : plan.packaging.shell_dir
      ? path.resolve(projectDir, plan.packaging.shell_dir)
      : projectDir;

    if (!fs.existsSync(shellDir) || !fs.statSync(shellDir).isDirectory()) {
      checks.push({
        id: "verify.clean-shell-assets",
        status: "fail",
        message: `Shell directory does not exist: ${shellDir}`,
        repair_hint: "Check --shell-dir or port-plan.json -> packaging.shell_dir for typos.",
      });
    } else {
      const files = walkFiles(shellDir, Infinity, 0, [], CLEAN_SHELL_IGNORED_DIRS);
      const forbidden = [];
      for (const f of files) {
        const rel = path.relative(shellDir, f).replace(/\\/g, "/");
        if (COMMERCIAL_ASSET_REGEX.test(f)) {
          forbidden.push(rel);
        } else if (GENERIC_BINARY_EXT_REGEX.test(f)) {
          const magic = detectCommercialBinaryMagic(f);
          if (magic) forbidden.push(`${rel} [${magic}]`);
        }
      }
      checks.push({
        id: "verify.clean-shell-assets",
        status: forbidden.length ? "fail" : "pass",
        message: forbidden.length
          ? `Commercial/binary game files found in shell dir (${shellDir}): ${forbidden.slice(0, 10).join(", ")}`
          : `Zero commercial/binary game archives bundled in shell dir (${path.relative(projectDir, shellDir) || "."})`,
        ...(forbidden.length ? { repair_hint: "Remove commercial ROMs/ISOs/archives from the decoupled-shell directory." } : {}),
      });

      // PortMaster ethical DRM compliance gate: block Steam emulators / DRM-bypass tools
      const drmTools = detectSteamEmulatorArtifacts(files.map((f) => path.relative(shellDir, f).replace(/\\/g, "/")));
      if (drmTools.length > 0) {
        required.push("verify.clean-drm-compliance");
        checks.push({
          id: "verify.clean-drm-compliance",
          status: "fail",
          message: `Forbidden DRM-bypass / Steam-emulator tooling detected in shell dir: ${drmTools.join(", ")}`,
          repair_hint: "Remove Steam emulator / DRM-stripping tools; use compliant offline-Steam stubs (SteamAPI_Init=false) or DRM-free SKU.",
        });
      }

      // PortMaster linux-arm64 packaging hygiene gate (LF endings, zero symlinks, <90MB, licenses)
      if (plan.target_platform === "linux-arm64") {
        const pmChecks = auditLinuxArm64PortMasterShell(shellDir);
        for (const pc of pmChecks) {
          if (pc.status === "fail" || pc.id === "verify.linux-arm64-symlinks" || pc.id === "verify.linux-arm64-lf-scripts") {
            required.push(pc.id);
          }
          checks.push(pc);
        }
      }
    }

    if (apkPath && fs.existsSync(apkPath)) {
      required.push("verify.clean-shell-apk-entries");
      if (!apkEntries) {
        checks.push({ id: "verify.clean-shell-apk-entries", status: "fail", message: "Could not inspect APK ZIP entries" });
      } else {
        const badApk = apkEntries.filter((e) => COMMERCIAL_ASSET_REGEX.test(e.name)).map((e) => e.name);
        checks.push({
          id: "verify.clean-shell-apk-entries",
          status: badApk.length ? "fail" : "pass",
          message: badApk.length
            ? `Commercial game files found inside decoupled-shell APK: ${badApk.slice(0, 8).join(", ")}`
            : `Inspected ${apkEntries.length} APK ZIP entries — zero commercial game archives leaked`,
        });
      }
    }
  }

  // 3. Pure-Node ELF64/ELF32 16 KB LOAD alignment, TEXTREL & Android 10 statx inspection (+ llvm-objdump cross-check)
  let soFiles = [];
  let tempSoDir = null;
  if (args["so-dir"]) {
    soFiles = walkFiles(path.resolve(args["so-dir"]), 4, 0, [], CLEAN_SHELL_IGNORED_DIRS).filter((f) => f.endsWith(".so"));
  } else if (apkPath && fs.existsSync(apkPath) && apkEntries) {
    try {
      tempSoDir = fs.mkdtempSync(path.join(os.tmpdir(), "portify-so-"));
      const abiPattern = isLegacy32 ? /^lib\/armeabi-v7a\/.+\.so$/i : /^lib\/arm64-v8a\/.+\.so$/i;
      soFiles = extractZipEntries(apkPath, (e) => abiPattern.test(e.name), tempSoDir);
    } catch (err) {
      checks.push({ id: "verify.16kb-elf", status: "fail", message: `Failed to auto-extract .so from APK: ${err.message}` });
    }
  }

  if (args["so-dir"] || apkPath) {
    if (!isLegacy32) required.push("verify.16kb-elf");
    if (soFiles.length === 0) {
      checks.push({
        id: "verify.16kb-elf",
        status: isLegacy32 ? "skip" : "warn",
        message: apkPath
          ? `No native .so found inside ${path.basename(apkPath)} (pure Dalvik/DEX/WebView APK or missing arm64 native libs)`
          : `No .so files found in ${args["so-dir"]}`,
      });
    } else {
      const unaligned = [];
      const textrelLibs = [];
      const statxLibs = [];
      const objdumpBin = resolveTool("llvm-objdump");

      for (const so of soFiles) {
        const elf = inspectElfFile(so);
        const base = path.basename(so);
        if (!elf.valid) {
          unaligned.push(`${base} (${elf.error})`);
          continue;
        }
        if (!elf.aligned16Kb) {
          const reason = !elf.congruent16Kb
            ? `non-16KB congruent p_vaddr/p_offset`
            : `align=0x${elf.minLoadAlign.toString(16)}`;
          unaligned.push(`${base} (${reason})`);
        }
        if (elf.hasTextrel) textrelLibs.push(base);
        if (elf.importsStatx && minSdk <= 29) statxLibs.push(base);

        // Optional secondary check with NDK llvm-objdump when installed on host
        if (objdumpBin && elf.aligned16Kb) {
          try {
            const out = execToolSync(objdumpBin, ["-p", so], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: EXEC_MAX_BUFFER }).toString();
            const loads = out.split(/\r?\n/).filter((l) => l.includes("LOAD"));
            if (loads.length === 0 || loads.some((l) => !/2\*\*(14|15|16)\b/.test(l))) {
              unaligned.push(`${base} (llvm-objdump <2**14)`);
            }
          } catch {}
        }
      }

      checks.push({
        id: "verify.16kb-elf",
        status: unaligned.length ? (isLegacy32 ? "warn" : "fail") : "pass",
        message: unaligned.length
          ? `ELF PT_LOAD alignment < 16 KB (0x4000): ${unaligned.join(", ")}`
          : `All ${soFiles.length} .so libraries aligned to >= 16 KB (pure-Node ELF${objdumpBin ? " + llvm-objdump" : ""})`,
        ...(unaligned.length ? { repair_hint: "Recompile all native .so libraries with NDK r28+ or -Wl,-z,max-page-size=16384." } : {}),
      });

      required.push("verify.elf-hardening");
      const hardenErrs = [];
      if (textrelLibs.length) hardenErrs.push(`TEXTREL relocations banned on Android API 23+: ${textrelLibs.join(", ")}`);
      if (statxLibs.length) hardenErrs.push(`imports statx() in .dynsym with min_sdk=${minSdk} (Android 10 SIGSYS): ${statxLibs.join(", ")}`);
      checks.push({
        id: "verify.elf-hardening",
        status: hardenErrs.length ? "fail" : "pass",
        message: hardenErrs.length
          ? hardenErrs.join(" | ")
          : `All ${soFiles.length} .so libraries clean of DT_TEXTREL and forbidden seccomp symbols`,
        ...(hardenErrs.length ? { repair_hint: "Compile all native libraries with -fPIC and -DBOOST_FILESYSTEM_DISABLE_STATX (when min_sdk <= 29)." } : {}),
      });

      // v2.0.0 PortMaster-inspired ELF DT_NEEDED dependency closure, versioned SONAME & host-library anti-poisoning gate
      const depAudit = auditElfDependencyClosure(soFiles, plan?.target_platform || "android-arm64");
      required.push("verify.elf-dependency-closure");
      checks.push({
        id: "verify.elf-dependency-closure",
        status: depAudit.missingDeps.length ? "fail" : "pass",
        message: depAudit.missingDeps.length
          ? `Unresolved ELF DT_NEEDED dependencies: ${depAudit.missingDeps.slice(0, 8).map((d) => `${d.file} -> ${d.needed}`).join(", ")}`
          : `All ELF DT_NEEDED dependencies resolved cleanly across ${depAudit.inspectedCount} library(ies) + target OS public ABI`,
        ...(depAudit.missingDeps.length
          ? { repair_hint: "Bundle missing arm64 .so (e.g. libc++_shared.so) or statically link non-system dependencies." }
          : {}),
      });
      if (depAudit.versionedSonames.length > 0) {
        required.push("verify.elf-versioned-soname");
        checks.push({
          id: "verify.elf-versioned-soname",
          status: "fail",
          message: `Android-incompatible versioned SONAME(s) in DT_NEEDED: ${depAudit.versionedSonames.slice(0, 6).map((d) => `${d.file} -> ${d.needed}`).join(", ")}`,
          repair_hint: "Strip version suffixes (e.g. patchelf --replace-needed libfoo.so.1 libfoo.so) because Android PackageManager drops .so.<N> files.",
        });
      }
      if (depAudit.poisonedLibs.length > 0) {
        required.push("verify.elf-host-poisoning");
        checks.push({
          id: "verify.elf-host-poisoning",
          status: "fail",
          message: `Host-managed system/GPU libraries bundled in package: ${depAudit.poisonedLibs.map((p) => `${p.file} (${p.reason})`).join("; ")}`,
          repair_hint: "Remove host-owned GPU/libc/SDL libraries from the package; link dynamically against target OS/CFW libraries.",
        });
      }
    }
  } else {
    checks.push({
      id: "verify.16kb-elf",
      status: "skip",
      message: "Pass --so-dir <dir> or --apk <file.apk> to run pure-Node ELF 16 KB / TEXTREL / statx check",
    });
  }
  if (tempSoDir) fs.rmSync(tempSoDir, { recursive: true, force: true });

  // 4. APK 16 KB ZIP offset alignment, apksigner verify & aapt2 binary branding
  if (apkPath) {
    if (!isLegacy32) required.push("verify.16kb-apk");
    const zipalignBin = resolveTool("zipalign");
    const allArm64Sos = (apkEntries || []).filter((e) => /^lib\/arm64-v8a\/.+\.so$/i.test(e.name));
    const compressedSos = allArm64Sos.filter((e) => e.method !== 0).map((e) => e.name);
    const storedSos = allArm64Sos.filter((e) => e.method === 0);
    const badZipOffsets = storedSos.filter((e) => e.dataOffset < 0 || e.dataOffset % 16384 !== 0).map((e) => e.name);

    if (compressedSos.length > 0 && !isLegacy32) {
      checks.push({
        id: "verify.16kb-apk",
        status: "fail",
        message: `arm64-v8a .so entries are DEFLATE-compressed inside APK (fails mmap/install on Android 15+ with extractNativeLibs=false): ${compressedSos.slice(0, 6).join(", ")}`,
        repair_hint: "Set jniLibs.useLegacyPackaging = false (store .so uncompressed) and run `zipalign -P 16 -f 4` before signing.",
      });
    } else if (zipalignBin) {
      try {
        execToolSync(zipalignBin, ["-v", "-c", "-P", "16", "4", apkPath], { stdio: "pipe", maxBuffer: EXEC_MAX_BUFFER });
        checks.push({
          id: "verify.16kb-apk",
          status: badZipOffsets.length ? "fail" : "pass",
          message: badZipOffsets.length
            ? `Uncompressed .so inside APK not aligned to 16 KB ZIP offset: ${badZipOffsets.join(", ")}`
            : `zipalign -P 16 & ZIP .so 16 KB page offsets verified for ${path.basename(apkPath)}`,
        });
      } catch {
        checks.push({
          id: "verify.16kb-apk",
          status: isLegacy32 ? "warn" : "fail",
          message: `zipalign -P 16 failed for ${path.basename(apkPath)}`,
          repair_hint: "Run `zipalign -P 16 -f 4 input.apk aligned.apk` before `apksigner sign`.",
        });
      }
    } else if (apkEntries) {
      if (badZipOffsets.length > 0) {
        checks.push({
          id: "verify.16kb-apk",
          status: isLegacy32 ? "warn" : "fail",
          message: `Pure-Node ZIP check found uncompressed .so misaligned to 16 KB boundary: ${badZipOffsets.join(", ")}`,
          repair_hint: "Align uncompressed native libraries to 16384-byte boundaries using `zipalign -P 16 4`.",
        });
      } else if (storedSos.length > 0) {
        checks.push({
          id: "verify.16kb-apk",
          status: "pass",
          message: `Pure-Node ZIP check verified ${storedSos.length} uncompressed arm64 .so entry/entries aligned to 16 KB boundaries`,
        });
      } else {
        checks.push({
          id: "verify.16kb-apk",
          status: "skip",
          message: "zipalign not found in PATH/SDK and APK contains 0 uncompressed arm64 .so entries to verify directly",
        });
      }
    }

    // APK Signature check when apksigner is available. On Windows the SDK
    // ships apksigner as apksigner.bat; execToolSync routes .bat/.cmd shims
    // through the shell (direct spawn throws since Node 18.20).
    const apksignerBin = resolveTool("apksigner");
    if (apksignerBin) {
      try {
        execToolSync(apksignerBin, ["verify", "--verbose", apkPath], { stdio: "pipe", maxBuffer: EXEC_MAX_BUFFER });
        checks.push({ id: "verify.apk-signature", status: "pass", message: `APK v2/v3 signature verified (${path.basename(apksignerBin)})` });
      } catch {
        checks.push({
          id: "verify.apk-signature",
          status: "fail",
          message: `APK signature verification failed for ${path.basename(apkPath)}`,
          repair_hint: "Sign the zipaligned APK with your backed-up release keystore via `apksigner sign`.",
        });
      }
    }

    const aapt2Bin = resolveTool("aapt2");
    if (!aapt2Bin) {
      checks.push({ id: "verify.apk-binary-branding", status: "skip", message: "aapt2 not found in PATH or Android SDK build-tools" });
    } else {
      required.push("verify.apk-binary-branding");
      try {
        const badging = execToolSync(aapt2Bin, ["dump", "badging", apkPath], {
          stdio: ["ignore", "pipe", "pipe"],
          maxBuffer: EXEC_MAX_BUFFER,
        }).toString();
        const labelM = badging.match(/application-label:'([^']+)'/);
        const iconM = badging.match(/application-icon-\d+:'([^']+)'/) || badging.match(/icon='([^']+)'/);
        const apkLabel = labelM ? labelM[1] : "";
        const apkIcon = iconM ? iconM[1] : "";
        if (!apkLabel || GENERIC_APP_NAMES.has(apkLabel.toLowerCase())) {
          checks.push({
            id: "verify.apk-binary-branding",
            status: "fail",
            message: `APK embedded label ('${apkLabel || "missing"}') is generic; must match original game title`,
          });
        } else if (!apkIcon) {
          checks.push({
            id: "verify.apk-binary-branding",
            status: "warn",
            message: `APK embedded label='${apkLabel}', but no application-icon entry detected`,
          });
        } else {
          checks.push({
            id: "verify.apk-binary-branding",
            status: "pass",
            message: `APK binary branding verified via aapt2: label='${apkLabel}', icon='${apkIcon}'`,
          });
        }
      } catch (err) {
        checks.push({ id: "verify.apk-binary-branding", status: "fail", message: `aapt2 dump badging failed: ${err.message}` });
      }
    }
  } else {
    checks.push({ id: "verify.16kb-apk", status: "skip", message: "Pass --apk <file.apk> to verify 16 KB APK alignment, signature & aapt2 branding" });
  }
}
