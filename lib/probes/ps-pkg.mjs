/** Source probes: ps-pkg (split from lib/probes.mjs in v3.11.1 Phase C; behavior unchanged). */
import path from "node:path";
import zlib from "node:zlib";
import { readBytesAt } from "../archive-elf.mjs";

export function detectPsPkg(head) {
  if (!head || head.length < 4) return null;
  if (!(head[0] === 0x7f && head[1] === 0x50 && head[2] === 0x4b && head[3] === 0x47)) return null;
  let contentId = null;
  let titleId = null;
  if (head.length >= 0x30 + 36) {
    const raw = head.toString("ascii", 0x30, 0x30 + 48).replace(/\0.*$/, "").trim();
    if (/^[A-Za-z0-9_-]{8,}$/.test(raw)) {
      contentId = raw;
      const m = raw.match(/([A-Z]{4}\d{5})/);
      if (m) titleId = m[1];
    }
  }
  const isVita = Boolean(titleId && /^PCS[A-Z]\d{5}$/.test(titleId));
  return {
    kind: "PS-PKG",
    label: isVita ? "PS Vita PKG package" : "PlayStation PKG package",
    platform: isVita ? "ps-vita" : "playstation",
    contentId,
    titleId,
    encrypted: true,
  };
}

/** License material that makes a PKG lawfully decryptable by its owner. */
export function isPsLicenseName(name) {
  const base = String(name || "").replace(/\\/g, "/").split("/").pop().toLowerCase();
  return base === "work.bin" || base.endsWith(".rif") || base.includes("zrif");
}

/**
 * Peek at the first bytes of a ZIP entry without extracting it. Stored
 * entries read directly; deflated entries get a bounded partial inflate
 * (small compressed windows, hard output cap) so a multi-hundred-MB PKG
 * header is visible without decompressing the payload or trusting it.
 */
export function peekZipEntryHead(zipPath, entry, wantBytes = 512) {
  if (!entry || entry.dataOffset < 0) return null;
  try {
    if (entry.method === 0) {
      return readBytesAt(zipPath, entry.dataOffset, Math.min(wantBytes, entry.compSize));
    }
    if (entry.method === 8) {
      for (const windowBytes of [8192, 2048, 512]) {
        const chunk = readBytesAt(zipPath, entry.dataOffset, Math.min(windowBytes, entry.compSize));
        if (chunk.length === 0) return null;
        try {
          const out = zlib.inflateRawSync(chunk, {
            finishFlush: zlib.constants.Z_SYNC_FLUSH,
            maxOutputLength: 65536,
          });
          if (out.length > 0) return out.subarray(0, Math.max(wantBytes, 0x30 + 48));
        } catch {
          // Output cap or truncated stream: retry with a smaller window.
        }
      }
    }
  } catch {}
  return null;
}

export function psPkgChecks({ base, sizeMb, pkg, entryName = null, licensePresent = false }) {
  const where = entryName ? `entry '${entryName}' in '${base}'` : `'${base}'`;
  const identity = pkg?.contentId
    ? `content ID ${pkg.contentId}${pkg.titleId ? ` (title ${pkg.titleId})` : ""}`
    : "content ID unreadable from header window";
  const label = pkg?.label || "PlayStation PKG package";
  const checks = [
    {
      id: "doctor.source-image",
      status: "warn",
      message: `Detected encrypted ${label} ${where} (${sizeMb} MB, ${identity}). Retail PKG payloads are encrypted; the game files inside cannot be inspected from this input alone.`,
    },
  ];
  if (licensePresent) {
    checks.push({
      id: "doctor.ps-pkg-license",
      status: "warn",
      message:
        "License material (work.bin/RIF/zRIF) is present alongside the PKG. Presence only was checked, not validity: decrypt with the owner's own license/dump workflow, then re-run doctor on the decrypted dump before choosing a path.",
      repair_hint: "Produce a decrypted dump from your own console/license, then `portify doctor --source <dump-dir>`.",
    });
  } else {
    checks.push({
      id: "doctor.ps-pkg-encrypted",
      status: "fail",
      message: `Encrypted ${label} with no license (work.bin/RIF/zRIF) or decrypted dump supplied — BLOCKED_PROVEN (missing_input): the lawful key/dump from the user's own console is the missing input, and no porting path can start from the encrypted payload.`,
      repair_hint:
        "Supply a decrypted dump (e.g. NoNpDrm folder/VPK) or the license from your own console. Do not fetch licenses/zRIF from third-party databases or attempt encryption bypass.",
    });
  }
  return checks;
}

/**
 * Single-file console image probe for `portify doctor --source <image-or-rom>`.
 * Reads only small header windows via file descriptors — zero multi-GB buffering.
 */
