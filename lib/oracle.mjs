/**
 * Oracle integrity (v3.1.0 phase 4).
 *
 * An oracle is a registered, hash-locked check. The process that edits game
 * or port code must not be able to quietly change the judge: oracle
 * definitions and every file they depend on (reference frames, traces,
 * checker scripts) are hashed at lock time, verified before every run, and
 * a hypothesis is only `confirmed` by a passing verdict from a locked
 * oracle. Verdicts are appended to frontier/oracle-verdicts.jsonl with the
 * lock hash they were produced under.
 *
 * Honest boundary: this is tamper-evidence on one machine, not a signature
 * against an agent with write access to the whole workspace. Separating the
 * verifier (and signing receipts) is a later phase.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { frontierDir } from "./frontier-ledger.mjs";
import { loadVerifier, verifyVerdictSignature } from "./verifier.mjs";

export const ORACLE_KINDS = ["command", "file-contains", "receipt-check"];
const SECRET_ENV_PATTERN = /(TOKEN|SECRET|PASSWORD|PASSWD|API[_-]?KEY|PRIVATE|CREDENTIAL|AUTH|SESSION|COOKIE)/i;

export function oraclesFile(projectDir) {
  return path.join(frontierDir(projectDir), "oracles.json");
}

export function verdictsFile(projectDir) {
  return path.join(frontierDir(projectDir), "oracle-verdicts.jsonl");
}

export function loadOracles(projectDir) {
  const file = oraclesFile(projectDir);
  if (!fs.existsSync(file)) return { schema_version: "1.0", oracles: [] };
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function saveOracles(projectDir, registry) {
  fs.mkdirSync(frontierDir(projectDir), { recursive: true });
  fs.writeFileSync(oraclesFile(projectDir), JSON.stringify(registry, null, 2) + "\n", "utf8");
}

export function getOracle(registry, id) {
  return (registry?.oracles || []).find((o) => o.id === id) || null;
}

export function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Hash of the oracle definition plus the current hashes of its files. */
export function computeLockHash(projectDir, oracle) {
  const files = (oracle.files || []).map((rel) => {
    const full = path.join(projectDir, rel);
    return { path: rel, sha256: fs.existsSync(full) ? sha256File(full) : null };
  });
  const { locked, locked_at, lock_hash, file_hashes, ...definition } = oracle;
  return {
    lock_hash: crypto
      .createHash("sha256")
      .update(canonical({ definition, files }))
      .digest("hex"),
    file_hashes: files,
  };
}

export function validateOracleDefinition(oracle) {
  const errors = [];
  if (!oracle?.id) errors.push("oracle id is required");
  if (!ORACLE_KINDS.includes(oracle?.kind)) {
    errors.push(`oracle kind must be one of ${ORACLE_KINDS.join(", ")}`);
  }
  if (oracle?.kind === "command" && (!Array.isArray(oracle.argv) || oracle.argv.length === 0)) {
    errors.push("command oracle requires a non-empty argv array (no shell)");
  }
  if (oracle?.kind === "file-contains" && (!oracle.file || !oracle.pattern)) {
    errors.push("file-contains oracle requires file and pattern");
  }
  if (oracle?.kind === "receipt-check" && (!oracle.receipt || !oracle.check_id)) {
    errors.push("receipt-check oracle requires receipt and check_id");
  }
  return errors;
}

/** Add an oracle. A locked oracle id can never be redefined. */
export function addOracle(projectDir, definition) {
  const errors = validateOracleDefinition(definition);
  if (errors.length) return { ok: false, errors };
  const registry = loadOracles(projectDir);
  const existing = getOracle(registry, definition.id);
  if (existing?.locked) {
    return { ok: false, errors: [`oracle ${definition.id} is locked and cannot be redefined`] };
  }
  const oracle = {
    id: definition.id,
    kind: definition.kind,
    description: definition.description || "",
    argv: definition.argv || null,
    file: definition.file || null,
    pattern: definition.pattern || null,
    receipt: definition.receipt || null,
    check_id: definition.check_id || null,
    expect_status: definition.expect_status || "pass",
    expect_exit: definition.expect_exit ?? 0,
    timeout_seconds: definition.timeout_seconds ?? 120,
    files: definition.files || [],
    locked: false,
    locked_at: null,
    lock_hash: null,
    file_hashes: [],
  };
  registry.oracles = [...registry.oracles.filter((o) => o.id !== oracle.id), oracle];
  saveOracles(projectDir, registry);
  return { ok: true, oracle };
}

/** Lock an oracle: hash its definition and files. Irreversible via the CLI. */
export function lockOracle(projectDir, id) {
  const registry = loadOracles(projectDir);
  const oracle = getOracle(registry, id);
  if (!oracle) return { ok: false, errors: [`unknown oracle: ${id}`] };
  if (oracle.locked) return { ok: false, errors: [`oracle ${id} is already locked`] };
  const { lock_hash, file_hashes } = computeLockHash(projectDir, oracle);
  const missing = file_hashes.filter((f) => f.sha256 === null);
  if (missing.length) {
    return { ok: false, errors: [`oracle files missing at lock time: ${missing.map((f) => f.path).join(", ")}`] };
  }
  oracle.locked = true;
  oracle.locked_at = new Date().toISOString();
  oracle.lock_hash = lock_hash;
  oracle.file_hashes = file_hashes;
  saveOracles(projectDir, registry);
  return { ok: true, oracle };
}

