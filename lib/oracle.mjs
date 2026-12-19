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

export const ORACLE_KINDS = ["command", "file-contains", "receipt-check", "frame-diff", "trace-diff"];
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
export function computeLockHash(projectDir, oracle, baseDir = projectDir) {
  const files = (oracle.files || []).map((rel) => {
    const full = path.join(baseDir, rel);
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
  if (oracle?.kind === "frame-diff" && (!oracle.file || !oracle.reference || !oracle.width || !oracle.height)) {
    errors.push("frame-diff oracle requires file, reference, width, and height (raw RGBA frames)");
  }
  if (oracle?.kind === "trace-diff" && (!oracle.file || !oracle.reference)) {
    errors.push("trace-diff oracle requires file and reference");
  }
  return errors;
}

/**
 * Hidden checkpoint oracle (v3.2.0 phase 5): the definition and its backing
 * files live in the verifier's directory outside the workspace. The project
 * registry records only the id and where the definition is held, so the
 * agent being judged cannot read the checkpoint it will be judged by.
 */
export function loadHiddenDefinition(oracle) {
  if (!oracle?.hidden || !oracle.hidden_ref) return null;
  try {
    return JSON.parse(fs.readFileSync(oracle.hidden_ref, "utf8"));
  } catch {
    return null;
  }
}

function effectiveOracle(projectDir, oracle) {
  if (!oracle?.hidden) return { oracle, baseDir: projectDir };
  const definition = loadHiddenDefinition(oracle);
  if (!definition) return { oracle: null, baseDir: null };
  return {
    oracle: { ...definition, id: oracle.id, hidden: true, locked: oracle.locked, lock_hash: oracle.lock_hash, file_hashes: oracle.file_hashes },
    baseDir: path.dirname(oracle.hidden_ref),
  };
}

/** Add an oracle. A locked oracle id can never be redefined. */
export function addOracle(projectDir, definition, { hiddenDir = null } = {}) {
  const errors = validateOracleDefinition(definition);
  if (errors.length) return { ok: false, errors };
  const registry = loadOracles(projectDir);
  const existing = getOracle(registry, definition.id);
  if (existing?.locked) {
    return { ok: false, errors: [`oracle ${definition.id} is locked and cannot be redefined`] };
  }
  if (hiddenDir) {
    const checkpointDir = path.join(hiddenDir, "checkpoints", definition.id.replace(/[^A-Za-z0-9._-]/g, "_"));
    fs.mkdirSync(checkpointDir, { recursive: true });
    for (const rel of definition.files || []) {
      const source = path.join(projectDir, rel);
      if (!fs.existsSync(source)) {
        return { ok: false, errors: [`hidden checkpoint backing file missing: ${rel}`] };
      }
      const dest = path.join(checkpointDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(source, dest);
    }
    const stored = {
      id: definition.id,
      kind: definition.kind,
      description: definition.description || "",
      argv: definition.argv || null,
      file: definition.file || null,
      pattern: definition.pattern || null,
      receipt: definition.receipt || null,
      check_id: definition.check_id || null,
      reference: definition.reference || null,
      width: definition.width || null,
      height: definition.height || null,
      tolerance: definition.tolerance ?? 8,
      max_diff_ratio: definition.max_diff_ratio ?? 0.01,
      expect_status: definition.expect_status || "pass",
      expect_exit: definition.expect_exit ?? 0,
      timeout_seconds: definition.timeout_seconds ?? 120,
      files: definition.files || [],
    };
    const hiddenRef = path.join(checkpointDir, "definition.json");
    fs.writeFileSync(hiddenRef, JSON.stringify(stored, null, 2) + "\n", "utf8");
    const oracle = {
      id: definition.id,
      kind: "hidden-checkpoint",
      hidden: true,
      hidden_ref: hiddenRef,
      locked: false,
      locked_at: null,
      lock_hash: null,
      file_hashes: [],
    };
    registry.oracles = [...registry.oracles.filter((o) => o.id !== oracle.id), oracle];
    saveOracles(projectDir, registry);
    return { ok: true, oracle };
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
    reference: definition.reference || null,
    width: definition.width || null,
    height: definition.height || null,
    tolerance: definition.tolerance ?? 8,
    max_diff_ratio: definition.max_diff_ratio ?? 0.01,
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
  const effective = effectiveOracle(projectDir, oracle);
  if (!effective.oracle) return { ok: false, errors: [`hidden checkpoint definition missing for ${id}`] };
  const { lock_hash, file_hashes } = computeLockHash(projectDir, effective.oracle, effective.baseDir);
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
  const effective = effectiveOracle(projectDir, oracle);
  if (!effective.oracle) return [`hidden checkpoint definition missing for ${oracle.id}`];
  const { lock_hash, file_hashes } = computeLockHash(projectDir, effective.oracle, effective.baseDir);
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
  let oracle = getOracle(registry, id);
  if (!oracle) return { ok: false, errors: [`unknown oracle: ${id}`] };
  const integrityErrors = verifyOracleIntegrity(projectDir, oracle);
  if (integrityErrors.length) {
    return { ok: false, integrity_failed: true, errors: integrityErrors };
  }
  const registered = oracle;
  oracle = effectiveOracle(projectDir, oracle).oracle;
  oracle.lock_hash = registered.lock_hash;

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
      detail = oracle.hidden
        ? `hidden checkpoint ${passed ? "matched" : "did not match"}`
        : passed
          ? `${oracle.file} matches /${oracle.pattern}/`
          : `${oracle.file} does not match /${oracle.pattern}/`;
    } else if (oracle.kind === "frame-diff") {
      const actual = fs.readFileSync(path.join(projectDir, oracle.file));
      const reference = fs.readFileSync(path.join(projectDir, oracle.reference));
      const expectedBytes = oracle.width * oracle.height * 4;
      if (actual.length !== expectedBytes || reference.length !== expectedBytes) {
        passed = false;
        detail = `frame size mismatch: actual ${actual.length}, reference ${reference.length}, expected ${expectedBytes} (${oracle.width}x${oracle.height} RGBA)`;
      } else {
        let differing = 0;
        const pixels = oracle.width * oracle.height;
        for (let i = 0; i < pixels; i++) {
          const o = i * 4;
          if (
            Math.abs(actual[o] - reference[o]) > oracle.tolerance ||
            Math.abs(actual[o + 1] - reference[o + 1]) > oracle.tolerance ||
            Math.abs(actual[o + 2] - reference[o + 2]) > oracle.tolerance ||
            Math.abs(actual[o + 3] - reference[o + 3]) > oracle.tolerance
          ) differing++;
        }
        const ratio = differing / pixels;
        passed = ratio <= oracle.max_diff_ratio;
        detail = oracle.hidden
          ? `hidden frame checkpoint diff ratio ${ratio.toFixed(4)} (max ${oracle.max_diff_ratio})`
          : `frame diff ratio ${ratio.toFixed(4)} (${differing}/${pixels} pixels beyond tolerance ${oracle.tolerance}, max ratio ${oracle.max_diff_ratio})`;
      }
    } else if (oracle.kind === "trace-diff") {
      const normalize = (text) =>
        text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      const actual = normalize(fs.readFileSync(path.join(projectDir, oracle.file), "utf8"));
      const reference = normalize(fs.readFileSync(path.join(projectDir, oracle.reference), "utf8"));
      const maxLen = Math.max(actual.length, reference.length);
      let firstDiff = -1;
      for (let i = 0; i < maxLen; i++) {
        if (actual[i] !== reference[i]) { firstDiff = i; break; }
      }
      passed = firstDiff === -1;
      detail = passed
        ? `trace matches reference (${reference.length} events)`
        : oracle.hidden
          ? `hidden trace checkpoint diverges at event ${firstDiff}`
          : `trace diverges at event ${firstDiff}: actual ${JSON.stringify(actual[firstDiff] ?? null)} vs reference ${JSON.stringify(reference[firstDiff] ?? null)}`;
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
