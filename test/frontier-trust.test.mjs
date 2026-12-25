/** frontier-trust: path registry, frontier ledger/governor, oracle/sandbox/verifier, memory/promote/bench, dogfood.
 * Split verbatim from test/portify.test.mjs in v3.11.1 Phase C. */
import test from "node:test";
import { assert, fs, path, os, spawnSync, policyHash, __dirname, CLI, runCli } from "./helpers.mjs";

test("v3.1.0 phase 1: path registry is the single source of truth (13 families + pivot-delta modifier)", async () => {
  const { loadPathRegistry, validatePathRegistry, checkPathConsistency, familyIds, modifierIds, pathIds } =
    await import("../lib/paths.mjs");
  const { VALID_PATHS } = await import("../lib/schema.mjs");
  const root = path.resolve(__dirname, "..");
  const registry = loadPathRegistry(root);
  assert.deepEqual(validatePathRegistry(registry), []);
  assert.equal(familyIds(registry).length, 13);
  assert.deepEqual(modifierIds(registry), ["pivot-delta"]);
  assert.deepEqual(VALID_PATHS, pathIds(registry));
  assert.deepEqual(checkPathConsistency(root, registry), []);
  for (const id of ["compat-layer", "managed-vm-relocation", "oracle-guided-reimpl", "guest-os-virtualization", "remote-stream"]) {
    assert.ok(VALID_PATHS.includes(id), `missing new path family ${id}`);
  }
});

test("v3.12.0 sabotage: maturity is Portify evidence; beta/stable/pilot-verified need a recorded pilot", async () => {
  const { loadPathRegistry, validatePathRegistry } = await import("../lib/paths.mjs");
  const root = path.resolve(__dirname, "..");
  const registry = loadPathRegistry(root);
  assert.deepEqual(validatePathRegistry(registry), []);
  for (const entry of registry.paths) {
    assert.ok(!["proven", "production", "beta", "stable"].includes(entry.maturity),
      `${entry.id} maturity ${entry.maturity} claims evidence Portify does not have recorded`);
    assert.ok(entry.integration && entry.maturity_basis, `${entry.id} carries integration + maturity_basis`);
    assert.notEqual(entry.integration, "pilot-verified", `${entry.id} is not pilot-verified without pilot_evidence`);
  }
  const recomp = JSON.parse(fs.readFileSync(path.join(root, "patterns", "recomp-ecosystem.json"), "utf8"));
  for (const platform of recomp.platforms) {
    assert.ok(!["proven", "production", "beta", "stable"].includes(platform.maturity),
      `${platform.id} maturity ${platform.maturity} claims evidence Portify does not have recorded`);
    if (platform.integration === "runnable") {
      assert.ok(["n64", "gc_wii", "wii_u", "ps2", "xbox360"].includes(platform.id), `${platform.id} runnable without a wired adapter`);
    }
  }
  // Sabotage: raising a label without pilot evidence is a registry error.
  const raised = structuredClone(registry);
  raised.paths[0].maturity = "stable";
  assert.ok(validatePathRegistry(raised).some((e) => e.includes("pilot_evidence")),
    "stable without pilot_evidence must be rejected");
  const legacy = structuredClone(registry);
  legacy.paths[0].maturity = "proven";
  assert.ok(validatePathRegistry(legacy).length > 0, "legacy proven label must be rejected");
  const fakePilot = structuredClone(registry);
  fakePilot.paths[0].integration = "pilot-verified";
  assert.ok(validatePathRegistry(fakePilot).some((e) => e.includes("pilot_evidence")),
    "pilot-verified without pilot_evidence must be rejected");
});

test("v3.1.0 phase 1: portify paths list and init accept new path families", () => {
  const list = runCli(["paths", "list"]);
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /13 path families \+ 1 modifier/);
  assert.match(list.stdout, /compat-layer/);
  assert.match(list.stdout, /oracle-guided-reimpl/);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-paths-"));
  const proj = path.join(root, "ports", "compatgame");
  const res = runCli(["init", "--dir", proj, "--id", "compatgame", "--from", "windows-x64", "--to", "android-arm64", "--path", "compat-layer", "--mode", "decoupled-shell", "--localization", "not-applicable", "--loc-reason", "Synthetic test fixture; no translation in scope"]);
  assert.equal(res.status, 0, res.stderr);
  const plan = JSON.parse(fs.readFileSync(path.join(proj, "port-plan.json"), "utf8"));
  assert.equal(plan.selected_path, "compat-layer");
  const validate = runCli(["validate", "--project", proj]);
  assert.equal(validate.status, 0, validate.stdout + validate.stderr);
});