/** Verify a locked oracle still matches its lock. Returns error list. */
export function verifyOracleIntegrity(projectDir, oracle) {
  if (!oracle) return ["unknown oracle"];
  if (!oracle.locked) return [`oracle ${oracle.id} is not locked`];
  const { lock_hash, file_hashes } = computeLockHash(projectDir, oracle);
  const errors = [];
  if (lock_hash !== oracle.lock_hash) {
    errors.push(`oracle ${oracle.id} lock hash mismatch: definition or files changed after locking`);
  }
  for (const locked of oracle.file_hashes || []) {
    const current = file_hashes.find((f) => f.path === locked.path);
    if (!current || current.sha256 !== locked.sha256) {
      errors.push(`oracle ${oracle.id} file changed after locking: ${locked.path}`);
    }
  }
  return errors;
}

function scrubbedEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!SECRET_ENV_PATTERN.test(key)) env[key] = value;
  }
  env.PORTIFY_ORACLE = "1";
  return env;
}

export function loadVerdicts(projectDir) {
  const file = verdictsFile(projectDir);
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
}

/**
 * Run a locked oracle in a separate process (command kind) or as a pure
 * check (file-contains, receipt-check). The verdict is appended to the
 * verdict log under the oracle's lock hash.
 */
export function runOracle(projectDir, id, { signer = null } = {}) {
  const registry = loadOracles(projectDir);
  const oracle = getOracle(registry, id);
  if (!oracle) return { ok: false, errors: [`unknown oracle: ${id}`] };
  const integrityErrors = verifyOracleIntegrity(projectDir, oracle);
  if (integrityErrors.length) {
    return { ok: false, integrity_failed: true, errors: integrityErrors };
  }

  let passed = false;
  let detail = "";
  try {
    if (oracle.kind === "command") {
      const [bin, ...rest] = oracle.argv;
      const out = execFileSync(bin, rest, {
        cwd: projectDir,
        env: scrubbedEnv(),
        timeout: (oracle.timeout_seconds || 120) * 1000,
        encoding: "utf8",
        maxBuffer: 8 * 1024 * 1024,
      });
      passed = (oracle.expect_exit ?? 0) === 0;
      detail = String(out || "").trim().slice(0, 500) || `exit 0`;
    } else if (oracle.kind === "file-contains") {
      const text = fs.readFileSync(path.join(projectDir, oracle.file), "utf8");
      passed = new RegExp(oracle.pattern).test(text);
      detail = passed
        ? `${oracle.file} matches /${oracle.pattern}/`
        : `${oracle.file} does not match /${oracle.pattern}/`;
    } else if (oracle.kind === "receipt-check") {
      const receipt = JSON.parse(fs.readFileSync(path.join(projectDir, oracle.receipt), "utf8"));
      const check = (receipt.checks || []).find((c) => c.id === oracle.check_id);
      passed = Boolean(check) && check.status === (oracle.expect_status || "pass");
      detail = check
        ? `${oracle.check_id} is ${check.status} (expected ${oracle.expect_status || "pass"})`
        : `${oracle.check_id} not found in ${oracle.receipt}`;
    }
  } catch (err) {
    const exit = typeof err.status === "number" ? err.status : null;
    passed = exit !== null && exit === (oracle.expect_exit ?? 0);
    detail = `exit ${exit ?? "error"}: ${String(err.stdout || err.message || "").trim().slice(0, 500)}`;
  }

  let verdict = {
    timestamp: new Date().toISOString(),
    oracle: oracle.id,
    lock_hash: oracle.lock_hash,
    result: passed ? "pass" : "fail",
    detail,
  };
  if (signer) {
    const signed = signer(verdict);
    if (!signed || signed.ok === false) {
      return { ok: false, errors: signed?.errors || ["verifier signing failed"] };
    }
    verdict = signed;
  }
  fs.mkdirSync(frontierDir(projectDir), { recursive: true });
  fs.appendFileSync(verdictsFile(projectDir), JSON.stringify(verdict) + "\n", "utf8");
  return { ok: true, verdict };
}

/**
 * A hypothesis may only be confirmed by a passing verdict from its locked
 * oracle, recorded after the experiment was planned.
 */
export function confirmationGate(projectDir, plannedEntry) {
  const registry = loadOracles(projectDir);
  const oracle = getOracle(registry, plannedEntry.oracle);
  if (!oracle) {
    return { ok: false, errors: [`oracle ${plannedEntry.oracle} is not registered; confirmed requires a locked oracle verdict`] };
  }
  const integrityErrors = verifyOracleIntegrity(projectDir, oracle);
  if (integrityErrors.length) return { ok: false, errors: integrityErrors };
  const verdicts = loadVerdicts(projectDir).filter(
    (v) => v.oracle === oracle.id && v.lock_hash === oracle.lock_hash && v.result === "pass"
  );
  let afterPlan = verdicts.filter(
    (v) => !plannedEntry.timestamp || v.timestamp >= plannedEntry.timestamp
  );
  const verifier = loadVerifier(projectDir);
  if (verifier) {
    const signed = afterPlan.filter((v) => verifyVerdictSignature(verifier, v).ok);
    if (afterPlan.length > 0 && signed.length === 0) {
      return {
        ok: false,
        errors: [
          `passing verdicts from oracle ${oracle.id} exist but none carries a valid verifier signature; run \`portify verifier run --project <dir> --id ${oracle.id}\``,
        ],
      };
    }
    afterPlan = signed;
  }
  if (afterPlan.length === 0) {
    return {
      ok: false,
      errors: [
        `no passing verdict from locked oracle ${oracle.id} since the experiment was planned; run \`portify oracle run --project <dir> --id ${oracle.id}\` first`,
      ],
    };
  }
  return { ok: true, verdict: afterPlan[afterPlan.length - 1] };
}
