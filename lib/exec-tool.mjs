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
 * Route shims through the shell; real `.exe` and POSIX binaries run
 * directly, exactly as before.
 *
 * The shim command is built as one pre-quoted string with no argument
 * array: passing args alongside `shell: true` makes Node concatenate them
 * unescaped and emits DEP0190. Every token is double-quoted, so spaces and
 * cmd.exe metacharacters (`&`, `|`, `<`, `>`, `^`) in paths stay literal,
 * and the shim path itself may contain spaces. A literal `"` inside a
 * token is backslash-escaped for the receiving program's argument parser;
 * Windows file paths cannot contain `"` anyway.
 */
import { execFileSync } from "node:child_process";

function quoteWindowsToken(token) {
  const text = String(token);
  // Quote only when needed: simple tokens stay bare so batch shims
  // see the same %* they saw before (Windows CI proved this matters),
  // while spaces/metacharacters stay literal inside quotes.
  if (/^[A-Za-z0-9_@+=:,./\\-]+$/.test(text)) return text;
  return `"${text.replace(/"/g, '\\"')}"`;
}

export function buildWindowsShimCommand(toolBin, args) {
  return [toolBin, ...args].map(quoteWindowsToken).join(" ");
}

export function execToolSync(toolBin, args, options = {}) {
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(toolBin)) {
    // Invoke cmd.exe directly with a verbatim, double-wrapped command
    // line (cross-spawn style). Passing the quoted string as the file
    // with shell:true lets Node re-quote it with backslash escapes
    // that cmd.exe does not understand, which broke .cmd shims on
    // Windows CI. No args array is concatenated by Node, so DEP0190
    // does not apply.
    const command = `"${buildWindowsShimCommand(toolBin, args)}"`;
    return execFileSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", command], {
      ...options,
      windowsVerbatimArguments: true,
    });
  }
  return execFileSync(toolBin, args, options);
}
