/**
 * Canonical JSON for evidence, tool-run, and verifier payloads.
 *
 * Object keys are sorted by Unicode code point, arrays keep order, strings
 * use JSON escaping, -0 is normalized to 0, and non-finite numbers or
 * non-JSON values are refused instead of being silently coerced.
 */
import crypto from "node:crypto";

function compareCodePoints(a, b) {
  const ai = Array.from(a);
  const bi = Array.from(b);
  const len = Math.min(ai.length, bi.length);
  for (let i = 0; i < len; i++) {
    const diff = ai[i].codePointAt(0) - bi[i].codePointAt(0);
    if (diff !== 0) return diff;
  }
  return ai.length - bi.length;
}

export function canonicalJson(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  switch (typeof value) {
    case "string":
    case "boolean":
      return JSON.stringify(value);
    case "number":
      if (!Number.isFinite(value)) throw new TypeError("canonical JSON numbers must be finite");
      return JSON.stringify(Object.is(value, -0) ? 0 : value);
    case "object": {
      const keys = Object.keys(value).sort(compareCodePoints);
      return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
    }
    default:
      throw new TypeError(`canonical JSON cannot encode ${typeof value}`);
  }
}

export function canonicalDigest(value) {
  return crypto.createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}
