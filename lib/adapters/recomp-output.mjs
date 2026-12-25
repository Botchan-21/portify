import fs from "node:fs";
import path from "node:path";
import { hashArtifact } from "../evidence.mjs";

const MAX_ENTRIES = 100000;
const MAX_BYTES = 4 * 1024 * 1024 * 1024;

export function inspectRecompOutput(outputDir, { profileId, sourceExtensions, sourceLabel } = {}) {
  const limitations = ["Inventory hashes do not prove generated source compiles or behaves correctly"];
  const invalid = (error) => ({
    schema_version: "1.0",
    profile_id: profileId,
    valid: false,
    files: [],
    source_file_count: 0,
    total_bytes: 0,
    errors: [error],
    limitations,
  });
  if (!profileId || !Array.isArray(sourceExtensions) || !sourceLabel) {
    throw new Error("recompiler output inventory requires a profile id and source-extension policy");
  }
  if (!outputDir || !fs.existsSync(outputDir) || !fs.lstatSync(outputDir).isDirectory() || fs.lstatSync(outputDir).isSymbolicLink()) {
    return invalid("output path must be an existing non-symlink directory");
  }
  const names = fs.readdirSync(outputDir).sort();
  if (names.length > MAX_ENTRIES) return invalid(`output directory exceeds the ${MAX_ENTRIES}-entry inventory limit`);

  const errors = [];
  const files = [];
  let totalBytes = 0;
  for (const name of names) {
    const filePath = path.join(outputDir, name);
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      errors.push(`output contains a non-regular top-level entry: ${name}`);
      continue;
    }
    totalBytes += stat.size;
    if (totalBytes > MAX_BYTES) {
      errors.push("output directory exceeds the 4 GiB inventory limit");
      break;
    }
    files.push({ name, sha256: hashArtifact(filePath).sha256, size_bytes: stat.size });
  }
  const extensions = new Set(sourceExtensions.map((extension) => extension.toLowerCase()));
  const sourceFileCount = files.filter((file) => extensions.has(path.extname(file.name).toLowerCase()) && file.size_bytes > 0).length;
  if (!sourceFileCount) errors.push(`no non-empty generated ${sourceLabel} source files were found`);
  return {
    schema_version: "1.0",
    profile_id: profileId,
    valid: errors.length === 0,
    files,
    source_file_count: sourceFileCount,
    total_bytes: totalBytes,
    errors,
    limitations,
  };
}

export function inspectGeneratedFile(filePath, { profileId, limitations = [] } = {}) {
  if (!profileId) throw new Error("generated-file inventory requires a profile id");
  const errors = [];
  const files = [];
  let totalBytes = 0;
  if (!filePath || !fs.existsSync(filePath) || !fs.lstatSync(filePath).isFile() || fs.lstatSync(filePath).isSymbolicLink()) {
    errors.push("generated output must be an existing non-symlink regular file");
  } else {
    const artifact = hashArtifact(filePath);
    files.push({ name: artifact.name, sha256: artifact.sha256, size_bytes: artifact.size_bytes });
    totalBytes = artifact.size_bytes;
  }
  return {
    schema_version: "1.0",
    profile_id: profileId,
    valid: errors.length === 0,
    files,
    source_file_count: 0,
    total_bytes: totalBytes,
    errors,
    limitations,
  };
}
