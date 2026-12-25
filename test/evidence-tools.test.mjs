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
  assert.equal(ghidra.maturity, "experimental");
  assert.equal(ghidra.runnable, true, "Ghidra headless export is runnable as analysis evidence only, not decompilation");
  assert.equal(ps2recomp.license.status, "unverified", "PS2 GPL only-vs-or-later is unverified at the pin; bare GPLv3 text is not a verified grant");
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
    // Windows: the output-capped child can hold the project dir briefly
    // after exit (EBUSY in CI); retry cleanup instead of failing the test.
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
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
    assert.ok(emptyInventory.errors.some((error) => /no non-empty generated C source/i.test(error)));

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
    assert.match(invalidResult.run.failure.message, /no non-empty generated C source/i);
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
      const title = args.find((a) => /^[A-Z0-9]{6}$/.test(a));
      const stem = title ? path.join(output, title + "_generated", title) : path.join(output, "generated", "generated");
      fs.mkdirSync(path.join(path.dirname(stem), "chunks"), { recursive: true });
      fs.writeFileSync(stem + ".c", "void guest_entry(void) {}\\n");
      fs.writeFileSync(stem + ".h", "#pragma once\\n");
      fs.writeFileSync(path.join(path.dirname(stem), "chunks", "chunk_0.c"), "void chunk_0(void) {}\\n");
      console.log(JSON.stringify(args));
    `);
    // Symlinked parent (macOS /var -> /private/var tmpdirs) canonicalizes
    // instead of refusing; CI macos proved the refusal broke every run.
    if (process.platform !== "win32") {
      const linkParent = path.join(root, "link-parent");
      fs.symlinkSync(project, linkParent, "dir");
      const viaLink = adapter.runDolRecomp({
        capability: "gamecube-static-recomp-codegen", inputPath: dolPath,
        outputPath: path.join(linkParent, "gc-output-via-link"),
        executable: fake, projectDir: project,
      });
      assert.equal(viaLink.ok, true, (viaLink.reasons || []).join("; "));
    }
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

    // Wii without database/titles.txt is refused before the tool runs:
    // upstream would silently fall back to GameCube/titleless mode.
    res = runCli([
      "tools", "run", "--tool", "dolrecomp", "--capability", "wii-static-recomp-codegen",
      "--input", dolPath, "--output", path.join(project, "wii-no-titles"), "--title-id", "suke01",
      "--executable", fake, "--project", project, "--json",
    ]);
    assert.equal(res.status, 1, res.stdout + res.stderr);
    assert.match(JSON.parse(res.stdout).reasons.join("; "), /database\/titles\.txt/);

    fs.mkdirSync(path.join(project, "database"), { recursive: true });
    fs.writeFileSync(path.join(project, "database", "titles.txt"), "SUKE01 = Fixture (operator-authored)\n");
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
    const titlesInput = result.run.additional_inputs.find((i) => i.role === "wii-titles-database");
    assert.ok(titlesInput, "Wii titles database is hash-bound as an additional input");
    assert.match(titlesInput.sha256, /^[0-9a-f]{64}$/);
    assert.equal(titlesInput.unchanged, true);
    assert.match(result.limitations.join("; "), /operator-declared/);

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
    // Same-named statics disambiguated by the export script (name@0xADDR,
    // the real PS2Grid __sbprintf shape) are valid; identical ranges are not.
    const disambiguatedMap = path.join(root, "disambiguated-functions.csv");
    fs.writeFileSync(disambiguatedMap, "Name,Start,End,Size\n__sbprintf@0x1000,0x1000,0x1020,32\n__sbprintf@0x1020,0x1020,0x1040,32\n");
    assert.equal(ps2Adapter.inspectPs2GhidraMap(disambiguatedMap, elfPath).valid, true);
    const duplicateRangeMap = path.join(root, "duplicate-range.csv");
    fs.writeFileSync(duplicateRangeMap, "Name,Start,End,Size\nfirst@0x1000,0x1000,0x1020,32\nsecond@0x1000,0x1000,0x1020,32\n");
    assert.match(ps2Adapter.inspectPs2GhidraMap(duplicateRangeMap, elfPath).errors.join("; "), /duplicate range|overlap/i);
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
      // Upstream ps2_analyzer writes ghidra_output = "" for the absent
      // optional map; the adapter must treat that as absent, not invalid.
      fs.writeFileSync(output, "[general]\\ninput = " + JSON.stringify(input) + "\\noutput = " + JSON.stringify(path.join(process.cwd(), "generated-by-analyzer")) + "\\nghidra_output = \\"\\"\\n");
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

test("v3.12.0 DolRecomp REL batch, RPX, and Wii title-database fallback gate", async () => {
  const adapter = await import("../lib/adapters/dolrecomp.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-dol-rel-"));
  try {
    const project = path.join(root, "project");
    fs.mkdirSync(project);
    const makeRel = (file, id) => {
      const hdr = Buffer.alloc(0x40);
      hdr.writeUInt32BE(id, 0x00);
      hdr.writeUInt32BE(2, 0x0c);
      hdr.writeUInt32BE(0x40, 0x10);
      hdr.writeUInt32BE(2, 0x1c);
      hdr.writeUInt32BE(0x100, 0x20);
      const sec = Buffer.alloc(16);
      sec.writeUInt32BE(0x51, 8);
      sec.writeUInt32BE(0x10, 12);
      const code = Buffer.alloc(16);
      code.writeUInt32BE(0x4e800020, 0);
      fs.writeFileSync(file, Buffer.concat([hdr, sec, code]));
    };
    const relDir = path.join(root, "rels");
    fs.mkdirSync(relDir);
    makeRel(path.join(relDir, "module_a.rel"), 1);
    makeRel(path.join(relDir, "module_b.rel"), 2);
    assert.equal(adapter.inspectRelInput(relDir).valid, true);
    makeRel(path.join(relDir, "module_dup.rel"), 1);
    assert.match(adapter.inspectRelInput(relDir).errors.join("; "), /duplicate REL module id 1/);
    fs.rmSync(path.join(relDir, "module_dup.rel"));

    // RPX must be ET_RPL big-endian ELF32 PowerPC; plain ET_EXEC is refused.
    const rpx = Buffer.alloc(52);
    rpx.set([0x7f, 0x45, 0x4c, 0x46, 1, 2, 1], 0);
    rpx.writeUInt16BE(2, 16);
    rpx.writeUInt16BE(20, 18);
    const rpxPath = path.join(root, "main.rpx");
    fs.writeFileSync(rpxPath, rpx);
    assert.match(adapter.inspectRpxFile(rpxPath).errors.join("; "), /ET_RPL/);
    rpx.writeUInt16BE(0xfe01, 16);
    fs.writeFileSync(rpxPath, rpx);
    assert.equal(adapter.inspectRpxFile(rpxPath).valid, true);

    const fake = installFakeTool(path.join(root, "bin"), "dolrecomp", `
      import fs from "node:fs";
      import path from "node:path";
      const args = process.argv.slice(2);
      const output = args[args.length - 1];
      const title = args.find((a) => /^[A-Z0-9]{6}$/.test(a));
      if (process.env.FAKE_DOL_FALLBACK === "1" || !title) {
        // GameCube/titleless layout (also the title-database fallback shape)
        const rels = args.some((a) => a.endsWith("rels"));
        if (rels) {
          for (const stem of ["module_a_1", "module_b_2"]) {
            const dir = path.join(output, "generated", "rels", stem);
            fs.mkdirSync(path.join(dir, "chunks"), { recursive: true });
            fs.writeFileSync(path.join(dir, "generated.c"), "void m(void) {}\\\\n");
            fs.writeFileSync(path.join(dir, "generated.h"), "#pragma once\\\\n");
          }
        } else {
          fs.mkdirSync(path.join(output, "generated", "chunks"), { recursive: true });
          fs.writeFileSync(path.join(output, "generated", "generated.c"), "void guest_entry(void) {}\\\\n");
          fs.writeFileSync(path.join(output, "generated", "generated.h"), "#pragma once\\\\n");
        }
      } else {
        const dir = path.join(output, title + "_generated", "rels", "module_a_1");
        fs.mkdirSync(path.join(dir, "chunks"), { recursive: true });
        fs.writeFileSync(path.join(dir, "generated.c"), "void m(void) {}\\\\n");
        fs.writeFileSync(path.join(dir, "generated.h"), "#pragma once\\\\n");
      }
      console.log(JSON.stringify(args));
    `);

    let res = runCli(["tools", "run", "--tool", "dolrecomp", "--capability", "gamecube-rel-codegen",
      "--input", relDir, "--output", path.join(project, "rel-gc"), "--executable", fake, "--project", project, "--json"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.equal(JSON.parse(res.stdout).ok, true);

    res = runCli(["tools", "run", "--tool", "dolrecomp", "--capability", "wiiu-rpx-codegen",
      "--input", rpxPath, "--output", path.join(project, "rpx-out"), "--executable", fake, "--project", project, "--json"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.ok(JSON.parse(res.stdout).run.argv.includes("espresso"));

    // Sabotage: Wii run that silently fell back to GameCube layout must fail,
    // even though the tool exited 0 and produced valid C.
    const fallbackFake = installFakeTool(path.join(root, "bin-fallback"), "dolrecomp", `
      import fs from "node:fs";
      import path from "node:path";
      const args = process.argv.slice(2);
      const output = args[args.length - 1];
      for (const stem of ["module_a_1", "module_b_2"]) {
        const dir = path.join(output, "generated", "rels", stem);
        fs.mkdirSync(path.join(dir, "chunks"), { recursive: true });
        fs.writeFileSync(path.join(dir, "generated.c"), "void m(void) {}\\n");
        fs.writeFileSync(path.join(dir, "generated.h"), "#pragma once\\n");
      }
      console.error("database/titles.txt is missing; using GameCube mode.");
    `);
    fs.mkdirSync(path.join(project, "database"), { recursive: true });
    fs.writeFileSync(path.join(project, "database", "titles.txt"), "SYNTH1 = Fixture (operator-authored)\n");
    const fallback = adapter.runDolRecomp({
      capability: "wii-rel-codegen", inputPath: relDir,
      outputPath: path.join(project, "rel-wii-fallback"), titleId: "SYNTH1",
      executable: fallbackFake, projectDir: project,
    });
    assert.equal(fallback.ok, false);
    assert.match(fallback.reasons.join("; "), /SYNTH1_generated.*not found|fell back/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.12.0 XenonRecomp analyse/codegen contracts close upstream exit-0 traps", async () => {
  const adapter = await import("../lib/adapters/xenonrecomp.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-xenon-"));
  try {
    const project = path.join(root, "project");
    fs.mkdirSync(project);
    const xexPath = path.join(root, "game.xex");
    const xex = Buffer.alloc(64);
    xex.write("XEX2", 0, "ascii");
    fs.writeFileSync(xexPath, xex);
    assert.equal(adapter.inspectXexFile(xexPath).valid, true);
    fs.writeFileSync(path.join(root, "bad.xex"), Buffer.alloc(64));
    assert.match(adapter.inspectXexFile(path.join(root, "bad.xex")).errors.join("; "), /XEX2/);

    const fakeAnalyse = installFakeTool(path.join(root, "bin"), "XenonAnalyse", `
      import fs from "node:fs";
      const args = process.argv.slice(2);
      if (process.env.FAKE_XENON_USAGE === "1") { console.log("Usage: XenonAnalyse <input> <output>"); process.exit(0); }
      fs.writeFileSync(args[1], "# Generated by XenonAnalyse\\n[[switch]]\\nbase = 0x82001000\\nr = 11\\ndefault = 0x82001040\\nlabels = [\\n    0x82001000,\\n    0x82001010,\\n]\\n");
    `);
    let res = runCli(["tools", "run", "--tool", "xenonrecomp", "--capability", "xbox360-jump-table-analyse",
      "--input", xexPath, "--output", path.join(project, "switch.toml"), "--executable", fakeAnalyse, "--project", project, "--json"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.equal(JSON.parse(res.stdout).output_inventory.table_count, 1);

    // Sabotage: usage text + exit 0 with no output file must fail.
    const usageFake = installFakeTool(path.join(root, "bin-usage"), "XenonAnalyse", `
      console.log("Usage: XenonAnalyse <input> <output>");
      process.exit(0);
    `);
    const usage = adapter.runXenonAnalyse({
      inputPath: xexPath, outputPath: path.join(project, "switch-usage.toml"),
      executable: usageFake, projectDir: project,
    });
    assert.equal(usage.ok, false);
    assert.match(usage.reasons.join("; "), /does not exist/);

    // Codegen config: relative paths, eight addresses, empty out dir.
    const work = path.join(root, "work");
    fs.mkdirSync(path.join(work, "out"), { recursive: true });
    fs.copyFileSync(xexPath, path.join(work, "game.xex"));
    const addresses = adapter.XENON_REQUIRED_ADDRESSES
      .map((key, i) => `${key} = 0x8200${(0x1000 + i * 0x10).toString(16)}`).join("\n");
    const configPath = path.join(work, "config.toml");
    fs.writeFileSync(configPath, `[main]\nfile_path = "game.xex"\nout_directory_path = "out"\n${addresses}\n`);
    assert.equal(adapter.inspectXenonConfig(configPath).valid, true);

    const missingAddr = path.join(work, "missing.toml");
    fs.writeFileSync(missingAddr, `[main]\nfile_path = "game.xex"\nout_directory_path = "out"\n`);
    assert.match(adapter.inspectXenonConfig(missingAddr).errors.join("; "), /restgprlr_14_address/);

    const absolute = path.join(work, "absolute.toml");
    fs.writeFileSync(absolute, `[main]\nfile_path = ${JSON.stringify(path.join(work, "game.xex"))}\nout_directory_path = "out"\n${addresses}\n`);
    assert.match(adapter.inspectXenonConfig(absolute).errors.join("; "), /must be relative/);

    const patched = path.join(work, "patched.toml");
    fs.writeFileSync(patched, `[main]\nfile_path = "game.xex"\npatched_file_path = "patched.xex"\nout_directory_path = "out"\n${addresses}\n`);
    assert.match(adapter.inspectXenonConfig(patched).errors.join("; "), /patched_file_path is refused/);

    const contextPath = path.join(root, "ppc_context.h");
    fs.writeFileSync(contextPath, "#pragma once\nstruct PPCContext {};\n");
    const fakeRecomp = installFakeTool(path.join(root, "bin2"), "XenonRecomp", `
      import fs from "node:fs";
      import path from "node:path";
      const out = path.join(path.dirname(process.argv[2]), "out");
      for (const name of ["ppc_config.h", "ppc_context.h", "ppc_recomp_shared.h", "ppc_func_mapping.cpp", "ppc_recomp.0.cpp"]) {
        fs.writeFileSync(path.join(out, name), "// generated\\\\n");
      }
    `);
    res = runCli(["tools", "run", "--tool", "xenonrecomp", "--capability", "xbox360-static-recomp-codegen",
      "--input", configPath, "--context", contextPath, "--executable", fakeRecomp, "--project", project, "--json"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const recomp = JSON.parse(res.stdout);
    assert.equal(recomp.ok, true);
    assert.equal(recomp.output_inventory.recomp_unit_count, 1);
    assert.ok(recomp.run.additional_inputs.some((i) => i.role === "xex"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.12.0 Ghidra headless export validates CSV, JDK probe, and stale-output refusal", async () => {
  const adapter = await import("../lib/adapters/ghidra.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-ghidra-"));
  try {
    const project = path.join(root, "project");
    fs.mkdirSync(project);
    const binaryPath = path.join(root, "game.bin");
    fs.writeFileSync(binaryPath, Buffer.alloc(256, 0x60));

    // CSV contract: exact header, End-Start=Size, overlap, empty analysis.
    const csvPath = path.join(root, "functions.csv");
    fs.writeFileSync(csvPath, "Name,Start,End,Size\nFUN_80003000,0x80003000,0x80003040,64\nFUN_80003040,0x80003040,0x80003050,16\n");
    assert.equal(adapter.inspectGhidraExportCsv(csvPath).valid, true);
    fs.writeFileSync(csvPath, "Name,Start,End,Size\nFUN_a,0x1000,0x1040,32\n");
    assert.match(adapter.inspectGhidraExportCsv(csvPath).errors.join("; "), /Size must equal/);
    fs.writeFileSync(csvPath, "Name,Start,End,Size\n");
    assert.match(adapter.inspectGhidraExportCsv(csvPath).errors.join("; "), /at least one function/);
    fs.writeFileSync(csvPath, "Name,Start,End,Size\n__sbprintf@0x1000,0x1000,0x1020,32\n__sbprintf@0x1020,0x1020,0x1040,32\n");
    assert.equal(adapter.inspectGhidraExportCsv(csvPath).valid, true, "disambiguated duplicate statics are valid");
    fs.writeFileSync(csvPath, "Name,Start,End,Size\n__sbprintf,0x1000,0x1020,32\n__sbprintf,0x1020,0x1040,32\n");
    assert.match(adapter.inspectGhidraExportCsv(csvPath).errors.join("; "), /duplicate function name/);
    assert.match(adapter.GHIDRA_EXPORT_SCRIPT, /getFunctions\(true\)/);
    assert.match(adapter.GHIDRA_EXPORT_SCRIPT, /nameCounts/, "export script disambiguates duplicate names deterministically");
    assert.doesNotMatch(adapter.GHIDRA_EXPORT_SCRIPT, /ask(File|Choice|String)/);

    const fakeJava = installFakeTool(path.join(root, "bin"), "java", `
      console.error('openjdk version "25.0.1" 2026-01-01');
    `);
    const fakeHeadless = installFakeTool(path.join(root, "bin"), "analyzeHeadless", `
      import fs from "node:fs";
      const args = process.argv.slice(2);
      const scriptIdx = args.indexOf("-postScript");
      const output = args[scriptIdx + 2];
      if (!args.includes("-deleteProject")) { console.error("missing -deleteProject"); process.exit(1); }
      // Real analyzeHeadless aborts when the project parent dir is missing.
      if (!fs.existsSync(args[0]) || !fs.statSync(args[0]).isDirectory()) { console.error("Directory not found: " + args[0]); process.exit(1); }
      fs.writeFileSync(args[scriptIdx + 3], "portify-export-complete\\n");
      fs.writeFileSync(output, "Name,Start,End,Size\\nFUN_80003000,0x80003000,0x80003040,64\\n");
      console.log("headless done");
    `);
    // Probe honors the caller's PATH: fake java visible only when PATH says so.
    const probeEnv = { PATH: path.join(root, "bin"), PATHEXT: process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD", SystemRoot: process.env.SystemRoot };
    assert.equal(adapter.probeJava(probeEnv).major, 25);
    assert.equal(adapter.probeJava({ ...probeEnv, PATH: path.join(root, "empty-bin") }).found, false);
    const env = { ...process.env, PORTIFY_JAVA_EXECUTABLE: fakeJava };
    const result = adapter.runGhidraHeadlessExport({
      inputPath: binaryPath, outputPath: path.join(project, "export.csv"),
      executable: fakeHeadless, projectDir: project, env,
    });
    assert.equal(result.ok, true, (result.reasons || []).join("; "));
    assert.equal(result.java.major, 25);
    assert.equal(result.output_inventory.function_count, 1);
    assert.ok(result.run.argv.includes("-deleteProject"));
    assert.ok(result.run.additional_inputs.some((i) => i.role === "export-script"));

    // Stale CSV refusal and missing-JDK refusal.
    const stale = adapter.runGhidraHeadlessExport({
      inputPath: binaryPath, outputPath: path.join(project, "export.csv"),
      executable: fakeHeadless, projectDir: project, env,
    });
    assert.equal(stale.ok, false);
    assert.match(stale.reasons.join("; "), /already exists/);
    const noJava = adapter.runGhidraHeadlessExport({
      inputPath: binaryPath, outputPath: path.join(project, "export2.csv"),
      executable: fakeHeadless, projectDir: project,
      env: { PATH: path.join(root, "empty-bin") },
    });
    assert.equal(noJava.ok, false);
    assert.match(noJava.reasons.join("; "), /no Java runtime/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.12.0 audit regressions: trust ceiling, false-PASS outputs, and maturity enforcement hold downstream", async () => {
  const ev = await import("../lib/evidence.mjs");
  const xenon = await import("../lib/adapters/xenonrecomp.mjs");
  const dol = await import("../lib/adapters/dolrecomp.mjs");
  const paths = await import("../lib/paths.mjs");
  const runtime = await import("../lib/runtime.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-audit-regressions-"));
  try {
    const project = path.join(root, "project");
    fs.mkdirSync(project);

    // B1: a T1-capped, output-contract-failed run cannot be promoted to T2
    // by wrapping it in an evidence bundle.
    const { artifact, bundle } = evidenceFixture(root);
    const subjectSha = sha256Hex(fs.readFileSync(artifact));
    const fakeRun = {
      schema_version: "1.0", run_id: "a".repeat(64), tool_id: bundle.producer.tool_id,
      tool_version: bundle.producer.tool_version, capability: "xbox360-static-recomp-codegen",
      argv: [], executable: { name: "XenonRecomp", sha256: "b".repeat(64) },
      input: { name: path.basename(artifact), kind: "file", sha256: subjectSha, size_bytes: fs.statSync(artifact).size, unchanged: true },
      additional_inputs: [], output_artifacts: [],
      output_inventory: { schema_version: "1.0", profile_id: "xenonrecomp-output", valid: false, file_count: 0, source_file_count: 0, header_file_count: 0, total_bytes: 0, inventory_sha256: "c".repeat(64), semantic_validation: null, errors: ["missing ppc_recomp.0.cpp"], limitations: [] },
      limitations: [], exit_code: 0, signal: null,
      stdout: { sha256: "d".repeat(64), bytes: 0, preview: "", truncated: false },
      stderr: { sha256: "d".repeat(64), bytes: 0, preview: "", truncated: false },
      started_at: new Date().toISOString(), duration_ms: 1, trust_level: "T1",
      bundle_id: null, catalog_identity: null,
      failure: { kind: "output_contract", message: "missing ppc_recomp.0.cpp" },
      signature: { status: "unsigned" },
    };
    const assessed = ev.assessEvidenceBundle(
      { ...bundle, tool_run_ref: fakeRun.run_id },
      { artifactPath: artifact, projectDir: project, toolRun: fakeRun },
    );
    assert.notEqual(assessed.trust_level, "T2", "failed T1 run must not promote to T2");

    // B2: REA without --input is a usage error, never generic-runner T2.
    let res = runCli(["tools", "run", "--tool", "rea", "--capability", "artifact-inventory", "--json"]);
    assert.equal(res.status, 1);
    assert.match(res.stdout, /require --input/);
    // Unknown flags are refused instead of silently ignored.
    res = runCli(["tools", "list", "--require-signedd", "--json"]);
    assert.equal(res.status, 2);
    assert.match(res.stderr, /unknown flag/);

    // B3: garbage switch table is not a zero-table result; header-only is.
    const garbage = path.join(root, "garbage.toml");
    fs.writeFileSync(garbage, "hello garbage\n");
    assert.equal(xenon.inspectSwitchTable(garbage).valid, false);
    fs.writeFileSync(garbage, "# Generated by XenonAnalyse\n");
    assert.equal(xenon.inspectSwitchTable(garbage).valid, true);
    // Quoted patched_file_path key cannot bypass the refusal.
    const work = path.join(root, "xenon-work");
    fs.mkdirSync(path.join(work, "out"), { recursive: true });
    const xex = Buffer.alloc(64); xex.write("XEX2", 0, "ascii");
    fs.writeFileSync(path.join(work, "game.xex"), xex);
    const addresses = xenon.XENON_REQUIRED_ADDRESSES.map((k, i) => `${k} = 0x8200${(0x1000 + i * 0x10).toString(16)}`).join("\n");
    const quoted = path.join(work, "quoted.toml");
    fs.writeFileSync(quoted, `[main]\nfile_path = "game.xex"\n"patched_file_path" = "patched.xex"\nout_directory_path = "out"\n${addresses}\n`);
    assert.match(xenon.inspectXenonConfig(quoted).errors.join("; "), /patched_file_path is refused/);

    // B4: empty generated C/header fails; Wii prefix with only junk fails.
    const emptyOut = path.join(root, "empty-out");
    fs.mkdirSync(path.join(emptyOut, "SUKE01_generated"), { recursive: true });
    fs.writeFileSync(path.join(emptyOut, "SUKE01_generated", "generated.c"), "");
    fs.writeFileSync(path.join(emptyOut, "SUKE01_generated", "generated.h"), "");
    assert.equal(dol.inspectDolRecompOutput(emptyOut).valid, false);

    // B5: maturity enforcement applies to every registry shape.
    assert.ok(paths.validateMaturityClaims([{ id: "x", maturity: "stable" }], "platform").length > 0);
    assert.ok(paths.validateMaturityClaims([{ id: "x", maturity: "proven" }], "runtime").length > 0);
    assert.ok(paths.validateMaturityClaims([{ id: "x", integration: "pilot-verified" }], "engine profile").length > 0);
    assert.deepEqual(paths.validateMaturityClaims([{ id: "x", maturity: "experimental", integration: "runnable" }], "platform"), []);

    // Engine profile: 'latest' is not an exact version; no editor = incomplete.
    const repoRoot = path.resolve(__dirname, "..");
    const latest = runtime.resolveEngineProfile(repoRoot, {
      engine: "unreal-5", artifact: "source-project", version: "latest",
      editorPath: process.execPath,
    });
    assert.equal(latest.verdict, "incomplete");
    const noEditor = runtime.resolveEngineProfile(repoRoot, {
      engine: "unreal-5", artifact: "source-project", version: "5.4.4", env: {},
    });
    assert.equal(noEditor.verdict, "incomplete");
    const badTarget = runtime.resolveEngineProfile(repoRoot, {
      engine: "unreal-5", artifact: "source-project", version: "5.4.4", targetPlatform: "banana",
    });
    assert.equal(badTarget.verdict, "invalid_target");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.12.1 pilot ledger: L2 references gate pilot-verified claims per capability", async () => {
  const pilot = await import("../lib/pilot-evidence.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-pilot-ledger-"));
  try {
    fs.mkdirSync(path.join(root, "metrics"), { recursive: true });
    const measured = {
      capability: "gamecube-static-recomp-codegen",
      status: "MEASURED",
      level: "L2",
      run_id: "a".repeat(64),
      input_sha256: "b".repeat(64),
      tool_executable_sha256: "c".repeat(64),
      input_provenance: "open-source homebrew fixture record",
      tool_provenance: "built from pinned commit",
      verdict: "pass",
      limitations: ["codegen only"],
    };
    const ledger = {
      schema_version: "1.0",
      release: "3.12.1",
      capabilities: [
        measured,
        { capability: "wii-static-recomp-codegen", status: "UNMEASURED", level: "L0", limitations: ["layout unmeasured"] },
        { capability: "xbox360-static-recomp-codegen", status: "BLOCKED_PROVEN", level: "L0", blocker: "no lawful XEX", blocker_evidence: ["search record"], limitations: [] },
      ],
    };
    fs.writeFileSync(path.join(root, "metrics", "pilot-3.12.1.json"), JSON.stringify(ledger));
    assert.deepEqual(pilot.validatePilotLedger(ledger), []);
    assert.deepEqual(
      pilot.validatePilotEvidenceRef("metrics/pilot-3.12.1.json#gamecube-static-recomp-codegen", { root }),
      [],
    );
    assert.match(
      pilot.validatePilotEvidenceRef("metrics/pilot-3.12.1.json#wii-static-recomp-codegen", { root }).join("; "),
      /UNMEASURED/,
    );
    assert.match(
      pilot.validatePilotEvidenceRef("metrics/pilot-3.12.1.json#xbox360-static-recomp-codegen", { root }).join("; "),
      /BLOCKED_PROVEN/,
    );
    // One measured capability cannot raise a two-capability platform.
    const errors = pilot.validateRegistryPilotEvidence(
      [{
        id: "gc_wii",
        maturity: "experimental",
        integration: "pilot-verified",
        capabilities: ["gamecube-static-recomp-codegen", "wii-static-recomp-codegen"],
        pilot_evidence: ["metrics/pilot-3.12.1.json#gamecube-static-recomp-codegen"],
      }],
      { root, kind: "platform" },
    );
    assert.match(errors.join("; "), /does not cover capability wii-static-recomp-codegen/);
    // Synthetic L1 evidence is recorded honestly but cannot satisfy L2.
    ledger.capabilities[0] = { ...measured, level: "L1" };
    fs.writeFileSync(path.join(root, "metrics", "pilot-3.12.1.json"), JSON.stringify(ledger));
    assert.match(
      pilot.validatePilotEvidenceRef("metrics/pilot-3.12.1.json#gamecube-static-recomp-codegen", { root }).join("; "),
      /below required L2/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.12.1 recomp chain: downstream level is computed, stale and overclaimed stages fail", async () => {
  const chainLib = await import("../lib/recomp-chain.mjs");
  const runId = "a".repeat(64);
  const inventory = "b".repeat(64);
  const toolRun = {
    run_id: runId,
    trust_level: "T1",
    failure: null,
    input: { sha256: "c".repeat(64) },
    output_inventory: { valid: true, inventory_sha256: inventory },
  };
  const chain = {
    schema_version: "1.0",
    kind: "recomp-chain-evidence",
    capability: "ps2-static-recomp-codegen",
    platform: "ps2",
    codegen_ref: {
      run_id: runId,
      tool_id: "ps2recomp",
      input_sha256: "c".repeat(64),
      output_inventory_sha256: inventory,
      trust_level: "T1",
    },
    runtime: {
      name: "ps2xRuntime",
      commit: "d21b8ac6cdb50e76e9f5417619cc07d5b4b4dac9",
      dependencies: [{ name: "raylib", requested: "5.5", resolved_commit: "d".repeat(40) }],
      hybrid: { emulator_fallback: false, interpreted_components: [], hle_components: ["GS/VU stubs"] },
    },
    host: { class: "host", os: "linux", arch: "x86_64" },
    stages: {
      L3_host_build: {
        status: "measured",
        label: "host-build-with-stubs",
        generated_inventory_sha256: inventory,
        executable: { name: "ps2EntryRunner", sha256: "e".repeat(64), size_bytes: 123 },
        stub_count: 2,
        unresolved_symbol_count: 0,
        limitations: ["GS/VU stubs"],
      },
      L4_boot: {
        status: "measured",
        kind: "smoke",
        milestone: "guest entry + homebrew marker log",
        milestone_declared_before_run: true,
        runs: 3,
        runs_reached: 3,
        exit_classification: "clean",
        log_sha256: "f".repeat(64),
      },
      L5_parity: { status: "unmeasured" },
      L6_perf: { status: "unmeasured" },
    },
    limitations: ["smoke only"],
    unknowns: ["visual parity"],
  };
  assert.deepEqual(chainLib.validateRecompChain(chain, { toolRun }), {
    valid: true,
    errors: [],
    level: "L4-smoke",
  });

  const stale = structuredClone(chain);
  stale.stages.L3_host_build.generated_inventory_sha256 = "0".repeat(64);
  assert.match(chainLib.validateRecompChain(stale, { toolRun }).errors.join("; "), /stale/);

  const hiddenStubs = structuredClone(chain);
  hiddenStubs.stages.L3_host_build.label = "host-build";
  assert.match(chainLib.validateRecompChain(hiddenStubs, { toolRun }).errors.join("; "), /host-build-with-stubs/);

  const perfOverclaim = structuredClone(chain);
  perfOverclaim.stages.L6_perf = {
    status: "measured",
    workload: "homebrew loop",
    samples: 600,
    frame_p50_ms: 8,
    frame_p95_ms: 12,
    frame_p99_ms: 20,
    claims_android_perf: true,
  };
  assert.match(chainLib.validateRecompChain(perfOverclaim, { toolRun }).errors.join("; "), /cannot claim Android PERF/);

  const t0 = structuredClone(toolRun);
  t0.trust_level = "T0";
  assert.match(chainLib.validateRecompChain(chain, { toolRun: t0 }).errors.join("; "), /not chainable/);
});

test("v3.12.1 audit regressions: pilot enforcement lives in registry validation, not only selftest", async () => {
  const pilot = await import("../lib/pilot-evidence.mjs");
  const chainLib = await import("../lib/recomp-chain.mjs");
  const toolRegistry = await import("../lib/tool-registry.mjs");
  const paths = await import("../lib/paths.mjs");
  const root = path.resolve(__dirname, "..");

  // Free-form / malformed pilot_evidence is rejected by the shared shape
  // check every registry validator uses.
  assert.equal(pilot.hasPilotEvidenceRefs("trust me"), false);
  assert.equal(pilot.hasPilotEvidenceRefs([{}]), false);
  assert.equal(pilot.hasPilotEvidenceRefs([]), false);
  assert.equal(pilot.hasPilotEvidenceRefs(["metrics/pilot-3.12.1.json#gamecube-static-recomp-codegen"]), true);
  assert.ok(paths.validateMaturityClaims(
    [{ id: "x", maturity: "stable", pilot_evidence: [{}] }], "tool").length > 0);
  assert.ok(paths.validateMaturityClaims(
    [{ id: "x", integration: "pilot-verified", pilot_evidence: "trust me" }], "platform").length > 0);

  // Runtime registry validation resolves refs against the ledger: a ref to
  // a capability record that does not exist is a registry error, and
  // beta/stable cannot ride on an L2 codegen record.
  const registry = toolRegistry.loadToolRegistry(root);
  assert.deepEqual(toolRegistry.validateToolRegistry(registry), []);
  const drifted = structuredClone(registry);
  drifted.tools.find((t) => t.id === "dolrecomp").pilot_evidence = ["metrics/pilot-3.12.1.json#no-such-capability"];
  assert.ok(toolRegistry.validateToolRegistry(drifted).some((e) => /pilot_evidence/.test(e)));
  assert.ok(pilot.validateRegistryPilotEvidence(
    [{ id: "x", maturity: "stable", capabilities: ["gamecube-static-recomp-codegen"],
       pilot_evidence: ["metrics/pilot-3.12.1.json#gamecube-static-recomp-codegen"] }],
    { root, kind: "tool" }).some((e) => /below required L4/.test(e)));
  assert.ok(pilot.validateRegistryPilotEvidence(
    [{ id: "x", maturity: "beta", capabilities: ["gamecube-static-recomp-codegen"],
       pilot_evidence: ["metrics/pilot-3.12.1.json#gamecube-static-recomp-codegen"] }],
    { root, kind: "tool" }).some((e) => /below required L3/.test(e)));

  // Runtime slice claims in the ledger are validated, not free-form.
  assert.ok(pilot.validatePilotLedger({
    schema_version: "1.0", release: "3.12.1", capabilities: [],
    runtime_evidence: [{ slice: "perf", status: "MEASURED", level: "L6", limitations: ["fabricated"] }],
  }).length > 0);
  assert.ok(pilot.validatePilotLedger({
    schema_version: "1.0", release: "3.12.1", capabilities: [],
    runtime_evidence: [{ slice: "runtime-boot", status: "MEASURED", level: "L4", milestone: "x",
      runs: 3, runs_reached: 1, log_sha256: "a".repeat(64), exit_classification: "clean",
      limitations: ["partial"] }],
  }).some((e) => /every run/.test(e)));

  // Chain: stubs cannot hide behind a count mismatch, trust cannot be
  // raised by the reference, and an unverified skeleton computes no level.
  const runId = "a".repeat(64);
  const inventory = "b".repeat(64);
  const toolRun = {
    run_id: runId, tool_id: "ps2recomp", capability: "ps2-static-recomp-codegen",
    trust_level: "T1", failure: null, input: { sha256: "c".repeat(64) },
    output_inventory: { valid: true, inventory_sha256: inventory },
  };
  const chain = {
    schema_version: "1.0", kind: "recomp-chain-evidence",
    capability: "ps2-static-recomp-codegen", platform: "ps2",
    codegen_ref: { run_id: runId, tool_id: "ps2recomp", input_sha256: "c".repeat(64),
      output_inventory_sha256: inventory, trust_level: "T1" },
    runtime: { name: "ps2xRuntime", commit: "d21b8ac6", dependencies: [], hybrid: { emulator_fallback: false } },
    host: { class: "host" },
    stages: {
      L3_host_build: { status: "measured", label: "host-build", generated_inventory_sha256: inventory,
        executable: { name: "runner", sha256: "e".repeat(64) }, stub_count: 0,
        unresolved_symbol_count: 0, stubs: Array.from({ length: 117 }, (_, i) => ({ name: `stub_${i}` })) },
      L4_boot: { status: "unmeasured" }, L5_parity: { status: "unmeasured" }, L6_perf: { status: "unmeasured" },
    },
    limitations: ["x"], unknowns: [],
  };
  assert.match(chainLib.validateRecompChain(chain, { toolRun }).errors.join("; "), /stub inventory lists 117/);
  const trustRaised = structuredClone(chain);
  trustRaised.stages.L3_host_build = { status: "unmeasured" };
  trustRaised.codegen_ref.trust_level = "T2";
  assert.match(chainLib.validateRecompChain(trustRaised, { toolRun }).errors.join("; "), /cannot raise trust/);
  const skeleton = structuredClone(chain);
  skeleton.stages.L3_host_build = { status: "unmeasured" };
  assert.equal(chainLib.validateRecompChain(skeleton).level, "unverified");
  const nested = structuredClone(skeleton);
  nested.stages.L4_boot = { status: "unmeasured", playable_ok: true };
  assert.match(chainLib.validateRecompChain(nested, { toolRun }).errors.join("; "), /must not carry stages\.L4_boot\.playable_ok/);
});
