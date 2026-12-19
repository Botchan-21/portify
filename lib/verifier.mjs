/**
 * Separate verifier with Ed25519-signed verdicts (v3.2.0 phase 4).
 *
 * The private key lives OUTSIDE the port workspace — a key the editing
 * agent can read is security theatre, which is why this waited until the
 * verifier could be a separate process with separate key custody.
 * The project stores only the public key and its fingerprint
 * (frontier/verifier.json). Verdicts and receipts are signed over a
 * canonical JSON payload; tampering with one byte invalidates them.
 *
 * Honest boundary: a signature proves the verdict came from the key
 * holder, not that the oracle is correct. What it prevents is the agent
 * inventing a verdict.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { frontierDir } from "./frontier-ledger.mjs";

export function verifierFile(projectDir) {
  return path.join(frontierDir(projectDir), "verifier.json");
}

export function defaultKeyDir(projectDir) {
  const id = path.basename(path.resolve(projectDir)).replace(/[^A-Za-z0-9._-]/g, "_");
  return path.join(os.homedir(), ".portify", "verifier", id);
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

export function fingerprint(publicKeyPem) {
  const der = crypto.createPublicKey(publicKeyPem).export({ type: "spki", format: "der" });
  return crypto.createHash("sha256").update(der).digest("hex");
}

export function loadVerifier(projectDir) {
  const file = verifierFile(projectDir);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function isInside(child, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Initialize the verifier: generate an Ed25519 keypair, private key outside
 * the workspace with tight permissions, public key into the project.
 */
