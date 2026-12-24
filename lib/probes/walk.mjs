/** Source probes: walk (split from lib/probes.mjs in v3.11.1 Phase C; behavior unchanged). */
import fs from "node:fs";
import path from "node:path";

const DEFAULT_IGNORED_DIRS = new Set([".git", "node_modules", "build", "dist", ".gradle"]);

export function walkFiles(dir, maxDepth = 4, depth = 0, out = [], ignoreDirs = DEFAULT_IGNORED_DIRS) {
  if (depth > maxDepth || !fs.existsSync(dir)) return out;
  const st = fs.statSync(dir);
  if (!st.isDirectory()) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ignoreDirs.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, maxDepth, depth + 1, out, ignoreDirs);
    } else {
      out.push(full);
    }
  }
  return out;
}