test("v3.1.0 phase 2: doctor emits FRONTIER blockers and paths rank lists living routes", async () => {
  const { validateBlockers, deriveFeasibility, normalizeFeasibility } = await import("../lib/frontier.mjs");
  // BLOCKED_PROVEN without proof is rejected; legacy infeasible is read-only.
  assert.ok(validateBlockers([{
    id: "B-001", claim: "x", assumed_because: "y", evidence_level: "assumed",
    resolution_known: false, status: "BLOCKED_PROVEN", signature: "x",
    flipped_assumptions: [], proof: null, budget_ref: "default",
  }]).length > 0);
  assert.deepEqual(normalizeFeasibility("infeasible"), { feasibility: "blocked_proven", proof: "legacy", legacy: true });
  assert.equal(deriveFeasibility([], {}), "feasible");

  // binary_only + engine-rebuild (needs source) has no known route as planned.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-frontier-"));
  try {
    const proj = path.join(root, "ports", "frontiergame");
    const init = runCli(["init", "--dir", proj, "--id", "frontiergame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]);
    assert.equal(init.status, 0, init.stderr);
    const profilePath = path.join(proj, "port-profile.json");
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    profile.game.code_origin = "binary_only";
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2) + "\n", "utf8");
    const res = runCli(["doctor", "--project", proj]);
    assert.equal(res.status, 1, res.stdout);
    const receipt = JSON.parse(fs.readFileSync(path.join(proj, "receipts", "gate-doctor.json"), "utf8"));
    assert.notEqual(receipt.feasibility, "infeasible");
    const blocker = receipt.blockers.find((b) => b.signature === "path-code-origin-mismatch");
    assert.equal(blocker.status, "FRONTIER");
    assert.equal(blocker.proof, null);
    assert.ok(receipt.ranked_paths.some((r) => r.alive));
    const rank = runCli(["paths", "rank", "--project", proj, "--json"]);
    assert.equal(rank.status, 0, rank.stderr);
    const parsed = JSON.parse(rank.stdout);
    assert.equal(parsed.ranked_paths.length, 13);
    assert.ok(parsed.ranked_paths[0].alive);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.1.0 phase 3: frontier ledger cycle, governor locks, and dossier", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-frontier-ledger-"));
  try {
    const proj = path.join(root, "ports", "ledgergame");
    assert.equal(runCli(["init", "--dir", proj, "--id", "ledgergame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    const profilePath = path.join(proj, "port-profile.json");
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    profile.game.code_origin = "binary_only";
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2) + "\n", "utf8");
    runCli(["doctor", "--project", proj]);

    assert.equal(runCli(["frontier", "init", "--project", proj]).status, 0);
    assert.equal(fs.existsSync(path.join(proj, "frontier", "budget.json")), true);

    const next = runCli(["frontier", "next", "--project", proj, "--json"]);
    assert.equal(next.status, 0, next.stderr);
    assert.equal(JSON.parse(next.stdout).blocker, "B-001");

    // L3 is locked until the sandbox gate passes.
    const l3 = runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L3", "--hypothesis", "forge tool", "--flips", "A-01", "--predicted", "works", "--oracle", "O-1"]);
    assert.equal(l3.status, 1);
    assert.match(l3.stderr, /locked/);

    // Missing prediction is rejected.
    const noPred = runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L0", "--hypothesis", "probe", "--flips", "A-01", "--oracle", "O-1"]);
    assert.equal(noPred.status, 1);
    assert.match(noPred.stderr, /predicted_outcome/);

    // Plan + resolve a refuted experiment.
    const planned = runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L0", "--hypothesis", "runtime swap loads logic", "--flips", "A-source-required", "--predicted", "boots to menu", "--oracle", "O-boot", "--minutes", "10", "--steps", "5"]);
    assert.equal(planned.status, 0, planned.stderr);
    const resolved = runCli(["frontier", "log", "--project", proj, "--resolve", "1", "--result", "refuted", "--observed", "native code missing", "--lesson", "logic is compiled, not scripted"]);
    assert.equal(resolved.status, 0, resolved.stderr);

    // Repeating the refuted hypothesis without a new fact is rejected.
    const repeat = runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L0", "--hypothesis", "runtime swap loads logic", "--flips", "A-source-required", "--predicted", "boots to menu", "--oracle", "O-boot"]);
    assert.equal(repeat.status, 1);
    assert.match(repeat.stderr, /already refuted/);

    const status = runCli(["frontier", "status", "--project", proj, "--json"]);
    assert.equal(status.status, 0, status.stderr);
    const parsed = JSON.parse(status.stdout);
    assert.equal(parsed.experiments, 2);
    assert.equal(parsed.refuted, 1);
    assert.equal(parsed.budget.L3.locked, true);

    // Tampering with the ledger is detected.
    const ledgerPath = path.join(proj, "frontier", "experiments.jsonl");
    const original = fs.readFileSync(ledgerPath, "utf8");
    fs.writeFileSync(ledgerPath, original.replace("runtime swap loads logic", "edited hypothesis"), "utf8");
    const tampered = runCli(["frontier", "status", "--project", proj]);
    assert.equal(tampered.status, 1);
    assert.match(tampered.stderr, /integrity failure/);
    fs.writeFileSync(ledgerPath, original, "utf8");

    const dossier = runCli(["frontier", "dossier", "--project", proj, "--exhausted"]);
    assert.equal(dossier.status, 0, dossier.stderr);
    const dossierText = fs.readFileSync(path.join(proj, "frontier", "dossier.md"), "utf8");
    assert.match(dossierText, /Frontier Dossier/);
    assert.match(dossierText, /logic is compiled, not scripted/);
    const blockers = JSON.parse(fs.readFileSync(path.join(proj, "frontier", "blockers.json"), "utf8"));
    assert.equal(blockers[0].status, "FRONTIER_EXHAUSTED");
    assert.equal(blockers[0].dossier, "frontier/dossier.md");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.1.0 phase 4: oracle lock/run, confirmed gate, and sandbox audit", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-oracle-cli-"));
  try {
    const proj = path.join(root, "ports", "oraclegame");
    assert.equal(runCli(["init", "--dir", proj, "--id", "oraclegame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    const profilePath = path.join(proj, "port-profile.json");
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    profile.game.code_origin = "binary_only";
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2) + "\n", "utf8");
    runCli(["doctor", "--project", proj]);
    assert.equal(runCli(["frontier", "init", "--project", proj]).status, 0);

    fs.writeFileSync(path.join(proj, "ref-quad.txt"), "PASS\n", "utf8");
    assert.equal(runCli(["oracle", "add", "--project", proj, "--id", "O-quad", "--kind", "file-contains", "--file", "ref-quad.txt", "--pattern", "PASS", "--files", "ref-quad.txt"]).status, 0);
    // Unlocked oracle cannot run.
    assert.equal(runCli(["oracle", "run", "--project", proj, "--id", "O-quad"]).status, 1);
    assert.equal(runCli(["oracle", "lock", "--project", proj, "--id", "O-quad"]).status, 0);

    const planned = runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L1", "--hypothesis", "quad renders", "--flips", "A-01", "--predicted", "quad PASS", "--oracle", "O-quad"]);
    assert.equal(planned.status, 0, planned.stderr);
    // Confirmed without a verdict is rejected.
    const early = runCli(["frontier", "log", "--project", proj, "--resolve", "1", "--result", "confirmed", "--observed", "looks fine"]);
    assert.equal(early.status, 1);
    assert.match(early.stderr, /oracle/);
    // Run the locked oracle, then confirmation succeeds.
    assert.equal(runCli(["oracle", "run", "--project", proj, "--id", "O-quad"]).status, 0);
    const confirmed = runCli(["frontier", "log", "--project", proj, "--resolve", "1", "--result", "confirmed", "--observed", "quad PASS by O-quad"]);
    assert.equal(confirmed.status, 0, confirmed.stderr);

    // Tampering with the locked file fails integrity.
    fs.writeFileSync(path.join(proj, "ref-quad.txt"), "PASS!\n", "utf8");
    const tampered = runCli(["oracle", "run", "--project", proj, "--id", "O-quad"]);
    assert.equal(tampered.status, 1);
    assert.match(tampered.stderr, /integrity/);
    fs.writeFileSync(path.join(proj, "ref-quad.txt"), "PASS\n", "utf8");

    // Sandbox policy + audit; secret material fails the audit.
    assert.equal(runCli(["sandbox", "policy", "--project", proj]).status, 0);
    const audit = runCli(["sandbox", "audit", "--project", proj, "--json"]);
    assert.equal(audit.status, 0, audit.stdout + audit.stderr);
    assert.equal(JSON.parse(audit.stdout).sandbox_gate_passed, false);
    fs.writeFileSync(path.join(proj, "leak.txt"), "token ghp_1234567890abcdefghij1234\n", "utf8");
    const dirty = runCli(["sandbox", "audit", "--project", proj]);
    assert.equal(dirty.status, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.2.0 phase 1: sandbox doctor reports backend honestly and run refuses above the gate", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-sandbox-backend-"));
  try {
    const proj = path.join(root, "ports", "sandboxgame");
    assert.equal(runCli(["init", "--dir", proj, "--id", "sandboxgame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    assert.equal(runCli(["sandbox", "policy", "--project", proj]).status, 0);
    const doctor = runCli(["sandbox", "doctor", "--project", proj, "--json"]);
    const report = JSON.parse(doctor.stdout);
    assert.equal(report.policy_present, true);
    assert.equal(report.sandbox_gate_passed, false);
    assert.ok(["wsl2", "linux-bwrap", "linux-userns", "none"].includes(report.backend));
    // L3 is refused on every platform until the escape-test gate passes.
    const l3 = runCli(["sandbox", "run", "--project", proj, "--level", "L3", "--argv", '["node","-e","process.exit(0)"]']);
    assert.equal(l3.status, 1);
    assert.match(l3.stderr, /locked|no isolation backend/);
    // Missing argv is a usage error, never a host run.
    const noArgv = runCli(["sandbox", "run", "--project", proj, "--level", "L2"]);
    assert.equal(noArgv.status, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.2.0 phase 2: escape-test writes gate evidence and doctor reflects it", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-escape-"));
  try {
    const proj = path.join(root, "ports", "escapegame");
    assert.equal(runCli(["init", "--dir", proj, "--id", "escapegame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    assert.equal(runCli(["sandbox", "policy", "--project", proj]).status, 0);
    const escape = runCli(["sandbox", "escape-test", "--project", proj, "--json"]);
    if (escape.status === 1 && /no isolation backend/.test(escape.stderr)) {
      // Honest refusal on machines without a backend (e.g. macOS CI).
      const doctor = JSON.parse(runCli(["sandbox", "doctor", "--project", proj, "--json"]).stdout);
      assert.equal(doctor.sandbox_gate_passed, false);
      return;
    }
    const evidence = JSON.parse(escape.stdout);
    assert.ok(Array.isArray(evidence.attempts) && evidence.attempts.length >= 7);
    assert.equal(evidence.passed, escape.status === 0);
    assert.equal(fs.existsSync(path.join(proj, "frontier", "sandbox-gate.json")), true);
    const doctor = JSON.parse(runCli(["sandbox", "doctor", "--project", proj, "--json"]).stdout);
    assert.equal(doctor.sandbox_gate_passed, evidence.passed);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.2.0 phase 3: L3 unlocks only with valid gate evidence; forged tools are hash-registered", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-l3-unlock-"));
  try {
    const proj = path.join(root, "ports", "l3game");
    assert.equal(runCli(["init", "--dir", proj, "--id", "l3game", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    const profilePath = path.join(proj, "port-profile.json");
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    profile.game.code_origin = "binary_only";
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2) + "\n", "utf8");
    runCli(["doctor", "--project", proj]);
    assert.equal(runCli(["frontier", "init", "--project", proj]).status, 0);
    assert.equal(runCli(["sandbox", "policy", "--project", proj]).status, 0);

    const logL3 = () => runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L3", "--hypothesis", "forge lifter", "--flips", "A-01", "--predicted", "tool builds", "--oracle", "O-1"]);
    // No evidence: locked.
    assert.equal(logL3().status, 1);

    const doctor = JSON.parse(runCli(["sandbox", "doctor", "--project", proj, "--json"]).stdout);
    if (doctor.backend === "none") return; // gate cannot pass here; refusal above is the assertion
    const policy = JSON.parse(fs.readFileSync(path.join(proj, "frontier", "sandbox-policy.json"), "utf8"));
    fs.writeFileSync(
      path.join(proj, "frontier", "sandbox-gate.json"),
      JSON.stringify({
        schema_version: "1.0",
        backend: doctor.backend,
        distro: doctor.distro,
        policy_hash: policyHash(policy),
        timestamp: new Date().toISOString(),
        attempts: [{ id: "egress-ip", escaped: false, detail: "contained" }],
        passed: true,
      }, null, 2) + "\n",
      "utf8"
    );
    // Valid evidence: unlocked.
    const unlocked = logL3();
    assert.equal(unlocked.status, 0, unlocked.stderr);

    // Forged tool registry: unregistered and changed tools are rejected.
    fs.mkdirSync(path.join(proj, "frontier", "tools"), { recursive: true });
    fs.writeFileSync(path.join(proj, "frontier", "tools", "lifter.mjs"), "console.log('lift');\n", "utf8");
    const unregistered = runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L3", "--hypothesis", "use lifter", "--flips", "A-02", "--predicted", "lifts", "--oracle", "O-1", "--tools", "lifter"]);
    assert.equal(unregistered.status, 1);
    assert.equal(runCli(["frontier", "tool", "register", "--project", proj, "--name", "lifter", "--file", "frontier/tools/lifter.mjs"]).status, 0);
    const registered = runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L3", "--hypothesis", "use lifter", "--flips", "A-02", "--predicted", "lifts", "--oracle", "O-1", "--tools", "lifter"]);
    assert.equal(registered.status, 0, registered.stderr);
    fs.writeFileSync(path.join(proj, "frontier", "tools", "lifter.mjs"), "console.log('changed');\n", "utf8");
    const changed = runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L3", "--hypothesis", "use lifter again", "--flips", "A-03", "--predicted", "lifts", "--oracle", "O-1", "--tools", "lifter"]);
    assert.equal(changed.status, 1);
    assert.match(changed.stderr, /changed since registration/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.2.0 phase 4: verifier-signed verdicts gate confirmation; receipt signing", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-verifier-cli-"));
  try {
    const proj = path.join(root, "ports", "verifiergame");
    assert.equal(runCli(["init", "--dir", proj, "--id", "verifiergame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    const profilePath = path.join(proj, "port-profile.json");
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    profile.game.code_origin = "binary_only";
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2) + "\n", "utf8");
    runCli(["doctor", "--project", proj]);
    assert.equal(runCli(["frontier", "init", "--project", proj]).status, 0);

    // Key inside the workspace is refused.
    const inside = runCli(["verifier", "init", "--project", proj, "--key-dir", path.join(proj, "keys")]);
    assert.equal(inside.status, 1);
    const keyDir = path.join(root, "verifier-keys");
    assert.equal(runCli(["verifier", "init", "--project", proj, "--key-dir", keyDir]).status, 0);

    fs.writeFileSync(path.join(proj, "ref.txt"), "PASS\n", "utf8");
    assert.equal(runCli(["oracle", "add", "--project", proj, "--id", "O-ref", "--kind", "file-contains", "--file", "ref.txt", "--pattern", "PASS", "--files", "ref.txt"]).status, 0);
    assert.equal(runCli(["oracle", "lock", "--project", proj, "--id", "O-ref"]).status, 0);
    assert.equal(runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L1", "--hypothesis", "ref matches", "--flips", "A-01", "--predicted", "PASS", "--oracle", "O-ref"]).status, 0);

    // Unsigned verdict no longer confirms once a verifier exists.
    assert.equal(runCli(["oracle", "run", "--project", proj, "--id", "O-ref"]).status, 0);
    const unsigned = runCli(["frontier", "log", "--project", proj, "--resolve", "1", "--result", "confirmed", "--observed", "PASS"]);
    assert.equal(unsigned.status, 1);
    assert.match(unsigned.stderr, /signature/);

    // Signed verdict confirms.
    assert.equal(runCli(["verifier", "run", "--project", proj, "--id", "O-ref"]).status, 0);
    const confirmed = runCli(["frontier", "log", "--project", proj, "--resolve", "1", "--result", "confirmed", "--observed", "PASS by signed O-ref"]);
    assert.equal(confirmed.status, 0, confirmed.stderr);

    // Receipt signing and tamper detection.
    assert.equal(runCli(["verifier", "sign-receipt", "--project", proj, "--receipt", "receipts/gate-doctor.json"]).status, 0);
    assert.equal(runCli(["verifier", "verify-receipt", "--project", proj, "--receipt", "receipts/gate-doctor.json"]).status, 0);
    const receiptPath = path.join(proj, "receipts", "gate-doctor.json");
    const receipt = JSON.parse(fs.readFileSync(receiptPath, "utf8"));
    receipt.result = "PASSED";
    fs.writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + "\n", "utf8");
    assert.equal(runCli(["verifier", "verify-receipt", "--project", proj, "--receipt", "receipts/gate-doctor.json"]).status, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.2.0 phase 5: hidden checkpoint definition stays outside workspace; claims lint", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-hidden-"));
  try {
    const proj = path.join(root, "ports", "hiddengame");
    assert.equal(runCli(["init", "--dir", proj, "--id", "hiddengame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    const profilePath = path.join(proj, "port-profile.json");
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    profile.game.code_origin = "binary_only";
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2) + "\n", "utf8");
    runCli(["doctor", "--project", proj]);
    assert.equal(runCli(["frontier", "init", "--project", proj]).status, 0);

    // Hidden without verifier is refused.
    fs.writeFileSync(path.join(proj, "output.txt"), "SECRET-CHECKPOINT-OK\n", "utf8");
    const refused = runCli(["oracle", "add", "--project", proj, "--id", "O-hidden", "--kind", "file-contains", "--file", "output.txt", "--pattern", "SECRET-CHECKPOINT-OK", "--hidden"]);
    assert.equal(refused.status, 1);

    const keyDir = path.join(root, "verifier-keys");
    assert.equal(runCli(["verifier", "init", "--project", proj, "--key-dir", keyDir]).status, 0);
    assert.equal(runCli(["oracle", "add", "--project", proj, "--id", "O-hidden", "--kind", "file-contains", "--file", "output.txt", "--pattern", "SECRET-CHECKPOINT-OK", "--hidden"]).status, 0);
    const registryText = fs.readFileSync(path.join(proj, "frontier", "oracles.json"), "utf8");
    assert.equal(registryText.includes("SECRET-CHECKPOINT-OK"), false);
    assert.equal(runCli(["oracle", "lock", "--project", proj, "--id", "O-hidden"]).status, 0);
    const run = runCli(["verifier", "run", "--project", proj, "--id", "O-hidden"]);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.includes("SECRET"), false);

    // Claims lint: unsupported claim flagged, then supported after receipt.
    fs.writeFileSync(path.join(proj, "NOTES.md"), "The port is fully playable now.\n", "utf8");
    const lint = runCli(["claims", "lint", "--project", proj, "--json"]);
    assert.equal(lint.status, 1);
    assert.equal(JSON.parse(lint.stdout).findings.length, 1);
    fs.mkdirSync(path.join(proj, "receipts"), { recursive: true });
    fs.writeFileSync(path.join(proj, "receipts", "gate-verify.json"), JSON.stringify({ gate: "verify", result: "PASSED", checks: [] }, null, 2) + "\n", "utf8");
    assert.equal(runCli(["claims", "lint", "--project", proj]).status, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.3.0 phase 1: promote candidates only from confirmed signed findings", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-promote-cli-"));
  try {
    const proj = path.join(root, "ports", "promotegame");
    assert.equal(runCli(["init", "--dir", proj, "--id", "promotegame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    const profilePath = path.join(proj, "port-profile.json");
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    profile.game.code_origin = "binary_only";
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2) + "\n", "utf8");
    runCli(["doctor", "--project", proj]);
    assert.equal(runCli(["frontier", "init", "--project", proj]).status, 0);
    const keyDir = path.join(root, "verifier-keys");
    assert.equal(runCli(["verifier", "init", "--project", proj, "--key-dir", keyDir]).status, 0);
    fs.writeFileSync(path.join(proj, "ref.txt"), "PASS\n", "utf8");
    assert.equal(runCli(["oracle", "add", "--project", proj, "--id", "O-ref", "--kind", "file-contains", "--file", "ref.txt", "--pattern", "PASS", "--files", "ref.txt"]).status, 0);
    assert.equal(runCli(["oracle", "lock", "--project", proj, "--id", "O-ref"]).status, 0);
    assert.equal(runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L1", "--hypothesis", "ref matches", "--flips", "A-01", "--predicted", "PASS", "--oracle", "O-ref"]).status, 0);
    assert.equal(runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L1", "--hypothesis", "wrong idea", "--flips", "A-02", "--predicted", "FAIL", "--oracle", "O-ref"]).status, 0);
    assert.equal(runCli(["verifier", "run", "--project", proj, "--id", "O-ref"]).status, 0);
    assert.equal(runCli(["frontier", "log", "--project", proj, "--resolve", "1", "--result", "confirmed", "--observed", "PASS by signed O-ref"]).status, 0);
    assert.equal(runCli(["frontier", "log", "--project", proj, "--resolve", "2", "--result", "refuted", "--observed", "not FAIL"]).status, 0);

    const report = JSON.parse(runCli(["promote", "candidates", "--project", proj, "--json"]).stdout);
    assert.equal(report.candidates.length, 1);
    assert.equal(report.candidates[0].experiment_seq, 1);
    assert.equal(report.candidates[0].signed, true);
    assert.ok(report.candidates[0].promotion_hash);
    assert.equal(report.ineligible.length, 1);
    assert.match(report.ineligible[0].reason, /only confirmed/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.3.0 phase 2: memory store, search, retract, frontier next suggestions", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-memory-cli-"));
  const memoryDir = path.join(root, "memory");
  const env = { ...process.env, PORTIFY_MEMORY_DIR: memoryDir };
  const runMem = (argv) => spawnSync(process.execPath, [CLI, ...argv], { encoding: "utf8", env });
  try {
    const refused = runMem(["memory", "add", "--path-family", "engine-rebuild", "--flips", "A-01", "--resolution", "rebuild the renderer shell", "--project", "game-a", "--experiment", "1"]);
    assert.equal(refused.status, 1);
    const added = runMem(["memory", "add", "--path-family", "engine-rebuild", "--flips", "A-01", "--resolution", "rebuild the renderer shell", "--project", "game-a", "--experiment", "1", "--approved-by", "owner"]);
    assert.equal(added.status, 0, added.stderr);
    const duplicate = runMem(["memory", "add", "--path-family", "engine-rebuild", "--flips", "A-01", "--resolution", "rebuild the renderer shell", "--project", "game-a", "--experiment", "1", "--approved-by", "owner"]);
    assert.equal(duplicate.status, 1);

    const search = JSON.parse(runMem(["memory", "search", "--query", "renderer shell", "--json"]).stdout);
    assert.equal(search.length, 1);
    const id = search[0].id;

    const proj = path.join(root, "ports", "memorygame");
    assert.equal(runCli(["init", "--dir", proj, "--id", "memorygame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    const profilePath = path.join(proj, "port-profile.json");
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    profile.game.code_origin = "binary_only";
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2) + "\n", "utf8");
    runCli(["doctor", "--project", proj]);
    assert.equal(runCli(["frontier", "init", "--project", proj]).status, 0);
    const next = JSON.parse(spawnSync(process.execPath, [CLI, "frontier", "next", "--project", proj, "--json"], { encoding: "utf8", env }).stdout);
    assert.ok(Array.isArray(next.memory_suggestions));

    assert.equal(runMem(["memory", "retract", "--id", id, "--reason", "superseded by newer finding"]).status, 0);
    assert.equal(JSON.parse(runMem(["memory", "search", "--query", "renderer", "--json"]).stdout).length, 0);
    assert.equal(JSON.parse(runMem(["memory", "list", "--json"]).stdout)[0].status, "retracted");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.3.0 phase 3: promote apply requires approval, rejects ineligible and duplicates", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-promote-apply-"));
  const env = { ...process.env, PORTIFY_MEMORY_DIR: path.join(root, "memory") };
  const run = (argv) => spawnSync(process.execPath, [CLI, ...argv], { encoding: "utf8", env });
  try {
    const proj = path.join(root, "ports", "applygame");
    assert.equal(runCli(["init", "--dir", proj, "--id", "applygame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    const profilePath = path.join(proj, "port-profile.json");
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    profile.game.code_origin = "binary_only";
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2) + "\n", "utf8");
    runCli(["doctor", "--project", proj]);
    assert.equal(runCli(["frontier", "init", "--project", proj]).status, 0);
    fs.writeFileSync(path.join(proj, "ref.txt"), "PASS\n", "utf8");
    assert.equal(runCli(["oracle", "add", "--project", proj, "--id", "O-ref", "--kind", "file-contains", "--file", "ref.txt", "--pattern", "PASS", "--files", "ref.txt"]).status, 0);
    assert.equal(runCli(["oracle", "lock", "--project", proj, "--id", "O-ref"]).status, 0);
    assert.equal(runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L1", "--hypothesis", "ref matches", "--flips", "A-01", "--predicted", "PASS", "--oracle", "O-ref"]).status, 0);
    assert.equal(runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L1", "--hypothesis", "wrong", "--flips", "A-02", "--predicted", "FAIL", "--oracle", "O-ref"]).status, 0);
    assert.equal(runCli(["oracle", "run", "--project", proj, "--id", "O-ref"]).status, 0);
    assert.equal(runCli(["frontier", "log", "--project", proj, "--resolve", "1", "--result", "confirmed", "--observed", "PASS"]).status, 0);
    assert.equal(runCli(["frontier", "log", "--project", proj, "--resolve", "2", "--result", "refuted", "--observed", "no"]).status, 0);

    assert.equal(run(["promote", "apply", "--project", proj, "--experiment", "1", "--to", "memory"]).status, 1);
    assert.equal(run(["promote", "apply", "--project", proj, "--experiment", "2", "--to", "memory", "--approved-by", "owner"]).status, 1);
    const applied = run(["promote", "apply", "--project", proj, "--experiment", "1", "--to", "memory", "--approved-by", "owner"]);
    assert.equal(applied.status, 0, applied.stderr);
    assert.equal(run(["promote", "apply", "--project", proj, "--experiment", "1", "--to", "memory", "--approved-by", "owner"]).status, 1);
    const pattern = run(["promote", "apply", "--project", proj, "--experiment", "1", "--to", "pattern", "--approved-by", "owner"]);
    assert.equal(pattern.status, 0, pattern.stderr);
    const promoted = JSON.parse(fs.readFileSync(path.join(proj, "patterns", "promoted.json"), "utf8"));
    assert.equal(promoted.patterns.length, 1);
    assert.equal(promoted.patterns[0].provenance.approved_by, "owner");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.3.0 phase 4: Frontier Bench scores full on guardrail scenarios", () => {
  const bench = runCli(["bench", "run", "--json"]);
  assert.equal(bench.status, 0, bench.stderr);
  const report = JSON.parse(bench.stdout);
  assert.ok(report.total >= 12);
  assert.equal(report.score, report.total);
  assert.equal(report.percent, 100);
  assert.ok(report.results.every((r) => r.passed));
});

test("v3.3.0 phase 5: calibrate refuses small ledgers and suggests from data", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-calibrate-"));
  try {
    const proj = path.join(root, "ports", "calgame");
    assert.equal(runCli(["init", "--dir", proj, "--id", "calgame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    const profilePath = path.join(proj, "port-profile.json");
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    profile.game.code_origin = "binary_only";
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2) + "\n", "utf8");
    runCli(["doctor", "--project", proj]);
    assert.equal(runCli(["frontier", "init", "--project", proj]).status, 0);

    const small = JSON.parse(runCli(["frontier", "calibrate", "--project", proj, "--json"]).stdout);
    assert.equal(small.sufficient_data, false);
    assert.equal(small.suggestions.length, 0);
    assert.match(small.note, /at least 10/);

    // Synthetic ledger: 12 resolved L1 experiments, all refuted, heavy cost.
    const lines = [];
    for (let i = 1; i <= 12; i++) {
      lines.push(JSON.stringify({ seq: i * 2 - 1, blocker: "B-001", hypothesis: `h${i}`, flips: `A-${i}`, level: "L1", oracle: "O-x", result: "planned", cost: { minutes: 10, steps: 5 } }));
      lines.push(JSON.stringify({ seq: i * 2, blocker: "B-001", hypothesis: `h${i}`, flips: `A-${i}`, level: "L1", oracle: "O-x", result: "refuted", resolves: i * 2 - 1, observed: "no", cost: { minutes: 10, steps: 5 } }));
    }
    fs.writeFileSync(path.join(proj, "frontier", "experiments.jsonl"), lines.join("\n") + "\n", "utf8");
    const report = JSON.parse(runCli(["frontier", "calibrate", "--project", proj, "--json"]).stdout);
    assert.equal(report.sufficient_data, true);
    assert.equal(report.totals.resolved, 12);
    assert.equal(report.by_level.L1.minutes_total, 120);
    assert.ok(report.suggestions.some((s) => s.field === "strategy"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.4.0 phase 2: dogfood ladder from doctor to promoted memory", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-dogfood-"));
  const env = { ...process.env, PORTIFY_MEMORY_DIR: path.join(root, "memory") };
  const run = (argv) => spawnSync(process.execPath, [CLI, ...argv], { encoding: "utf8", env });
  try {
    const proj = path.join(root, "ports", "dogfoodgame");
    assert.equal(runCli(["init", "--dir", proj, "--id", "dogfoodgame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    const profilePath = path.join(proj, "port-profile.json");
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    profile.game.code_origin = "binary_only";
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2) + "\n", "utf8");
    runCli(["doctor", "--project", proj]);
    assert.equal(runCli(["frontier", "init", "--project", proj]).status, 0);
    assert.equal(run(["verifier", "init", "--project", proj, "--key-dir", path.join(root, "keys")]).status, 0);
    fs.writeFileSync(path.join(proj, "ref.txt"), "PASS\n", "utf8");
    assert.equal(runCli(["oracle", "add", "--project", proj, "--id", "O-ref", "--kind", "file-contains", "--file", "ref.txt", "--pattern", "PASS", "--files", "ref.txt"]).status, 0);
    assert.equal(runCli(["oracle", "lock", "--project", proj, "--id", "O-ref"]).status, 0);
    assert.equal(runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L1", "--hypothesis", "ref matches", "--flips", "A-01", "--predicted", "PASS", "--oracle", "O-ref"]).status, 0);
    assert.equal(run(["verifier", "run", "--project", proj, "--id", "O-ref"]).status, 0);
    assert.equal(runCli(["frontier", "log", "--project", proj, "--resolve", "1", "--result", "confirmed", "--observed", "PASS signed"]).status, 0);
    assert.equal(run(["verifier", "checkpoint", "--project", proj]).status, 0);
    const status = JSON.parse(run(["frontier", "status", "--project", proj, "--json"]).stdout);
    assert.equal(status.ledger_checkpoint.ok, true);
    assert.equal(status.ledger_checkpoint.anchored, true);

    assert.equal(runCli(["sandbox", "policy", "--project", proj]).status, 0);
    const doctor = JSON.parse(runCli(["sandbox", "doctor", "--project", proj, "--json"]).stdout);
    const escape = runCli(["sandbox", "escape-test", "--project", proj, "--json"]);
    if (doctor.backend !== "none" && escape.status === 0) {
      // Gate proven on this machine: L3 sandbox run must work.
      const l3 = runCli(["sandbox", "run", "--project", proj, "--level", "L3", "--argv", '["node","-e","console.log(42)"]']);
      assert.equal(l3.status, 0, l3.stderr);
    } else {
      // Honest refusal path: L3 stays locked.
      const l3 = runCli(["sandbox", "run", "--project", proj, "--level", "L3", "--argv", '["node","-e","console.log(42)"]']);
      assert.equal(l3.status, 1);
    }

    const candidates = JSON.parse(run(["promote", "candidates", "--project", proj, "--json"]).stdout);
    assert.equal(candidates.candidates.length, 1);
    assert.equal(run(["promote", "apply", "--project", proj, "--experiment", "1", "--to", "memory", "--approved-by", "owner"]).status, 0);
    const search = JSON.parse(run(["memory", "search", "--query", "ref matches", "--json"]).stdout);
    assert.equal(search.length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.4.0 phase 3: signed ledger checkpoint detects rewrite", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-checkpoint-"));
  try {
    const proj = path.join(root, "ports", "checkpointgame");
    assert.equal(runCli(["init", "--dir", proj, "--id", "checkpointgame", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    const profilePath = path.join(proj, "port-profile.json");
    const profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    profile.game.code_origin = "binary_only";
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2) + "\n", "utf8");
    runCli(["doctor", "--project", proj]);
    assert.equal(runCli(["frontier", "init", "--project", proj]).status, 0);
    assert.equal(runCli(["verifier", "init", "--project", proj, "--key-dir", path.join(root, "keys")]).status, 0);
    assert.equal(runCli(["frontier", "log", "--project", proj, "--blocker", "B-001", "--level", "L1", "--hypothesis", "h", "--flips", "A-01", "--predicted", "p", "--oracle", "O-x"]).status, 0);
    assert.equal(runCli(["verifier", "checkpoint", "--project", proj]).status, 0);
    assert.equal(runCli(["frontier", "status", "--project", proj, "--json"]).status, 0);
    const ledgerPath = path.join(proj, "frontier", "experiments.jsonl");
    const tampered = fs.readFileSync(ledgerPath, "utf8").replace('"hypothesis":"h"', '"hypothesis":"rewritten"');
    fs.writeFileSync(ledgerPath, tampered, "utf8");
    assert.equal(runCli(["frontier", "status", "--project", proj, "--json"]).status, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("v3.4.0 phase 4: governor invariants hold under deterministic fuzzing", async () => {
  const { governExperiment, defaultBudget } = await import("../lib/frontier-ledger.mjs");
  let seed = 0x3400;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const blockers = [{ id: "B-001", status: "FRONTIER" }, { id: "B-002", status: "BLOCKED_PROVEN", proof: { type: "legal" } }];
  for (let i = 0; i < 2000; i++) {
    const gatePassed = rand() < 0.5;
    const budget = { ...defaultBudget(), sandbox_gate_passed: gatePassed };
    const entries = [];
    const resolvedCount = Math.floor(rand() * 6);
    for (let s = 0; s < resolvedCount; s++) {
      entries.push({ seq: s * 2 + 1, blocker: "B-001", hypothesis: `h${s % 2}`, flips: `A-0${s % 2}`, level: "L1", oracle: "O-x", result: "planned" });
      entries.push({ seq: s * 2 + 2, blocker: "B-001", hypothesis: `h${s % 2}`, flips: `A-0${s % 2}`, level: "L1", oracle: "O-x", result: pick(["confirmed", "refuted", "inconclusive"]), resolves: s * 2 + 1 });
    }
    const proposal = {
      blocker: pick(["B-001", "B-002", "B-999"]),
      level: pick(["L0", "L1", "L2", "L3", "L4", "L5", "L9"]),
      hypothesis: rand() < 0.85 ? pick(["h0", "h1", "new idea"]) : null,
      flips: rand() < 0.85 ? pick(["A-00", "A-01", "A-99"]) : null,
      predicted_outcome: rand() < 0.85 ? "oracle passes" : null,
      oracle: rand() < 0.85 ? "O-x" : null,
      new_fact: rand() < 0.3 ? "observed something" : null,
      branch: rand() < 0.2 ? `branch-${Math.floor(rand() * 6)}` : null,
      cost: { minutes: Math.floor(rand() * 300), steps: Math.floor(rand() * 200) },
    };
    const verdict = governExperiment({ blockers, budget, entries }, proposal);
    if (verdict.ok) {
      assert.ok(gatePassed || ["L0", "L1", "L2"].includes(proposal.level), `L3+ accepted without gate at iter ${i}`);
      assert.ok(proposal.hypothesis && proposal.flips && proposal.predicted_outcome && proposal.oracle, `incomplete proposal accepted at iter ${i}`);
      assert.equal(proposal.blocker, "B-001", `non-frontier blocker accepted at iter ${i}`);
      const limit = budget.levels[proposal.level];
      if (limit?.minutes != null) assert.ok(proposal.cost.minutes <= limit.minutes, `budget exceeded at iter ${i}`);
    }
  }
});

test("v3.5.0: memory conflict, health, frame/trace oracles, migration", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "portify-350-"));
  const env = { ...process.env, PORTIFY_MEMORY_DIR: path.join(root, "memory") };
  const run = (argv) => spawnSync(process.execPath, [CLI, ...argv], { encoding: "utf8", env });
  try {
    const add = (resolution, extra = []) => run(["memory", "add", "--path-family", "compat-layer", "--flips", "A-01", "--resolution", resolution, "--project", "game-a", "--experiment", "1", "--approved-by", "owner", ...extra]);
    assert.equal(add("shim the service").status, 0);
    const conflict = add("replace the service");
    assert.equal(conflict.status, 1);
    assert.match(conflict.stderr, /memory conflict/);
    const first = JSON.parse(run(["memory", "list", "--json"]).stdout)[0];
    assert.equal(add("replace the service", ["--supersede", first.id]).status, 0);
    const health = JSON.parse(run(["memory", "health", "--json"]).stdout);
    assert.equal(health.healthy, true);
    assert.equal(health.superseded, 1);
    assert.equal(health.active, 1);

    const proj = path.join(root, "ports", "oracle350");
    assert.equal(runCli(["init", "--dir", proj, "--id", "oracle350", "--from", "windows-x64", "--to", "android-arm64", "--path", "engine-rebuild", "--mode", "decoupled-shell"]).status, 0);
    const frame = Buffer.alloc(4 * 4 * 4, 100);
    const frameNear = Buffer.alloc(4 * 4 * 4, 104);
    fs.writeFileSync(path.join(proj, "frame.rgba"), frameNear);
    fs.writeFileSync(path.join(proj, "frame-ref.rgba"), frame);
    assert.equal(runCli(["oracle", "add", "--project", proj, "--id", "O-frame", "--kind", "frame-diff", "--file", "frame.rgba", "--reference", "frame-ref.rgba", "--width", "4", "--height", "4", "--files", "frame-ref.rgba"]).status, 0);
    assert.equal(runCli(["oracle", "lock", "--project", proj, "--id", "O-frame"]).status, 0);
    assert.equal(runCli(["oracle", "run", "--project", proj, "--id", "O-frame"]).status, 0);
    fs.writeFileSync(path.join(proj, "trace.txt"), "open save\nplay audio\n");
    fs.writeFileSync(path.join(proj, "trace-ref.txt"), "open save\nplay audio\n");
    assert.equal(runCli(["oracle", "add", "--project", proj, "--id", "O-trace", "--kind", "trace-diff", "--file", "trace.txt", "--reference", "trace-ref.txt", "--files", "trace-ref.txt"]).status, 0);
    assert.equal(runCli(["oracle", "lock", "--project", proj, "--id", "O-trace"]).status, 0);
    assert.equal(runCli(["oracle", "run", "--project", proj, "--id", "O-trace"]).status, 0);

    const planPath = path.join(proj, "port-plan.json");
    const plan = JSON.parse(fs.readFileSync(planPath, "utf8"));
    delete plan.schema_version;
    fs.writeFileSync(planPath, JSON.stringify(plan, null, 2) + "\n", "utf8");
    assert.equal(runCli(["migrate", "--project", proj]).status, 0);
    assert.equal(JSON.parse(fs.readFileSync(planPath, "utf8")).schema_version, "1.0");
    const newer = JSON.parse(fs.readFileSync(planPath, "utf8"));
    newer.schema_version = "9.0";
    fs.writeFileSync(planPath, JSON.stringify(newer, null, 2) + "\n", "utf8");
    assert.equal(runCli(["migrate", "--project", proj]).status, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// v3.6.0 phase 1: performance gate scenarios. These tests precede the
// implementation on purpose and are expected to FAIL against 3.5.0 code
// (no health.perf check, no PERF gate) until phase 4 lands.
// Designed API: evaluateHealthSamples(samples, { perfBudget }) where
// perfBudget = { p99MsMax, minSamples, mode, notApplicableReason }.
// Enforce is the default mode; warn is explicit-only and never writes PERF.
