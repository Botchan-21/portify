/**
 * Sandbox isolation backends (v3.2.0 phase 1).
 *
 * Backends, in preference order:
 *   - `wsl2`: a dedicated WSL2 distro on Windows (default name `portify`,
 *     override with PORTIFY_WSL_DISTRO). The experiment runs inside the
 *     distro under `unshare --net` so egress and DNS die with the network
 *     namespace, with resource limits applied via ulimit.
 *   - `linux-userns`: `unshare --net --map-root-user` on Linux.
 *   - `none`: no isolation. Experiments above L2 are refused, and
 *     `sandbox run` refuses outright. There is no silent host fallback.
 *
 * Honest boundary: phase 1 proves the command construction and refusal
 * paths. Whether a given machine's backend actually denies egress and
 * confinement escapes is proven per machine by the phase 2 escape test;
 * until that passes, `sandbox_gate_passed` stays false and L3+ stays locked.
 */
import { execFileSync, spawnSync } from "node:child_process";

export const BACKENDS = ["wsl2", "linux-bwrap", "linux-userns", "none"];
const SECRET_ENV_PATTERN = /(TOKEN|SECRET|PASSWORD|PASSWD|API[_-]?KEY|PRIVATE|CREDENTIAL|AUTH|SESSION|COOKIE)/i;

export function scrubEnv(env = process.env) {
  const out = {};
  for (const [key, value] of Object.entries(env)) {
    if (!SECRET_ENV_PATTERN.test(key)) out[key] = value;
  }
  out.PORTIFY_SANDBOX = "1";
  return out;
}

function tryExec(bin, args, exec = execFileSync) {
  try {
    return exec(bin, args, { stdio: ["ignore", "pipe", "ignore"], encoding: "utf8", timeout: 15000 });
  } catch {
    return null;
  }
}

/**
 * Detect the isolation backend available on this machine.
 * Injectable platform/exec/env for tests.
 */
