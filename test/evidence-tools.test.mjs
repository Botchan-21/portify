/** evidence-tools: evidence bundles/trust, tool registry/runner, REA adapter, class profiles, MCP evidence surface.
 * Split verbatim from test/portify.test.mjs in v3.11.1 Phase C. */
import test from "node:test";
import { assert, fs, path, os, spawnSync, __dirname, CLI, runCli, makeZip, sha256Hex, evidenceFixture, installFakeTool } from "./helpers.mjs";

test("v3.9.0 phase 1: canonical JSON vectors and evidence schemas exist", async () => {
  const { canonicalJson, canonicalDigest } = await import("../lib/canonical-json.mjs");
  assert.equal(canonicalJson({ b: [2, { d: true, a: null }], a: "x" }), '{"a":"x","b":[2,{"a":null,"d":true}]}');
  assert.equal(canonicalJson({ n: -0 }), '{"n":0}');
  assert.throws(() => canonicalJson({ n: Number.POSITIVE_INFINITY }), /finite/);
  assert.match(canonicalDigest({ a: 1 }), /^[0-9a-f]{64}$/);
  const repoRoot = path.resolve(__dirname, "..");
  for (const rel of [
    "schemas/tool-registry.schema.json",
    "schemas/n64recomp-output.schema.json",
    "schemas/ps2recomp-output.schema.json",
    "schemas/ps2-analyzer-output.schema.json",
    "schemas/ps2-ghidra-map.schema.json",
    "schemas/dolrecomp-output.schema.json",
    "schemas/class-profiles.schema.json",
    "schemas/evidence-bundle.schema.json",
    "schemas/tool-run.schema.json",
    "patterns/tool-registry.json",
    "patterns/class-profiles.json",
  ]) assert.ok(fs.existsSync(path.join(repoRoot, rel)), `${rel} exists`);
});

