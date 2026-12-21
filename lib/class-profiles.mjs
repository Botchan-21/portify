/**
 * Electron/ASAR and .NET/CLR class profiles plus N64 preflight (v3.9.0).
 * These are contract pilots: they inventory and name unknowns, they do not
 * prove runtime behavior or raise maturity without a real pilot.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSchema, validateAgainstJsonSchema } from "./schema.mjs";
import { inspectPeDetails } from "./archive-elf.mjs";
import { inspectN64Target, n64PreflightFromDirectory } from "./adapters/n64recomp.mjs";

export { inspectN64Target };
const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function loadClassProfiles(portifyRoot = DEFAULT_ROOT) {
  return JSON.parse(fs.readFileSync(path.join(portifyRoot, "patterns", "class-profiles.json"), "utf8"));
}

export function validateClassProfiles(data) {
  const errors = [];
  try {
    errors.push(...validateAgainstJsonSchema(data, loadSchema(DEFAULT_ROOT, "class-profiles.schema.json")));
  } catch (err) {
    errors.push(err.message);
  }
  const seen = new Set();
  for (const profile of data?.profiles || []) {
    if (seen.has(profile.id)) errors.push(`duplicate class profile ${profile.id}`);
    seen.add(profile.id);
    if (["beta", "stable"].includes(profile.maturity)) {
      errors.push(`${profile.id}: maturity ${profile.maturity} requires a real pilot and cannot be declared in 3.9.0 registry data`);
    }
  }
  return [...new Set(errors)];
}

function walkFiles(root, cap = 5000) {
  const out = [];
  const walk = (dir, relBase) => {
    if (out.length >= cap) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(full, rel);
      else if (entry.isFile()) out.push({ full, rel });
      if (out.length >= cap) return;
    }
  };
  walk(root, "");
  return out;
}

function readTextCapped(file, cap = 1024 * 1024) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > cap) return "";
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

export function inspectElectronTarget(target) {
  const resolved = path.resolve(target);
  const unknowns = ["Runtime behavior, IPC semantics, and OS service use were not observed"];
  if (!fs.existsSync(resolved)) {
    return { profile_id: "electron-asar", detected: false, maturity: "experimental", entry_point: null, native_addons: [], ipc: {}, unknowns: [...unknowns, "Target does not exist"] };
  }
  const stat = fs.statSync(resolved);
  if (stat.isFile()) {
    const isAsar = /\.asar$/i.test(resolved);
    const head = fs.readFileSync(resolved).subarray(0, 1024 * 1024).toString("latin1");
    const detected = isAsar || /electron|ipcMain|ipcRenderer|contextBridge/.test(head);
    return {
      profile_id: "electron-asar",
      detected,
      maturity: "experimental",
      kind: isAsar ? "asar" : "file",
      entry_point: null,
      native_addons: /\.node$/i.test(resolved) ? [path.basename(resolved)] : [],
      ipc: { main: /ipcMain/.test(head), renderer: /ipcRenderer/.test(head), context_bridge: /contextBridge/.test(head) },
      unknowns: [...unknowns, "ASAR entry point and native addon inventory require full archive inspection"],
    };
  }
  const files = walkFiles(resolved);
  const pkgFile = files.find((f) => f.rel === "package.json" || f.rel.endsWith("/package.json"));
  let pkg = null;
  if (pkgFile) {
    try { pkg = JSON.parse(readTextCapped(pkgFile.full)); } catch {}
  }
  const jsFiles = files.filter((f) => /\.(cjs|mjs|js|html)$/i.test(f.rel));
  const combined = jsFiles.map((f) => readTextCapped(f.full, 256 * 1024)).join("\n");
  const nativeAddons = files.filter((f) => /\.node$/i.test(f.rel)).map((f) => f.rel);
  const detected = Boolean(pkg?.main || /electron|ipcMain|ipcRenderer|contextBridge/.test(combined) || files.some((f) => /\.asar$/i.test(f.rel)));
  if (!pkg?.main) unknowns.push("Electron entry point was not declared in package.json");
  if (nativeAddons.length) unknowns.push(`Native addon ABI requires audit: ${nativeAddons.join(", ")}`);
  if (!/ipcMain|ipcRenderer|contextBridge/.test(combined)) unknowns.push("Electron IPC boundary was not found in scanned scripts");
  return {
    profile_id: "electron-asar",
    detected,
    maturity: "experimental",
    kind: "directory",
    entry_point: pkg?.main || null,
    package_name: pkg?.name || null,
    dependencies: Object.keys(pkg?.dependencies || {}),
    scripts: jsFiles.map((f) => f.rel).slice(0, 100),
    native_addons: nativeAddons,
    ipc: { main: /ipcMain/.test(combined), renderer: /ipcRenderer/.test(combined), context_bridge: /contextBridge/.test(combined) },
    unknowns,
  };
}

function printableStrings(buffer) {
  const ascii = buffer.toString("latin1").match(/[ -~]{4,}/g) || [];
  let utf16 = "";
  try { utf16 = buffer.toString("utf16le").match(/[ -~]{4,}/g)?.join("\n") || ""; } catch {}
  return `${ascii.join("\n")}\n${utf16}`;
}

export function inspectDotnetTarget(target) {
  const resolved = path.resolve(target);
  const unknowns = ["Native code, IL2CPP, and runtime behavior are not proven portable by a CLR header"];
  if (!fs.existsSync(resolved)) {
    return { profile_id: "dotnet-clr", detected: false, maturity: "experimental", has_clr_header: false, native_boundaries: [], unknowns: [...unknowns, "Target does not exist"] };
  }
  const stat = fs.statSync(resolved);
  const files = stat.isDirectory()
    ? walkFiles(resolved).filter((f) => /\.(dll|exe)$/i.test(f.rel))
    : [{ full: resolved, rel: path.basename(resolved) }];
  const assemblies = [];
  const nativeBoundaries = new Set();
  let combined = "";
  for (const file of files.slice(0, 200)) {
    const details = inspectPeDetails(file.full);
    const bytes = fs.readFileSync(file.full).subarray(0, 4 * 1024 * 1024);
    const strings = printableStrings(bytes);
    combined += `\n${strings}`;
    if (details?.hasClrHeader || /System\.Runtime|mscorlib|netstandard/.test(strings)) {
      assemblies.push({ path: file.rel, arch: details?.arch || null, has_clr_header: Boolean(details?.hasClrHeader), sections: details?.sections || [] });
    }
    for (const match of strings.matchAll(/[A-Za-z0-9_.-]+\.dll/g)) {
      if (!/^(System|Microsoft|mscorlib|netstandard)/i.test(match[0])) nativeBoundaries.add(match[0]);
    }
    if (/DllImport|PInvoke|kernel32|user32|libdl|dlopen/i.test(strings)) nativeBoundaries.add("P/Invoke or native library boundary");
  }
  const framework = /UnityEngine|Assembly-CSharp/.test(combined)
    ? "unity-mono"
    : /Godot/.test(combined)
      ? "godot-mono"
      : /FNA|MonoGame/.test(combined)
        ? "fna-monogame"
        : /System\.Runtime|netstandard/.test(combined)
          ? "modern-dotnet-or-netstandard"
          : assemblies.length
            ? "clr-unknown-framework"
            : null;
  if (!assemblies.length) unknowns.push("No PE/CLI assembly with a CLR header was proven");
  if (nativeBoundaries.size) unknowns.push(`Native boundaries require audit: ${[...nativeBoundaries].join(", ")}`);
  return {
    profile_id: "dotnet-clr",
    detected: assemblies.length > 0,
    maturity: "experimental",
    has_clr_header: assemblies.some((a) => a.has_clr_header),
    framework,
    assemblies,
    native_boundaries: [...nativeBoundaries],
    unknowns,
  };
}

export function inspectClassProfilesForSource(source) {
  if (!source || !fs.existsSync(source)) return [];
  const results = [];
  const electron = inspectElectronTarget(source);
  if (electron.detected) results.push(electron);
  const dotnet = inspectDotnetTarget(source);
  if (dotnet.detected) results.push(dotnet);
  const n64 = fs.statSync(source).isDirectory()
    ? n64PreflightFromDirectory(source)
    : /\.(z64|v64|n64)$/i.test(source)
      ? inspectN64Target({ romPath: source })
      : null;
  if (n64?.detected) results.push(n64);
  return results;
}