export function initVerifier(projectDir, { keyDir = null } = {}) {
  const dir = keyDir ? path.resolve(keyDir) : defaultKeyDir(projectDir);
  if (isInside(dir, projectDir)) {
    return {
      ok: false,
      errors: [`verifier private key must live outside the port workspace (got ${dir}); a key the editing agent can read proves nothing`],
    };
  }
  if (loadVerifier(projectDir)) {
    return { ok: false, errors: ["verifier already initialized; use `portify verifier rotate` to replace the key"] };
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const publicPem = publicKey.export({ type: "spki", format: "pem" });
  const privatePem = privateKey.export({ type: "pkcs8", format: "pem" });
  fs.mkdirSync(dir, { recursive: true });
  const keyFile = path.join(dir, "verifier-ed25519.pem");
  fs.writeFileSync(keyFile, privatePem, { encoding: "utf8", mode: 0o600 });
  try { fs.chmodSync(keyFile, 0o600); } catch {}
  const record = {
    schema_version: "1.0",
    algorithm: "ed25519",
    public_key_pem: publicPem,
    fingerprint: fingerprint(publicPem),
    key_ref: keyFile,
    created_at: new Date().toISOString(),
    archived_public_keys: [],
  };
  fs.mkdirSync(frontierDir(projectDir), { recursive: true });
  fs.writeFileSync(verifierFile(projectDir), JSON.stringify(record, null, 2) + "\n", "utf8");
  return { ok: true, record };
}

export function loadPrivateKey(record) {
  if (!record?.key_ref || !fs.existsSync(record.key_ref)) return null;
  return fs.readFileSync(record.key_ref, "utf8");
}

export function signPayload(privateKeyPem, payload) {
  return crypto
    .sign(null, Buffer.from(canonical(payload), "utf8"), crypto.createPrivateKey(privateKeyPem))
    .toString("base64");
}

export function verifyPayload(publicKeyPem, payload, signatureBase64) {
  try {
    return crypto.verify(
      null,
      Buffer.from(canonical(payload), "utf8"),
      crypto.createPublicKey(publicKeyPem),
      Buffer.from(signatureBase64 || "", "base64")
    );
  } catch {
    return false;
  }
}

/** Payload that a signed oracle verdict commits to. */
export function verdictPayload(verdict) {
  return {
    oracle: verdict.oracle,
    lock_hash: verdict.lock_hash,
    result: verdict.result,
    timestamp: verdict.timestamp,
    detail: verdict.detail,
  };
}

export function signVerdict(record, verdict) {
  const privatePem = loadPrivateKey(record);
  if (!privatePem) return { ok: false, errors: ["verifier private key not found at key_ref; the verifier cannot sign"] };
  return {
    ...verdict,
    signature: signPayload(privatePem, verdictPayload(verdict)),
    signer_fingerprint: record.fingerprint,
  };
}

/**
 * Verify a signed verdict against the project's current or archived keys.
 */
export function verifyVerdictSignature(record, verdict) {
  if (!record) return { ok: false, reason: "no verifier initialized" };
  if (!verdict?.signature) return { ok: false, reason: "verdict is unsigned" };
  const keys = [
    { fingerprint: record.fingerprint, public_key_pem: record.public_key_pem },
    ...(record.archived_public_keys || []),
  ];
  const key = keys.find((k) => k.fingerprint === verdict.signer_fingerprint);
  if (!key) return { ok: false, reason: `verdict signed by unknown key ${verdict.signer_fingerprint || "(none)"}` };
  const valid = verifyPayload(key.public_key_pem, verdictPayload(verdict), verdict.signature);
  return valid ? { ok: true } : { ok: false, reason: "verdict signature invalid (payload or signature was altered)" };
}

/**
 * Rotate the verifier key. The old public key is archived so old verdicts
 * stay verifiable; the rotation record is signed by the old key when it is
 * still available.
 */
export function rotateVerifier(projectDir, { keyDir = null } = {}) {
  const record = loadVerifier(projectDir);
  if (!record) return { ok: false, errors: ["no verifier to rotate; run `portify verifier init` first"] };
  const dir = keyDir ? path.resolve(keyDir) : path.dirname(record.key_ref);
  if (isInside(dir, projectDir)) {
    return { ok: false, errors: ["verifier private key must live outside the port workspace"] };
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const publicPem = publicKey.export({ type: "spki", format: "pem" });
  const privatePem = privateKey.export({ type: "pkcs8", format: "pem" });
  const rotation = {
    from_fingerprint: record.fingerprint,
    to_fingerprint: fingerprint(publicPem),
    timestamp: new Date().toISOString(),
  };
  const oldPrivate = loadPrivateKey(record);
  if (oldPrivate) rotation.signed_by_old_key = signPayload(oldPrivate, rotation);
  fs.mkdirSync(dir, { recursive: true });
  const keyFile = path.join(dir, "verifier-ed25519.pem");
  fs.writeFileSync(keyFile, privatePem, { encoding: "utf8", mode: 0o600 });
  try { fs.chmodSync(keyFile, 0o600); } catch {}
  const next = {
    ...record,
    public_key_pem: publicPem,
    fingerprint: rotation.to_fingerprint,
    key_ref: keyFile,
    rotated_at: rotation.timestamp,
    archived_public_keys: [
      ...(record.archived_public_keys || []),
      { fingerprint: record.fingerprint, public_key_pem: record.public_key_pem, archived_at: rotation.timestamp },
    ],
    rotations: [...(record.rotations || []), rotation],
  };
  fs.writeFileSync(verifierFile(projectDir), JSON.stringify(next, null, 2) + "\n", "utf8");
  return { ok: true, record: next, rotation };
}

/** Sign a receipt file in place (adds a `signature` block). */
export function signReceipt(projectDir, receiptRelPath) {
  const record = loadVerifier(projectDir);
  if (!record) return { ok: false, errors: ["no verifier initialized"] };
  const privatePem = loadPrivateKey(record);
  if (!privatePem) return { ok: false, errors: ["verifier private key not found at key_ref"] };
  const file = path.join(projectDir, receiptRelPath);
  const receipt = JSON.parse(fs.readFileSync(file, "utf8"));
  const { signature, ...payload } = receipt;
  receipt.signature = {
    algorithm: "ed25519",
    signer_fingerprint: record.fingerprint,
    signed_at: new Date().toISOString(),
    value: signPayload(privatePem, payload),
  };
  fs.writeFileSync(file, JSON.stringify(receipt, null, 2) + "\n", "utf8");
  return { ok: true, receipt };
}

export function verifyReceipt(projectDir, receiptRelPath) {
  const record = loadVerifier(projectDir);
  const file = path.join(projectDir, receiptRelPath);
  const receipt = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!receipt.signature) return { ok: false, signed: false, reason: "receipt is unsigned" };
  if (!record) return { ok: false, signed: true, reason: "no verifier public key in project" };
  const keys = [
    { fingerprint: record.fingerprint, public_key_pem: record.public_key_pem },
    ...(record.archived_public_keys || []),
  ];
  const key = keys.find((k) => k.fingerprint === receipt.signature.signer_fingerprint);
  if (!key) return { ok: false, signed: true, reason: "receipt signed by unknown key" };
  const { signature, ...payload } = receipt;
  const valid = verifyPayload(key.public_key_pem, payload, signature.value);
  return valid
    ? { ok: true, signed: true, reason: `signature valid (${key.fingerprint.slice(0, 16)}...)` }
    : { ok: false, signed: true, reason: "receipt signature invalid (receipt was altered after signing)" };
}

/**
 * Signed ledger checkpoints (v3.4.0 phase 3).
 *
 * The experiment ledger is hash-chained, which proves entries were not
 * altered relative to the last trusted entry. A verifier-signed
 * checkpoint anchors that chain externally: rewriting the whole ledger
 * from scratch with a consistent chain still fails at the anchor.
 */
export function ledgerCheckpointsFile(projectDir) {
  return path.join(frontierDir(projectDir), "ledger-checkpoints.jsonl");
}

export function loadLedgerCheckpoints(projectDir) {
  const file = ledgerCheckpointsFile(projectDir);
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
}

export function checkpointPayload(checkpoint) {
  return {
    seq: checkpoint.seq,
    last_hash: checkpoint.last_hash,
    timestamp: checkpoint.timestamp,
  };
}

export function signLedgerCheckpoint(projectDir, entries) {
  const record = loadVerifier(projectDir);
  if (!record) return { ok: false, errors: ["no verifier initialized"] };
  const privatePem = loadPrivateKey(record);
  if (!privatePem) return { ok: false, errors: ["verifier private key not found at key_ref"] };
  const last = entries.length ? entries[entries.length - 1] : null;
  const checkpoint = {
    seq: last ? last.seq : 0,
    last_hash: last ? last.hash : "",
    timestamp: new Date().toISOString(),
  };
  checkpoint.signature = signPayload(privatePem, checkpointPayload(checkpoint));
  checkpoint.signer_fingerprint = record.fingerprint;
  fs.mkdirSync(frontierDir(projectDir), { recursive: true });
  fs.appendFileSync(ledgerCheckpointsFile(projectDir), JSON.stringify(checkpoint) + "\n", "utf8");
  return { ok: true, checkpoint };
}

/**
 * Verify the latest checkpoint against the current ledger.
 * Returns { ok, reason, checkpoint } — no checkpoint is ok (not yet anchored).
 */
export function verifyLedgerCheckpoint(projectDir, entries) {
  const checkpoints = loadLedgerCheckpoints(projectDir);
  if (!checkpoints.length) return { ok: true, anchored: false, reason: "no ledger checkpoint yet" };
  const checkpoint = checkpoints[checkpoints.length - 1];
  const record = loadVerifier(projectDir);
  if (!record) return { ok: false, anchored: true, reason: "ledger checkpoint exists but no verifier public key in project", checkpoint };
  const keys = [
    { fingerprint: record.fingerprint, public_key_pem: record.public_key_pem },
    ...(record.archived_public_keys || []),
  ];
  const key = keys.find((k) => k.fingerprint === checkpoint.signer_fingerprint);
  if (!key) return { ok: false, anchored: true, reason: `checkpoint signed by unknown key ${checkpoint.signer_fingerprint || "(none)"}`, checkpoint };
  if (!verifyPayload(key.public_key_pem, checkpointPayload(checkpoint), checkpoint.signature)) {
    return { ok: false, anchored: true, reason: "checkpoint signature invalid", checkpoint };
  }
  const anchored = entries.find((e) => e.seq === checkpoint.seq);
  if (checkpoint.seq === 0) {
    return entries.length === 0
      ? { ok: true, anchored: true, reason: "checkpoint anchors empty ledger", checkpoint }
      : { ok: true, anchored: true, reason: "checkpoint anchors empty ledger; entries appended since", checkpoint };
  }
  if (!anchored) {
    return { ok: false, anchored: true, reason: `ledger is missing checkpointed seq ${checkpoint.seq}; the ledger was rewritten or truncated`, checkpoint };
  }
  if (anchored.hash !== checkpoint.last_hash) {
    return { ok: false, anchored: true, reason: `ledger hash at seq ${checkpoint.seq} does not match checkpoint anchor; the ledger was rewritten`, checkpoint };
  }
  return { ok: true, anchored: true, reason: `ledger anchored at seq ${checkpoint.seq}`, checkpoint };
}