test("v3.9.0 phase 1: evidence trust is computed; six sabotage cases fail closed", async () => {
  const ev = await import("../lib/evidence.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-evidence-"));
  try {
    const project = path.join(root, "project");
    fs.mkdirSync(project, { recursive: true });
    const { artifact, bundle } = evidenceFixture(root);
    const assessed = ev.assessEvidenceBundle(bundle, { artifactPath: artifact, projectDir: project });
    assert.equal(assessed.trust_level, "T1", assessed.reasons.join("; "));
    assert.equal(assessed.bundle_id, ev.computeBundleId(bundle));

    const wrongHash = structuredClone(bundle);
    wrongHash.subject.sha256 = "0".repeat(64);
    assert.equal(ev.assessEvidenceBundle(wrongHash, { artifactPath: artifact, projectDir: project }).trust_level, "T0");

    const forged = { ...structuredClone(bundle), trust_level: "T2", signature: "forged", gate_status: "pass", passed: true };
    const forgedAssessment = ev.assessEvidenceBundle(forged, { artifactPath: artifact, projectDir: project });
    assert.equal(forgedAssessment.trust_level, "T0");
    assert.match(forgedAssessment.reasons.join("; "), /trust|signature|gate|unexpected/i);

    const negative = structuredClone(bundle);
    negative.findings[0] = { ...negative.findings[0], claim: "No native addon exists", claim_type: "negative" };
    negative.completeness = { scope: "partial", included: [], excluded: [], complete: false };
    assert.equal(ev.assessEvidenceBundle(negative, { artifactPath: artifact, projectDir: project }).trust_level, "T0");

    const contradiction = structuredClone(bundle);
    contradiction.findings[0].spot_check.pattern = "marker that is absent";
    assert.equal(ev.assessEvidenceBundle(contradiction, { artifactPath: artifact, projectDir: project }).trust_level, "T0");

    const imported = ev.importEvidenceBundle(project, bundle, { artifactPath: artifact });
    assert.equal(imported.assessment.trust_level, "T1");
    assert.equal(ev.verifyEvidenceStore(project, { artifactPath: artifact }).ok, true);
    const storedBundle = path.join(project, "evidence", "bundles", `${imported.assessment.bundle_id}.json`);
    const edited = JSON.parse(fs.readFileSync(storedBundle, "utf8"));
    edited.findings[0].claim = "Edited after import";
    fs.writeFileSync(storedBundle, JSON.stringify(edited, null, 2) + "\n", "utf8");
    assert.equal(ev.verifyEvidenceStore(project, { artifactPath: artifact }).ok, false, "edited bundle is detected");

    fs.writeFileSync(storedBundle, JSON.stringify(bundle, null, 2) + "\n", "utf8");
    fs.appendFileSync(artifact, "replaced");
    assert.equal(ev.verifyEvidenceStore(project, { artifactPath: artifact }).ok, false, "replaced artifact is stale");

    const future = { ...structuredClone(bundle), schema_version: "2.0" };
    assert.equal(ev.assessEvidenceBundle(future, { artifactPath: artifact, projectDir: project }).trust_level, "T0");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.9.0 phase 1: evidence CLI imports, lists, shows, and verifies", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-evidence-cli-"));
  try {
    const project = path.join(root, "project");
    fs.mkdirSync(project, { recursive: true });
    const { artifact, bundle } = evidenceFixture(root);
    const bundleFile = path.join(root, "bundle.json");
    fs.writeFileSync(bundleFile, JSON.stringify(bundle, null, 2) + "\n", "utf8");
    let res = runCli(["evidence", "import", "--project", project, "--bundle", bundleFile, "--artifact", artifact, "--json"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /"trust_level": "T1"/);
    res = runCli(["evidence", "list", "--project", project, "--json"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /ev_fixture_marker|bundle_id/);
    const index = JSON.parse(fs.readFileSync(path.join(project, "evidence", "index.json"), "utf8"));
    const bundleId = index.bundles[0].bundle_id;
    res = runCli(["evidence", "show", "--project", project, "--bundle-id", bundleId, "--json"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /Synthetic marker/);
    res = runCli(["evidence", "verify", "--project", project, "--artifact", artifact, "--json"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const receipt = JSON.parse(fs.readFileSync(path.join(project, "receipts", "evidence-verify.json"), "utf8"));
    assert.equal(receipt.command, "evidence");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.9.0 phase 1: registry resolver refuses loose pins, missing licenses, shell strings, and forbidden effects", async () => {
  const reg = await import("../lib/tool-registry.mjs");
  const registry = reg.loadToolRegistry(path.resolve(__dirname, ".."));
  assert.deepEqual(reg.validateToolRegistry(registry), []);
  const rea = registry.tools.find((t) => t.id === "rea");
  const ghidra = registry.tools.find((t) => t.id === "ghidra");
  const ps2recomp = registry.tools.find((t) => t.id === "ps2recomp");
  const ps2Analyzer = registry.tools.find((t) => t.id === "ps2x-analyzer");
  const dolRecomp = registry.tools.find((t) => t.id === "dolrecomp");
  assert.equal(rea.pin.version, "7.2.0");
  assert.match(rea.pin.integrity, /^sha512-/);
  assert.equal(ghidra.maturity, "planned");
  assert.equal(ghidra.runnable, false, "Ghidra is not represented as an executable adapter before its export contract exists");
  assert.equal(ps2recomp.maturity, "experimental");
  assert.equal(ps2recomp.runnable, true, "PS2 codegen is runnable without claiming a complete target runtime");
  assert.equal(ps2Analyzer.maturity, "experimental");
  assert.equal(ps2Analyzer.runnable, true, "PS2 ELF analyzer is an explicitly labeled fallback");
  assert.equal(dolRecomp.maturity, "experimental");
  assert.equal(dolRecomp.runnable, true, "DolRecomp is runnable only for the audited standalone DOL codegen capabilities");
  assert.equal(dolRecomp.license.spdx, "GPL-3.0-or-later");
  assert.equal(reg.resolveToolCapability(registry, "ps2-static-recomp-codegen").tool.id, "ps2recomp");
  assert.equal(reg.resolveToolCapability(registry, "ps2-elf-analyzer-fallback").tool.id, "ps2x-analyzer");
  assert.equal(reg.resolveToolCapability(registry, "gamecube-static-recomp-codegen", { toolId: "dolrecomp" }).tool.id, "dolrecomp");
  assert.equal(reg.resolveToolCapability(registry, "wii-static-recomp-codegen", { toolId: "dolrecomp" }).tool.id, "dolrecomp");
  assert.equal(reg.resolveToolCapability(registry, "artifact-inventory").tool.id, "rea");
  assert.throws(() => reg.resolveToolCapability(registry, "setup"), /unknown|forbidden|not.*capabilit/i);
  assert.throws(() => reg.resolveToolCapability(registry, "runtime-capture"), /unknown|forbidden|effect/i);

  const mutate = (fn) => { const r = structuredClone(registry); fn(r.tools.find((t) => t.id === "rea")); return reg.validateToolRegistry(r); };
  assert.ok(mutate((t) => { t.pin.version = "latest"; }).length > 0);
  assert.ok(mutate((t) => { t.license = { spdx: "", status: "unknown" }; }).length > 0);
  assert.ok(mutate((t) => { t.commands["artifact-inventory"].argv = "rea inspect-artifact {input} --json"; }).length > 0);
  assert.ok(mutate((t) => { t.commands["artifact-inventory"].argv = ["inspect-artifact", "{input}", ";", "rm"]; }).length > 0);
  assert.ok(mutate((t) => { t.commands["artifact-inventory"].effects = ["network"]; }).length > 0);
  assert.ok(mutate((t) => { t.discovery.executables = ["npx"]; }).length > 0);
});

test("v3.9.0 phase 1: auditable runner caps output, scrubs env, redacts secrets, and hashes provenance", async () => {
  const runner = await import("../lib/tool-runner.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-runner-"));
  try {
    const project = path.join(root, "project");
    fs.mkdirSync(project, { recursive: true });
    const input = path.join(root, "input.txt");
    fs.writeFileSync(input, "input bytes\n", "utf8");
    const exe = installFakeTool(path.join(root, "bin"), "fake-tool", `
      const args = process.argv.slice(2);
      if (args.includes("--version")) { console.log("fake-tool 1.2.3"); process.exit(0); }
      console.log(JSON.stringify({ ok: true, secret: process.env.SECRET_TOKEN || null, allowed: process.env.ALLOWED_VALUE || null, args }));
    `);
    const descriptor = {
      id: "fake-tool", name: "Fake Tool", capabilities: ["inspect"], tier: "core", maturity: "experimental",
      license: { spdx: "MIT", status: "verified" }, pin: { kind: "version", version: "1.2.3" },
      platforms: ["linux", "darwin", "win32"], discovery: { executables: ["fake-tool"] },
      version_probe: { argv: ["--version"], expected_substring: "1.2.3" },
      commands: { inspect: { argv: ["inspect", "{input}", "--json"], effects: ["read_only"], timeout_ms: 5000, max_output_bytes: 4096 } },
      effects: ["read_only"], env_allowlist: ["ALLOWED_VALUE"],
    };
    const run = runner.runAuditableTool({
      descriptor, capability: "inspect", executable: exe, inputPath: input, projectDir: project,
      env: { ...process.env, SECRET_TOKEN: "do-not-leak", ALLOWED_VALUE: "visible" },
    });
    assert.equal(run.ok, true, JSON.stringify(run));
    assert.equal(run.trust_level, "T2");
    assert.match(run.run_id, /^[0-9a-f]{64}$/);
    assert.equal(run.input.sha256, sha256Hex(fs.readFileSync(input)));
    assert.ok(fs.existsSync(path.join(project, "evidence", "tool-runs", `${run.run_id}.json`)));
    assert.doesNotMatch(JSON.stringify(run), /do-not-leak/);
    assert.match(JSON.stringify(run), /visible|ALLOWED_VALUE/);

    const noisy = installFakeTool(path.join(root, "bin2"), "noisy-tool", `console.log("x".repeat(10000));`);
    const capped = runner.runAuditableTool({
      descriptor: { ...descriptor, id: "noisy-tool", commands: { inspect: { argv: ["inspect", "{input}"], effects: ["read_only"], timeout_ms: 5000, max_output_bytes: 128 } } },
      capability: "inspect", executable: noisy, inputPath: input, projectDir: project, env: process.env,
    });
    assert.equal(capped.ok, false);
    assert.match(capped.failure.kind, /output|too_large|limit/i);

    const spec = runner.buildSpawnSpec("C:\\tools\\rea.cmd", ["inspect-artifact", "C:\\path with space\\app.asar", "--json"], { platform: "win32" });
    assert.equal(spec.shell, false);
    assert.match(spec.command.toLowerCase(), /cmd\.exe$/);
    assert.ok(spec.args.join(" ").includes("path with space"));
    assert.throws(() => runner.buildSpawnSpec("C:\\tools\\rea.cmd", ["x\" & calc"], { platform: "win32" }), /quote|unsafe|shim/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.9.0 phase 1: tools CLI lists, resolves, preflights, and refuses forbidden capabilities", async () => {
  let res = runCli(["tools", "list", "--json"]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /"id": "rea"/);
  assert.match(res.stdout, /"maturity": "planned"/);
  res = runCli(["tools", "resolve", "--capability", "artifact-inventory", "--json"]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /inspect-artifact/);
  res = runCli(["tools", "resolve", "--capability", "setup", "--json"]);
  assert.notEqual(res.status, 0);
  assert.match(res.stdout + res.stderr, /forbidden|unknown|not.*capabilit/i);
  res = runCli(["tools", "preflight", "--tool", "rea", "--executable", path.join(os.tmpdir(), "missing-rea"), "--json"]);
  assert.notEqual(res.status, 0);
  assert.match(res.stdout + res.stderr, /not found|missing|unsupported/i);
});

test("v3.9.0 phase 1: REA M2 fake produces T2, M1 caps at T1, catalog drift downgrades", async () => {
  const rea = await import("../lib/adapters/rea.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-rea-"));
  try {
    const project = path.join(root, "project");
    fs.mkdirSync(project, { recursive: true });
    const artifact = path.join(root, "artifact.zip");
    fs.writeFileSync(artifact, makeZip([{ name: "hello.txt", data: Buffer.from("hello\n"), method: 0 }]));
    const catalog = rea.REA_CATALOG_IDENTITY;
    const fakeBody = `
      const args = process.argv.slice(2);
      const catalog = ${JSON.stringify(catalog)};
      if (args[0] === "--version" || args[0] === "version") { console.log("rea-agents 7.2.0"); process.exit(0); }
      if (args[0] === "providers" || args[0] === "capabilities") {
        console.log(JSON.stringify({ capabilities: [], server_identity: { package: { name: "rea-agents", version: "7.2.0" }, catalog } }));
        process.exit(0);
      }
      if (args[0] === "inspect-artifact") {
        console.log(JSON.stringify({ evidence_id: "ev_rea_fixture", evidence_format: 2, operation: "inspect_artifact",
          subject: { identity: { kind: "file", sha256: process.env.FIXTURE_SHA256, format: "zip" }, name: "artifact.zip" },
          provider: { id: "rea-artifact-graph", version: "1" }, limitations: ["Synthetic fixture"], normalized_result: { entries: ["hello.txt"] } }));
        process.exit(0);
      }
      console.error("unexpected", args); process.exit(2);
    `;
    const exe = installFakeTool(path.join(root, "bin"), "rea", fakeBody);
    const registry = await import("../lib/tool-registry.mjs");
    const descriptor = registry.loadToolRegistry().tools.find((tool) => tool.id === "rea");
    const unsupported = registry.preflightTool(descriptor, { executable: exe, nodeVersion: "v20.20.2" });
    assert.equal(unsupported.ok, false);
    assert.match(unsupported.reasons.join("; "), /unsupported_environment/);
    // The fake executable runs under the host Node, but the adapter contract
    // is exercised as the supported REA runtime; production defaults to
    // process.version and therefore refuses REA on Portify's Node 20 core.
    const result = rea.runReaCapability({
      projectDir: project, capability: "artifact-inventory", inputPath: artifact, executable: exe,
      env: { ...process.env, FIXTURE_SHA256: sha256Hex(fs.readFileSync(artifact)) },
      nodeVersion: "v24.22.1",
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.assessment.trust_level, "T2");
    assert.equal(result.bundle.producer.mode, "M2");

    const m1 = rea.mapReaEvidenceToBundle(JSON.parse(JSON.stringify({
      evidence_id: "ev_rea_m1", evidence_format: 2, operation: "inspect_artifact",
      subject: { identity: { kind: "file", sha256: sha256Hex(fs.readFileSync(artifact)), format: "zip" }, name: "artifact.zip" },
      limitations: [], normalized_result: { entries: ["hello.txt"] },
    })), { artifactPath: artifact });
    const ev = await import("../lib/evidence.mjs");
    assert.equal(ev.assessEvidenceBundle(m1, { artifactPath: artifact, projectDir: project }).trust_level, "T1");

    const driftExe = installFakeTool(path.join(root, "bin-drift"), "rea", fakeBody.replace(catalog.digests.combined_sha256, "0".repeat(64)));
    const drift = rea.runReaCapability({
      projectDir: project, capability: "artifact-inventory", inputPath: artifact, executable: driftExe,
      env: { ...process.env, FIXTURE_SHA256: sha256Hex(fs.readFileSync(artifact)) },
      nodeVersion: "v24.22.1",
    });
    assert.notEqual(drift.assessment.trust_level, "T2", "catalog drift must downgrade");
    assert.match(JSON.stringify(drift), /catalog.*drift|drift.*catalog/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.9.0 phase 1: Electron, .NET, and N64 class profiles report unknowns honestly", async () => {
  const profiles = await import("../lib/class-profiles.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-classes-"));
  try {
    const electron = path.join(root, "electron");
    fs.mkdirSync(path.join(electron, "native"), { recursive: true });
    fs.writeFileSync(path.join(electron, "package.json"), JSON.stringify({ name: "fixture", main: "main.js" }), "utf8");
    fs.writeFileSync(path.join(electron, "main.js"), "const { ipcMain } = require('electron'); ipcMain.handle('x', () => 1);\n", "utf8");
    fs.writeFileSync(path.join(electron, "preload.js"), "const { contextBridge, ipcRenderer } = require('electron');\n", "utf8");
    fs.writeFileSync(path.join(electron, "native", "addon.node"), Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
    const e = profiles.inspectElectronTarget(electron);
    assert.equal(e.detected, true);
    assert.equal(e.entry_point, "main.js");
    assert.ok(e.native_addons.some((x) => x.endsWith("addon.node")));
    assert.ok(e.unknowns.length > 0);
    assert.notEqual(e.maturity, "stable");

    const pe = Buffer.alloc(1024);
    pe.writeUInt16LE(0x5a4d, 0);
    pe.writeUInt32LE(128, 60);
    pe.write("PE\0\0", 128, "ascii");
    pe.writeUInt16LE(0x8664, 132);
    pe.writeUInt16LE(1, 134);
    pe.writeUInt16LE(240, 148);
    pe.writeUInt16LE(0x020b, 152);
    pe.writeUInt32LE(4096, 152 + 224);
    pe.writeUInt32LE(72, 152 + 228);
    pe.write("FixtureAssembly\0System.Runtime\0DllImport\0kernel32.dll\0", 512, "ascii");
    const dll = path.join(root, "Fixture.dll");
    fs.writeFileSync(dll, pe);
    const d = profiles.inspectDotnetTarget(dll);
    assert.equal(d.detected, true);
    assert.equal(d.has_clr_header, true);
    assert.ok(d.native_boundaries.length > 0);
    assert.ok(d.unknowns.some((x) => /native|IL2CPP|runtime/i.test(x)));

    const rom = path.join(root, "fixture.z64");
    const romBytes = Buffer.alloc(4096);
    romBytes.set([0x80, 0x37, 0x12, 0x40], 0);
    fs.writeFileSync(rom, romBytes);
    const noElf = profiles.inspectN64Target({ romPath: rom });
    assert.equal(noElf.detected, true);
    assert.equal(noElf.ready_for_static_recomp, false);
    assert.ok(noElf.unknowns.some((x) => /ELF/i.test(x)));
    const elf = path.join(root, "fixture.elf");
    const elfBytes = Buffer.alloc(256);
    elfBytes.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1], 0);
    elfBytes.writeUInt16LE(8, 18); // EM_MIPS
    fs.writeFileSync(elf, elfBytes);
    const toml = path.join(root, "fixture.toml");
    fs.writeFileSync(toml, 'input = "fixture.z64"\nelf = "fixture.elf"\noutput = "out"\n', "utf8");
    const malformed = profiles.inspectN64Target({ romPath: rom, elfPath: elf, tomlPath: toml, runtime: "declared-runtime" });
    assert.equal(malformed.ready_for_static_recomp, false, "unrelated TOML keys must not satisfy N64Recomp preflight");
    assert.ok(malformed.unknowns.some((x) => /invalid or missing fields/i.test(x)));

    const symbolsPath = path.join(root, "fixture.syms.toml");
    fs.writeFileSync(symbolsPath, "# synthetic symbols metadata\n", "utf8");
    const n64Adapter = await import("../lib/adapters/n64recomp.mjs");
    assert.equal(n64Adapter.inspectN64Symbols(symbolsPath).valid, false, "a hashable but empty symbols file is not valid metadata");
    fs.writeFileSync(
      symbolsPath,
      '[[section]]\nname = "code"\nrom = 0\nvram = 0x80080000\nsize = 0x20\n\n[[section.functions]]\nname = "boot"\nvram = 0x80080000\nsize = 0x20\n',
      "utf8"
    );
    fs.mkdirSync(path.join(root, "out"));
    fs.writeFileSync(
      toml,
      '[input]\nentrypoint = 0x80080000\noutput_func_path = "out"\nrom_file_path = "fixture.z64"\nsymbols_file_path = "fixture.syms.toml"\n',
      "utf8"
    );
    const ready = profiles.inspectN64Target({ romPath: rom, elfPath: elf, tomlPath: toml, runtime: "declared-runtime" });
    assert.equal(ready.ready_for_static_recomp, true);
    assert.equal(ready.toml.mode, "symbols");
    assert.equal(ready.symbols.valid, true);
    assert.equal(ready.symbols.sections, 1);
    assert.equal(ready.symbols.functions, 1);
    assert.match(ready.toml.references.symbols_file_path.sha256, /^[0-9a-f]{64}$/);
    assert.notEqual(ready.maturity, "beta");

    const elfOutput = path.join(root, "elf-out");
    fs.mkdirSync(elfOutput);
    const elfConfig = path.join(root, "elf-mode.toml");
    fs.writeFileSync(elfConfig, '[input]\nelf_path = "fixture.elf"\noutput_func_path = "elf-out"\n', "utf8");
    const elfMode = profiles.inspectN64Target({ tomlPath: elfConfig });
    assert.equal(elfMode.toml.mode, "elf");
    assert.equal(elfMode.detected, true, "MIPS ELF input can identify the N64 profile without a separate ROM");
    assert.equal(elfMode.toml.valid, true, "ELF input mode does not require symbols, ROM, or an entrypoint");
    assert.match(elfMode.toml.validation_scope, /not a full TOML parse/);
    assert.equal(elfMode.ready_for_static_recomp, true);

    const invalidElf = path.join(root, "invalid-endian.elf");
    const invalidElfBytes = Buffer.from(elfBytes);
    invalidElfBytes[5] = 0;
    fs.writeFileSync(invalidElf, invalidElfBytes);
    fs.writeFileSync(elfConfig, '[input]\nelf_path = "invalid-endian.elf"\noutput_func_path = "elf-out"\n', "utf8");
    const invalidElfMode = profiles.inspectN64Target({ tomlPath: elfConfig });
    assert.equal(invalidElfMode.elf.valid, false, "invalid ELF class/data encodings do not default to little-endian");
    assert.equal(invalidElfMode.ready_for_static_recomp, false);

    const generatedDir = path.join(root, "generated");
    fs.mkdirSync(generatedDir);
    fs.writeFileSync(path.join(generatedDir, "funcs_0.c"), "#include \"funcs.h\"\nvoid func_boot(void) {}\n", "utf8");
    fs.writeFileSync(path.join(generatedDir, "funcs.h"), "#pragma once\n", "utf8");
    const outputInventory = n64Adapter.inspectN64RecompOutput(generatedDir);
    const schema = await import("../lib/schema.mjs");
    assert.deepEqual(schema.validateAgainstJsonSchema(outputInventory, schema.loadSchema(path.resolve(__dirname, ".."), "n64recomp-output.schema.json")), []);
    assert.equal(outputInventory.valid, true);
    assert.equal(outputInventory.source_file_count, 1);
    assert.match(outputInventory.files.find((f) => f.name === "funcs_0.c").sha256, /^[0-9a-f]{64}$/);
    const emptyOutput = path.join(root, "empty-generated");
    fs.mkdirSync(emptyOutput);
    const emptyInventory = n64Adapter.inspectN64RecompOutput(emptyOutput);
    assert.equal(emptyInventory.valid, false);
    assert.ok(emptyInventory.errors.some((error) => /no generated C source/i.test(error)));

    const mixedOutput = path.join(root, "mixed-out");
    fs.mkdirSync(mixedOutput);
    const mixedConfig = path.join(root, "mixed-mode.toml");
    fs.writeFileSync(mixedConfig, '[input]\nelf_path = "fixture.elf"\nsymbols_file_path = "fixture.syms.toml"\nrom_file_path = "fixture.z64"\noutput_func_path = "mixed-out"\n', "utf8");
    const mixedMode = profiles.inspectN64Target({ tomlPath: mixedConfig });
    assert.equal(mixedMode.toml.valid, false, "upstream input modes are mutually exclusive");

    fs.writeFileSync(path.join(root, "out", "existing.c"), "do not overwrite\n", "utf8");
    const occupiedOutput = profiles.inspectN64Target({ romPath: rom, tomlPath: toml });
    assert.equal(occupiedOutput.toml.valid, false, "preflight refuses output directories that could overwrite existing work");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("N64Recomp CLI runs codegen with mode-specific hashes and rejects invalid output", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-n64recomp-run-"));
  try {
    const project = path.join(root, "project");
    fs.mkdirSync(project);
    const rom = path.join(root, "fixture.z64");
    const romBytes = Buffer.alloc(4096);
    romBytes.set([0x80, 0x37, 0x12, 0x40], 0);
    fs.writeFileSync(rom, romBytes);
    const symbols = path.join(root, "fixture.syms.toml");
    fs.writeFileSync(symbols, '[[section]]\nname = "code"\nrom = 0\nvram = 0x80080000\nsize = 0x20\n\n[[section.functions]]\nname = "boot"\nvram = 0x80080000\nsize = 0x20\n', "utf8");
    const outputDir = path.join(root, "generated");
    fs.mkdirSync(outputDir);
    const config = path.join(root, "n64recomp.toml");
    fs.writeFileSync(config, '[input]\noutput_func_path = "generated"\nrom_file_path = "fixture.z64"\nsymbols_file_path = "fixture.syms.toml"\n', "utf8");
    const fake = installFakeTool(path.join(root, "bin"), "N64Recomp", `
      import fs from "node:fs";
      import path from "node:path";
      const configPath = process.argv[2];
      const toml = fs.readFileSync(configPath, "utf8");
      const output = toml.match(/^output_func_path\\s*=\\s*"([^"]+)"/m)?.[1];
      if (!output) process.exit(2);
      const dir = path.resolve(path.dirname(configPath), output);
      fs.writeFileSync(path.join(dir, "funcs_0.c"), "void func_boot(void) {}\\n");
      fs.writeFileSync(path.join(dir, "funcs.h"), "#pragma once\\n");
    `);
    let res = runCli([
      "tools", "run", "--tool", "n64recomp", "--capability", "n64-static-recomp-codegen",
      "--input", config, "--executable", fake, "--project", project, "--json",
    ]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const result = JSON.parse(res.stdout);
    assert.equal(result.ok, true);
    assert.equal(result.trust_level, "T1", "binary hash is recorded but is not tied to the upstream commit");
    assert.equal(result.run.additional_inputs.length, 2);
    assert.ok(result.run.additional_inputs.every((input) => input.unchanged));
    assert.deepEqual(result.run.output_artifacts.map((artifact) => artifact.name).sort(), ["funcs.h", "funcs_0.c"]);
    assert.equal(result.run.output_inventory.valid, true);
    assert.equal(result.run.input.sha256, (await import("../lib/evidence.mjs")).hashArtifact(config).sha256);
    assert.ok(fs.existsSync(path.join(project, "evidence", "tool-runs", `${result.run_id}.json`)));

    const elf = Buffer.alloc(256);
    elf.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1], 0);
    elf.writeUInt16LE(8, 18);
    fs.writeFileSync(path.join(root, "fixture.elf"), elf);
    fs.mkdirSync(path.join(root, "elf-generated"));
    const elfConfig = path.join(root, "elf-mode.toml");
    fs.writeFileSync(elfConfig, '[input]\nelf_path = "fixture.elf"\noutput_func_path = "elf-generated"\n', "utf8");
    res = runCli([
      "tools", "run", "--tool", "n64recomp", "--capability", "n64-static-recomp-codegen",
      "--input", elfConfig, "--executable", fake, "--project", project, "--json",
    ]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const elfResult = JSON.parse(res.stdout);
    assert.deepEqual(elfResult.run.additional_inputs.map((input) => input.role), ["elf"]);
    assert.equal(elfResult.run.output_inventory.valid, true);

    const failedOutputDir = path.join(root, "empty-generated");
    fs.mkdirSync(failedOutputDir);
    const failedConfig = path.join(root, "invalid-output.toml");
    fs.writeFileSync(failedConfig, '[input]\noutput_func_path = "empty-generated"\nrom_file_path = "fixture.z64"\nsymbols_file_path = "fixture.syms.toml"\n', "utf8");
    const noOutputFake = installFakeTool(path.join(root, "bin-no-output"), "N64Recomp", "process.exit(0);");
    res = runCli([
      "tools", "run", "--tool", "n64recomp", "--capability", "n64-static-recomp-codegen",
      "--input", failedConfig, "--executable", noOutputFake, "--json",
    ]);
    assert.equal(res.status, 1, res.stdout + res.stderr);
    const invalidResult = JSON.parse(res.stdout);
    assert.equal(invalidResult.ok, false);
    assert.equal(invalidResult.run.trust_level, "T0");
    assert.match(invalidResult.run.failure.message, /no generated C source/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("DolRecomp CLI validates standalone DOL and inventories GameCube/Wii codegen", async () => {
  const adapter = await import("../lib/adapters/dolrecomp.mjs");
  const schema = await import("../lib/schema.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-dolrecomp-"));
  try {
    const project = path.join(root, "project");
    fs.mkdirSync(project);
    const dolPath = path.join(root, "fixture.dol");
    const dol = Buffer.alloc(0x104);
    dol.writeUInt32BE(0x100, 0x00);
    dol.writeUInt32BE(0x80003100, 0x48);
    dol.writeUInt32BE(4, 0x90);
    dol.writeUInt32BE(0x80003100, 0xe0);
    dol.writeUInt32BE(0x60000000, 0x100);
    fs.writeFileSync(dolPath, dol);
    const input = adapter.inspectDolFile(dolPath);
    assert.equal(input.valid, true, input.errors.join("; "));
    assert.equal(input.entry_point, 0x80003100);
    const truncatedDol = path.join(root, "truncated.dol");
    fs.writeFileSync(truncatedDol, Buffer.alloc(0xff));
    assert.equal(adapter.inspectDolFile(truncatedDol).valid, false);
    const invalidSectionDol = Buffer.from(dol);
    invalidSectionDol.writeUInt32BE(0xffffff00, 0x00);
    const invalidSectionPath = path.join(root, "invalid-section.dol");
    fs.writeFileSync(invalidSectionPath, invalidSectionDol);
    assert.match(adapter.inspectDolFile(invalidSectionPath).errors.join("; "), /outside the file/i);

    const fake = installFakeTool(path.join(root, "bin"), "dolrecomp", `
      import fs from "node:fs";
      import path from "node:path";
      const args = process.argv.slice(2);
      const output = args[args.length - 1];
      fs.mkdirSync(path.join(output, "generated", "chunks"), { recursive: true });
      fs.writeFileSync(path.join(output, "generated", "generated.c"), "void guest_entry(void) {}\\n");
      fs.writeFileSync(path.join(output, "generated", "generated.h"), "#pragma once\\n");
      fs.writeFileSync(path.join(output, "generated", "chunks", "chunk_0.c"), "void chunk_0(void) {}\\n");
      console.log(JSON.stringify(args));
    `);
    const outputRoot = path.join(project, "gc-output");
    let res = runCli([
      "tools", "run", "--tool", "dolrecomp", "--capability", "gamecube-static-recomp-codegen",
      "--input", dolPath, "--output", outputRoot, "--executable", fake, "--project", project, "--json",
    ]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    let result = JSON.parse(res.stdout);
    assert.equal(result.ok, true);
    assert.equal(result.trust_level, "T1");
    assert.equal(result.run.output_inventory.profile_id, "dolrecomp-output");
    assert.equal(result.run.output_inventory.source_file_count, 2);
    assert.equal(result.run.output_inventory.header_file_count, 1);
    assert.equal(result.run.output_artifacts.length, 3);
    assert.ok(result.run.argv.includes("--gamecube"));
    assert.deepEqual(schema.validateAgainstJsonSchema(
      adapter.inspectDolRecompOutput(outputRoot),
      schema.loadSchema(path.resolve(__dirname, ".."), "dolrecomp-output.schema.json")
    ), []);

    const wiiOutput = path.join(project, "wii-output");
    res = runCli([
      "tools", "run", "--tool", "dolrecomp", "--capability", "wii-static-recomp-codegen",
      "--input", dolPath, "--output", wiiOutput, "--title-id", "suke01",
      "--executable", fake, "--project", project, "--json",
    ]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    result = JSON.parse(res.stdout);
    assert.equal(result.ok, true);
    assert.ok(result.run.argv.includes("SUKE01"), "Wii title ID is normalized to uppercase");

    res = runCli([
      "tools", "run", "--tool", "dolrecomp", "--capability", "wii-static-recomp-codegen",
      "--input", dolPath, "--output", path.join(project, "invalid-wii"), "--title-id", "short",
      "--executable", fake, "--json",
    ]);
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.match(JSON.parse(res.stdout).error, /title-id/i);

    res = runCli([
      "tools", "run", "--tool", "dolrecomp", "--capability", "gamecube-static-recomp-codegen",
      "--input", dolPath, "--output", outputRoot, "--executable", fake, "--json",
    ]);
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.match(JSON.parse(res.stdout).reasons.join("; "), /already exists/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("PS2Recomp CLI validates PS2 ELF/Ghidra map and hashes generated C++", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-ps2recomp-run-"));
  try {
    const ps2Adapter = await import("../lib/adapters/ps2recomp.mjs");
    const ps2Schema = await import("../lib/schema.mjs");
    const project = path.join(root, "project");
    fs.mkdirSync(project);
    const elfPath = path.join(root, "game.elf");
    const elf = Buffer.alloc(256);
    elf.set([0x7f, 0x45, 0x4c, 0x46, 1, 1, 1], 0);
    elf.writeUInt16LE(8, 18);
    fs.writeFileSync(elfPath, elf);
    const csvPath = path.join(root, "functions.csv");
    fs.writeFileSync(csvPath, "Name,Start,End,Size\nmain,0x00100000,0x00100020,32\n", "utf8");
    const functionMap = ps2Adapter.inspectPs2GhidraMap(csvPath, elfPath);
    assert.equal(functionMap.valid, true, functionMap.errors.join("; "));
    assert.equal(functionMap.input_elf.sha256, sha256Hex(fs.readFileSync(elfPath)));
    assert.equal(functionMap.source.sha256, sha256Hex(fs.readFileSync(csvPath)));
    assert.deepEqual(ps2Schema.validateAgainstJsonSchema(
      functionMap,
      ps2Schema.loadSchema(path.resolve(__dirname, ".."), "ps2-ghidra-map.schema.json")
    ), []);
    const overlappingMap = path.join(root, "overlapping-functions.csv");
    fs.writeFileSync(overlappingMap, "Name,Start,End,Size\nfirst,0x1000,0x1020,32\nsecond,0x1010,0x1030,32\n");
    assert.match(ps2Adapter.inspectPs2GhidraMap(overlappingMap, elfPath).errors.join("; "), /overlap/i);
    const duplicateMap = path.join(root, "duplicate-functions.csv");
    fs.writeFileSync(duplicateMap, "Name,Start,End,Size\nsame,0x1000,0x1020,32\nsame,0x1020,0x1040,32\n");
    assert.match(ps2Adapter.inspectPs2GhidraMap(duplicateMap, elfPath).errors.join("; "), /duplicate function name/i);
    const outputDir = path.join(root, "generated");
    fs.mkdirSync(outputDir);
    const config = path.join(root, "ps2recomp.toml");
    fs.writeFileSync(config, `[general]\ninput = ${JSON.stringify(elfPath)}\noutput = ${JSON.stringify(outputDir)}\nghidra_output = ${JSON.stringify(csvPath)}\n`, "utf8");
    const fake = installFakeTool(path.join(root, "bin"), "ps2_recomp", `
      import fs from "node:fs";
      import path from "node:path";
      const configPath = process.argv[2];
      const toml = fs.readFileSync(configPath, "utf8");
      const output = toml.match(/^output\\s*=\\s*"([^"]+)"/m)?.[1];
      if (!output) process.exit(2);
      fs.writeFileSync(path.join(output, "game.cpp"), "void ps2_entry() {}\\n");
      fs.writeFileSync(path.join(output, "ps2_runtime.h"), "#pragma once\\n");
    `);
    let res = runCli([
      "tools", "run", "--tool", "ps2recomp", "--capability", "ps2-static-recomp-codegen",
      "--input", config, "--executable", fake, "--project", project, "--json",
    ]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const result = JSON.parse(res.stdout);
    assert.equal(result.ok, true);
    assert.equal(result.trust_level, "T1");
    assert.equal(result.ghidra_map.profile_id, "ps2-ghidra-function-map");
    assert.equal(result.ghidra_map.valid, true);
    assert.equal(result.ghidra_map.function_count, 1);
    assert.equal(result.ghidra_map.input_elf_sha256, sha256Hex(fs.readFileSync(elfPath)));
    assert.deepEqual(result.run.additional_inputs.map((input) => input.role).sort(), ["ghidra-function-map", "ps2-elf"]);
    assert.equal(result.run.output_inventory.profile_id, "ps2recomp-output");
    assert.equal(result.run.output_inventory.source_file_count, 1);
    assert.deepEqual(result.run.output_artifacts.map((file) => file.name).sort(), ["game.cpp", "ps2_runtime.h"]);
    assert.deepEqual(ps2Schema.validateAgainstJsonSchema(
      ps2Adapter.inspectPs2RecompOutput(outputDir),
      ps2Schema.loadSchema(path.resolve(__dirname, ".."), "ps2recomp-output.schema.json")
    ), []);
    assert.ok(fs.existsSync(path.join(project, "evidence", "tool-runs", `${result.run_id}.json`)));

    const invalidCsv = path.join(root, "invalid.csv");
    fs.writeFileSync(invalidCsv, "not,a,PS2,map\n", "utf8");
    const invalidConfig = path.join(root, "invalid-ghidra.toml");
    fs.writeFileSync(invalidConfig, `[general]\ninput = ${JSON.stringify(elfPath)}\noutput = ${JSON.stringify(path.join(root, "not-created"))}\nghidra_output = ${JSON.stringify(invalidCsv)}\n`, "utf8");
    res = runCli([
      "tools", "run", "--tool", "ps2recomp", "--capability", "ps2-static-recomp-codegen",
      "--input", invalidConfig, "--executable", fake, "--json",
    ]);
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.match(JSON.parse(res.stdout).reasons.join("; "), /CSV header/i);

    const analyzerOutput = path.join(root, "analyzed.toml");
    const analyzerOutputDir = path.join(project, "generated-by-analyzer");
    fs.mkdirSync(analyzerOutputDir);
    const analyzer = installFakeTool(path.join(root, "bin-analyzer"), "ps2_analyzer", `
      import fs from "node:fs";
      import path from "node:path";
      const [input, output] = process.argv.slice(2);
      if (!input || !output || !fs.existsSync(input)) process.exit(2);
      fs.writeFileSync(output, "[general]\\ninput = " + JSON.stringify(input) + "\\noutput = " + JSON.stringify(path.join(process.cwd(), "generated-by-analyzer")) + "\\n");
    `);
    res = runCli([
      "tools", "run", "--tool", "ps2x-analyzer", "--capability", "ps2-elf-analyzer-fallback",
      "--input", elfPath, "--output", analyzerOutput, "--executable", analyzer, "--project", project, "--json",
    ]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const analyzed = JSON.parse(res.stdout);
    assert.equal(analyzed.ok, true);
    assert.equal(analyzed.trust_level, "T1");
    assert.equal(analyzed.run.input.sha256, sha256Hex(fs.readFileSync(elfPath)));
    assert.equal(analyzed.run.output_inventory.profile_id, "ps2-analyzer-output");
    assert.equal(analyzed.run.output_inventory.source_file_count, 0);
    assert.equal(analyzed.run.output_artifacts[0].name, "analyzed.toml");
    assert.equal(analyzed.run.output_inventory.semantic_validation.profile_id, "ps2-analyzer-config");
    assert.equal(analyzed.run.output_inventory.semantic_validation.valid, true);
    assert.deepEqual(ps2Schema.validateAgainstJsonSchema(
      ps2Adapter.inspectPs2AnalyzerOutput(analyzerOutput, { inputPath: elfPath }),
      ps2Schema.loadSchema(path.resolve(__dirname, ".."), "ps2-analyzer-output.schema.json")
    ), []);

    const mismatchedOutput = path.join(root, "mismatched.toml");
    const mismatchedAnalyzer = installFakeTool(path.join(root, "bin-mismatch"), "ps2_analyzer", `
      import fs from "node:fs";
      import path from "node:path";
      const [input, output] = process.argv.slice(2);
      fs.writeFileSync(output, "[general]\\ninput = " + JSON.stringify(path.join(path.dirname(input), "other.elf")) + "\\noutput = " + JSON.stringify(path.join(process.cwd(), "generated-by-analyzer")) + "\\n");
    `);
    res = runCli([
      "tools", "run", "--tool", "ps2x-analyzer", "--capability", "ps2-elf-analyzer-fallback",
      "--input", elfPath, "--output", mismatchedOutput, "--executable", mismatchedAnalyzer, "--project", project, "--json",
    ]);
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.match(JSON.parse(res.stdout).run.failure.message, /input.*same ELF/i);
    assert.equal(JSON.parse(res.stdout).run.output_inventory.semantic_validation.valid, false);

    const unsafeOutput = path.join(root, "unsafe-output.toml");
    const unsafePathAnalyzer = installFakeTool(path.join(root, "bin-unsafe-output"), "ps2_analyzer", `
      import fs from "node:fs";
      const [input, output] = process.argv.slice(2);
      fs.writeFileSync(output, "[general]\\ninput = " + JSON.stringify(input) + "\\noutput = " + JSON.stringify(process.cwd()) + "\\n");
    `);
    res = runCli([
      "tools", "run", "--tool", "ps2x-analyzer", "--capability", "ps2-elf-analyzer-fallback",
      "--input", elfPath, "--output", unsafeOutput, "--executable", unsafePathAnalyzer, "--project", project, "--json",
    ]);
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.match(JSON.parse(res.stdout).run.failure.message, /output.*empty/i);

    const malformedOutput = path.join(root, "malformed.toml");
    const malformedAnalyzer = installFakeTool(path.join(root, "bin-malformed"), "ps2_analyzer", `
      import fs from "node:fs";
      const [, output] = process.argv.slice(2);
      fs.writeFileSync(output, "[general\\ninput = \\"broken\\"\\n");
    `);
    res = runCli([
      "tools", "run", "--tool", "ps2x-analyzer", "--capability", "ps2-elf-analyzer-fallback",
      "--input", elfPath, "--output", malformedOutput, "--executable", malformedAnalyzer, "--project", project, "--json",
    ]);
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.match(JSON.parse(res.stdout).run.failure.message, /exactly one \[general\]|input is required/i);

    const preexistingOutput = path.join(root, "preexisting.toml");
    fs.writeFileSync(preexistingOutput, "keep me\n");
    res = runCli([
      "tools", "run", "--tool", "ps2x-analyzer", "--capability", "ps2-elf-analyzer-fallback",
      "--input", elfPath, "--output", preexistingOutput, "--executable", analyzer, "--json",
    ]);
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.match(JSON.parse(res.stdout).reasons.join("; "), /already exists/i);

    const danglingOutput = path.join(root, "dangling-output.toml");
    fs.symlinkSync(path.join(root, "missing-target.toml"), danglingOutput);
    res = runCli([
      "tools", "run", "--tool", "ps2x-analyzer", "--capability", "ps2-elf-analyzer-fallback",
      "--input", elfPath, "--output", danglingOutput, "--executable", analyzer, "--json",
    ]);
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.ok(fs.lstatSync(danglingOutput).isSymbolicLink(), "existing dangling symlink must not be followed");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.9.0 phase 1: doctor/verify/report/claims consume evidence without weakening gates", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-evidence-gates-"));
  try {
    const project = path.join(root, "project");
    let res = runCli(["init", "--dir", project, "--id", "evidence-gates", "--from", "windows-x64", "--to", "android-arm64", "--path", "compat-layer"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const { artifact, bundle } = evidenceFixture(root);
    const bundleFile = path.join(root, "bundle.json");
    fs.writeFileSync(bundleFile, JSON.stringify(bundle, null, 2) + "\n", "utf8");
    res = runCli(["evidence", "import", "--project", project, "--bundle", bundleFile, "--artifact", artifact]);
    assert.equal(res.status, 0, res.stdout + res.stderr);

    res = runCli(["doctor", "--project", project, "--require-evidence", "ev_fixture_marker"]);
    assert.match(res.stdout, /evidence\.trust/);
    assert.match(res.stdout, /Feasibility : CONDITIONAL/, "T1/no-source cannot become feasible");
    let receipt = JSON.parse(fs.readFileSync(path.join(project, "receipts", "gate-doctor.json"), "utf8"));
    assert.ok(receipt.evidence_summary?.bundles?.some((b) => b.trust_level === "T1"));
    assert.ok(receipt.ranked_paths.some((r) => r.evidence_refs?.some((e) => e.evidence_id === "ev_fixture_marker")));

    res = runCli(["verify", "--project", project, "--require-evidence", "ev_fixture_marker"]);
    assert.equal(res.status, 3, `T1 required evidence is INCOMPLETE, not PASSED\n${res.stdout}`);
    receipt = JSON.parse(fs.readFileSync(path.join(project, "receipts", "gate-verify-headless.json"), "utf8"));
    assert.ok(receipt.checks.some((c) => c.id === "evidence.trust" && c.status === "warn"));

    fs.writeFileSync(path.join(project, "NOTES.md"), "path_decision: compat-layer is selected.\n", "utf8");
    res = runCli(["claims", "lint", "--project", project, "--json"]);
    assert.notEqual(res.status, 0);
    assert.match(res.stdout, /structured-evidence|Evidence ID/i);
    fs.writeFileSync(path.join(project, "NOTES.md"), "path_decision: compat-layer is selected. Evidence: ev_fixture_marker\n", "utf8");
    res = runCli(["claims", "lint", "--project", project, "--json"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);

    const report = path.join(root, "report.html");
    res = runCli(["report", "--project", project, "--out", report]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const html = fs.readFileSync(report, "utf8");
    assert.match(html, /evidence_summary|T1/);
    assert.match(html, /Synthetic fixture only|limitations/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.9.0 phase 1: MCP evidence/tools surface is read-only", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-mcp-evidence-"));
  try {
    const project = path.join(root, "project");
    fs.mkdirSync(project, { recursive: true });
    const { artifact, bundle } = evidenceFixture(root);
    const bundleFile = path.join(root, "bundle.json");
    fs.writeFileSync(bundleFile, JSON.stringify(bundle, null, 2) + "\n", "utf8");
    let res = runCli(["evidence", "import", "--project", project, "--bundle", bundleFile, "--artifact", artifact]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const before = fs.readdirSync(path.join(project, "evidence", "bundles")).sort();
    const mcp = path.resolve(__dirname, "..", "mcp", "portify-mcp.mjs");
    const input = [
      { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "portify.tools_list", arguments: {} } },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "portify.evidence_verify", arguments: { project, artifact } } },
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "portify.evidence_import", arguments: { project, bundle: bundleFile, artifact } } },
      { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "portify.tools_run", arguments: { project, tool: "rea" } } },
    ].map((x) => JSON.stringify(x)).join("\n") + "\n";
    const out = spawnSync(process.execPath, [mcp], { input, encoding: "utf8", cwd: root });
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /portify\.tools_list/);
    assert.match(out.stdout, /portify\.evidence_verify/);
    assert.match(out.stdout, /read-only|CLI/i);
    assert.deepEqual(fs.readdirSync(path.join(project, "evidence", "bundles")).sort(), before);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.9.0 phase 1: migration recognizes evidence and refuses newer schemas untouched", async () => {
  const { inspectArtifacts, migrateArtifacts } = await import("../lib/migrate.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-evidence-migrate-"));
  try {
    fs.mkdirSync(path.join(root, "evidence", "bundles"), { recursive: true });
    fs.writeFileSync(path.join(root, "evidence", "index.json"), JSON.stringify({ schema_version: "1.0", bundles: [] }) + "\n", "utf8");
    const future = path.join(root, "evidence", "bundles", "future.json");
    fs.writeFileSync(future, JSON.stringify({ schema_version: "2.0", findings: [] }) + "\n", "utf8");
    const inspected = inspectArtifacts(root);
    assert.ok(inspected.some((a) => a.file.includes("evidence") && a.status === "newer-than-cli"));
    const before = fs.readFileSync(future, "utf8");
    const migrated = migrateArtifacts(root);
    assert.equal(migrated.ok, false);
    assert.equal(fs.readFileSync(future, "utf8"), before);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// v3.10.0 phase 0 sabotage contracts. Each test below was RED on the 3.9.0
// tree (see references/field-enforcement.md) and turns green in the phase
// that closes its gap. They are never weakened to reach green.
// ---------------------------------------------------------------------------
