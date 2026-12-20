/**
 * Run an external tool resolved by `resolveTool` (adb, apksigner, zipalign,
 * aapt2, llvm-objdump, glslangValidator, ...).
 *
 * On Windows such a tool may be a `.cmd`/`.bat` shim — most notably the
 * Android SDK's `apksigner.bat`, which `resolveTool` deliberately returns
 * when no `apksigner.exe` exists. Since Node 18.20 (CVE-2024-27980),
 * `execFileSync` refuses to spawn `.cmd`/`.bat` files without a shell, so
 * calling one directly throws and the caller reports a false failure (for
 * apksigner: "APK signature verification failed" on a correctly signed APK).
 * Route shims through the shell with quoted arguments; real `.exe` and
 * POSIX binaries run directly, exactly as before.
 */
import { execFileSync } from "node:child_process";

export function execToolSync(toolBin, args, options = {}) {
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(toolBin)) {
    const quoted = args.map((a) => (/[\s"]/.test(a) ? `"${String(a).replace(/"/g, '\\"')}"` : a));
    return execFileSync(toolBin, quoted, { ...options, shell: true });
  }
  return execFileSync(toolBin, args, options);
}