export function detectBackend({ platform = process.platform, env = process.env, exec = execFileSync } = {}) {
  if (platform === "win32") {
    const distro = env.PORTIFY_WSL_DISTRO || "portify";
    const listing = tryExec("wsl.exe", ["--list", "--quiet"], exec);
    if (listing === null) {
      return { backend: "none", reason: "wsl.exe not found; install WSL2 and create the dedicated Portify distro" };
    }
    // wsl.exe --list output is UTF-16LE in some locales; strip NULs.
    const distros = listing.replace(/\0/g, "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (!distros.some((d) => d.toLowerCase() === distro.toLowerCase())) {
      return {
        backend: "none",
        reason: `dedicated WSL2 distro "${distro}" not found (have: ${distros.join(", ") || "none"}); create it instead of reusing a daily-driver distro`,
        distros,
      };
    }
    return {
      backend: "wsl2",
      distro,
      capabilities: { egress_deny: "net-namespace", mount_confinement: "distro-filesystem", resource_limits: "ulimit" },
    };
  }
  if (platform === "linux") {
    const bwrap = tryExec("bwrap", ["--version"], exec);
    if (bwrap !== null) {
      return {
        backend: "linux-bwrap",
        version: bwrap.trim(),
        capabilities: { egress_deny: "unshare-all", mount_confinement: "bind-mounts", resource_limits: "ulimit" },
      };
    }
    const unshare = tryExec("unshare", ["--version"], exec);
    if (unshare === null) {
      return { backend: "none", reason: "unshare not found; install util-linux for the linux-userns backend" };
    }
    return {
      backend: "linux-userns",
      capabilities: { egress_deny: "net-namespace", mount_confinement: "workspace-cwd", resource_limits: "ulimit" },
    };
  }
  return {
    backend: "none",
    reason: `no sandbox backend on ${platform} in 3.2.0; the gate is unavailable here and L3+ stays locked`,
  };
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/**
 * Build the isolated command for an experiment. Pure and unit-testable.
 * Returns { ok, bin, args, env, applied[] } or { ok:false, errors[] }.
 */
export function buildSandboxCommand({ backendInfo, policy, argv, projectDir, level = "L2" }) {
  const errors = [];
  if (!Array.isArray(argv) || argv.length === 0) errors.push("sandbox run requires a command argv after --");
  if (!policy) errors.push("sandbox policy is missing; run `portify sandbox policy` first");
  if (policy && policy.network?.egress !== "deny") errors.push("policy network.egress must be deny");
  const backend = backendInfo?.backend || "none";
  if (backend === "none") {
    errors.push(`no isolation backend available: ${backendInfo?.reason || "unknown"}; refusing to run on the host`);
  }
  const levelIndex = ["L0", "L1", "L2", "L3", "L4", "L5", "L6"].indexOf(level);
  if (levelIndex > 2 && !policy?.sandbox_gate_passed) {
    errors.push(`${level} is locked: the sandbox gate has not passed on this machine (escape test pending)`);
  }
  if (errors.length) return { ok: false, errors };

  const limits = policy.limits || {};
  const cpuSeconds = limits.cpu_seconds || 3600;
  const memoryMb = limits.memory_mb || 8192;
  const pids = limits.pids || 512;
  // Inside the namespace: apply resource limits, then exec the experiment.
  // `unshare --net` gives a fresh network namespace with no interfaces up:
  // egress and DNS are dead by construction, not by firewall rules.
  const inner = [
    `ulimit -t ${cpuSeconds}`,
    `ulimit -v ${memoryMb * 1024}`,
    `ulimit -u ${pids}`,
    `exec ${argv.map(shellQuote).join(" ")}`,
  ].join("; ");
  const applied = ["net-namespace (egress+DNS deny)", `ulimit cpu=${cpuSeconds}s mem=${memoryMb}MB pids=${pids}`, "secret env scrubbed"];

  if (backend === "wsl2") {
    return {
      ok: true,
      backend,
      bin: "wsl.exe",
      args: ["--distribution", backendInfo.distro, "--cd", projectDir, "--exec", "unshare", "--net", "--fork", "sh", "-c", inner],
      env: scrubEnv(),
      applied: [...applied, `wsl2 distro ${backendInfo.distro}`],
    };
  }
  if (backend === "linux-bwrap") {
    // Real mount confinement: only the workspace is bound in, read-only
    // system dirs for the runtime, fresh /proc and /dev, all namespaces
    // unshared (network included). The oracle directory inside the
    // workspace is masked with an empty tmpfs.
    return {
      ok: true,
      backend,
      bin: "bwrap",
      args: [
        "--unshare-all",
        "--die-with-parent",
        "--ro-bind", "/usr", "/usr",
        "--ro-bind", "/lib", "/lib",
        "--ro-bind-try", "/lib64", "/lib64",
        "--ro-bind", "/bin", "/bin",
        "--ro-bind-try", "/sbin", "/sbin",
        "--proc", "/proc",
        "--dev", "/dev",
        "--tmpfs", "/tmp",
        "--bind", projectDir, "/workspace",
        "--tmpfs", "/workspace/frontier",
        "--chdir", "/workspace",
        "sh", "-c", inner,
      ],
      env: { ...scrubEnv(), HOME: "/tmp" },
      cwd: projectDir,
      applied: [...applied, "bwrap bind-mount confinement", "oracle dir masked"],
    };
  }
  // linux-userns: network namespace only; mount confinement is NOT
  // claimed, and the escape test will say so.
  return {
    ok: true,
    backend,
    bin: "unshare",
    args: ["--net", "--map-root-user", "--fork", "sh", "-c", inner],
    env: scrubEnv(),
    cwd: projectDir,
    applied,
  };
}

/** Run an experiment in the sandbox. Returns { ok, status, applied } or refusal. */
export function runInSandbox({ backendInfo, policy, argv, projectDir, level = "L2", spawn = spawnSync, capture = false }) {
  const built = buildSandboxCommand({ backendInfo, policy, argv, projectDir, level });
  if (!built.ok) return built;
  const result = spawn(built.bin, built.args, {
    cwd: built.cwd || projectDir,
    env: built.env,
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    encoding: capture ? "utf8" : undefined,
    timeout: ((policy.limits?.cpu_seconds || 3600) + 60) * 1000,
  });
  if (result.error) {
    return {
      ok: false,
      errors: [`sandbox backend failed to start (${result.error.message}); refusing to fall back to the host`],
      applied: built.applied,
    };
  }
  return { ok: true, backend: built.backend, status: result.status ?? 1, applied: built.applied, stdout: result.stdout || "", stderr: result.stderr || "" };
}
