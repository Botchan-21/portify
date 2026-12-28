# portify Tutorial — End-to-End Guide (v3.12.1)

This tutorial walks you through setting up **`portify`** on Windows, Linux, or macOS, running the demo project, starting a new game port (using per-game folders like `ports/<game-id>` in multi-game workspaces), verifying 16 KB alignment & ADB telemetry, tracing verified control hooks, and pairing `portify` with an AI coding agent.

---

## 1. Prerequisites & Installation

**Required:**
- **Node.js 20+** (`node -v`) — zero npm dependencies needed.

**Optional (for native Android verification):**
- Android SDK (`adb`, `zipalign` in `build-tools/`) and Android NDK r28+ (`llvm-objdump`).
  `portify` automatically probes `PATH`, `ANDROID_HOME`, `ANDROID_SDK_ROOT`, `%LOCALAPPDATA%\Android\Sdk` (Windows), `~/Android/Sdk` (Linux), and `~/Library/Android/sdk` (macOS) for `.exe` / Unix binaries.

```bash
git clone https://github.com/Botchan-21/portify.git
cd portify

# Optional: expose `portify` globally in your shell
npm link
```

*(If you skip `npm link`, replace `portify` with `node /path/to/portify/bin/portify.mjs` in all commands below.)*

---

## 2. Two-Minute Demo Run

Test every command immediately against the bundled demo project:

```bash
portify doctor   --project examples/demo-port
portify validate --project examples/demo-port
portify verify   --project examples/demo-port --lane headless
portify pivot    --project examples/demo-port --to android-arm64
portify report   --project examples/demo-port --out examples/demo-port/portify-dashboard.html
```

Open `examples/demo-port/portify-dashboard.html` in any desktop or mobile browser:
- **Tab 1 (Multi-Path & Packaging):** Compare all 13 path families + 1 modifier, packaging mode (`decoupled-shell` vs `bundled-standalone`), original branding config, and gated milestones.
- **Tab 2 (PAL & Pivot Delta):** Inspect audited layer portability (`agnostic`, `adapt`, `platform_specific`, `unknown`), assumptions, and `arm64-v8a` dependencies.
- **Tab 3 (Controls Simulator):**
  - Switch **State** (`gameplay`, `aiming`, `inventory`, `dialog`) and **Device** (`16:9`, `20:9`, `Foldable`).
  - Upload a game screenshot via **Screenshot BG**.
  - Drag/resize controls in **Edit** mode; watch automatic warnings for `<48 dp`, overlap, or safe-area violations.
  - Switch to **Multi-Touch Test** mode to test Pointer Events directly on a touchscreen.
  - Click **Export controls.json** to download the tuned layout for your APK.
- **Tab 4 (Test Lanes & Receipts):** Inspect cryptographic SHA-256 receipts and the 8-point Android pre-release torture checklist.

---

## 2b. Tracking Reverse-Engineering & Recomp Coverage (`portify re`)

`portify re` is a deterministic RE tracking gate: total functions / instructions / overlays, recompiled vs verified vs fallback counters, `dead_ends.md` merging with the `HANDOFF.md` ruled-out list, and regression detection when the fallback count rises between commits.

```bash
# Create ports/<game-id>/re/ with recomp-progress.json, REVERSE.md, labels.csv
portify re init     --project ./ports/my-game

# Update progress counters without overwriting verified data
portify re progress --project ./ports/my-game

# Run the coverage gate -> receipts/gate-re.json
portify re check    --project ./ports/my-game
```

`re check` verifies coverage math (`recompiled + fallback <= total`, `verified <= recompiled`), warns on fallback regressions vs the previous run, validates that `overlays` is an array, and writes a SHA-256 receipt. A `warn` or `INCOMPLETE` result is never `PASSED`.

---

## 2c. Editor Integration (Zed Tasks + MCP Server)

`portify` ships zero-dependency editor integrations so gates run without a terminal.

**Zed Tasks** (`.zed/tasks.json`, via `task: spawn`): `portify doctor`, `portify verify (headless)`, `portify re init|progress|check`, `portify selftest`, `portify replay-corpus`. Output goes to the Task panel; CLI errors surface in the terminal pane.

**Zed Assistant MCP server** (`mcp/portify-mcp.mjs`, wired in `settings.json` under `context_servers.portify`, stdlib only):

| Tool | Args |
|---|---|
| `portify.doctor` | `project` |
| `portify.verify` | `project`, `lane` (default `headless`) |
| `portify.re` | `project`, `subcommand` (`init` \| `progress` \| `check`) |
| `portify.selftest` | none |

Zed Assistant calls these tools over MCP; output and exit status return to the chat.

---

## 3. Starting a New Game Port from Scratch

### Step 1 — Initialize Your Port Workspace (With Optional Starter Shell)
```bash
portify init \
  --dir ./my-game-port \
  --id my-game \
  --from windows-x64 \
  --to android-arm64 \
  --path engine-runtime-swap \
  --mode decoupled-shell \
  --template rpgmv
```

- `--path`: `static-recomp` | `decomp-reimpl` | `engine-runtime-swap` | `engine-rebuild` | `embedded-emulator` | `lazy-jit-hybrid` | `direct-isa-shim` | `hybrid-recomp-emu` | `compat-layer` | `managed-vm-relocation` | `oracle-guided-reimpl` | `guest-os-virtualization` | `remote-stream` | `pivot-delta` (see `patterns/path-registry.json`; `pivot-delta` is a modifier)
- `--mode`: `decoupled-shell` (APK shell + user supplies own game files) | `bundled-standalone` (self-contained APK)
- `--template` *(optional)*: `rpgmv`, `godot4`, `godot3`, `mkxpz`, `gamemaker`, `fna`, `love2d`, `renpy`, or `portmaster`.

### Step 2 — Run Deterministic Feasibility Audit (`portify doctor --source`)
Point `--source` at your legally acquired game folder so `doctor` scans the real files automatically:

```bash
portify doctor --project ./my-game-port --source "D:\Games\MyGame"
```

`doctor --source` automatically detects:
- Engine signature (RPG Maker MV/MZ/VX Ace, Godot `.pck`/embedded `GDPC`, Unity `Managed/` + exact Unity version from `mainData`/`globalgamemanagers`, native C/C++)
- **Unity Binary Probe:** Flags Unity `< 2017.4` (no `arm64-v8a` runtime → proposes explicit Gate 1 constraint relaxation to `android-armv7-legacy`), Unity `< 2022.3.56` (no native 16 KB alignment), `SubProgram` shader targets (`gles` vs `d3d9`/`d3d11` DXBC-only), `MovieTexture` `.ogv`, `UnityRaw` bundles, and x86/x64 `Plugins/*.dll`
- **Stale-Contract Guard:** Warns if `port-plan.json` in the workspace belongs to a different game than `--source`
- RPG Maker MV `.ogg`-only audio trap (`.ogg` present without `.m4a`), `+` plugin filenames (`QM+CollisionMap.js`), `DisableMouse.js`, `SRD_TranslationEngine.js`, and encrypted `.rpgmvp`
- PC SDK blockers (`steam_api64.dll`, `Win32API`) and S3TC `.dds` textures

If `doctor` returns **`CONDITIONAL`** due to a legacy engine constraint (e.g., Unity 4.5.4f1 lacking `arm64-v8a`), review the Gate 1 relaxation options before deciding between strict `arm64-v8a + 16 KB` (`embedded-emulator`) or explicit `android-armv7-legacy` (32-bit, 4 KB, legacy personal sideload). If `doctor` returns **`INFEASIBLE`**, stop and reconsider your path before writing platform code.

### Step 3 — Configure Original Branding & Validate
In `port-plan.json`, set:
- `packaging.app_name`: exact original game title (never `"Android App"` or `"Unity Player"`)
- `packaging.icon_source`: original game icon source (extracted/staged into mipmap/adaptive icons at build time)
- `packaging.shell_dir`: relative path to your clean Android shell folder (e.g., `"shell"` or `"android-app"`)

Then validate contracts and generate your dashboard:
```bash
portify validate --project ./my-game-port
portify report   --project ./my-game-port
```

### Optional — Generate `recipegame.json` for `portify-pack`

After the port plan is configured, `decoupled-shell` releases can include a source-aware `recipegame.json` so users can convert their legally owned copy with the browser PWA at **`https://botchan-21.github.io/portify-pack/`**:

```bash
portify recipe --project ./my-game-port --source "D:\Games\MyGame"
```

Publish `<game>-shell.apk` with `recipegame.json` and share a converter link only after checking the staging tree with `portify publish-check`:
`https://botchan-21.github.io/portify-pack/?recipe=<raw-recipegame.json-url>`

---

## 4. Verifying 16 KB Page Alignment, Clean-Shell APK & ADB

### Headless Verification (Scoped Shell + Direct APK ZIP Inspection)
```bash
portify verify \
  --project ./my-game-port \
  --lane headless \
  --shell-dir ./my-game-port/shell \
  --so-dir ./my-game-port/shell/app/src/main/jniLibs/arm64-v8a \
  --apk ./my-game-port/shell/app/build/outputs/apk/release/app-release.apk
```

This deterministically verifies:
1. All JSON contracts (`port-plan`, `port-profile`, `controls`).
2. Original APK branding (`app_name` and `icon_source`).
3. Clean-shell hygiene on `--shell-dir` **and** directly inside the `--apk` ZIP entries (ensuring zero `.iso`, `.pck`, `.rgss3a`, `.rpgmvp`, etc. leaked into a `decoupled-shell` APK).
4. 16 KB ELF `LOAD` alignment (`2**14` via `llvm-objdump`) and APK alignment (`zipalign -v -c -P 16 4`).

### Real Device Verification via ADB (Multi-Device Safe)
```bash
# Auto-selects the single physical phone if an emulator is also running,
# or pass --serial explicitly:
portify verify --project ./my-game-port --lane adb --serial <DEVICE_SERIAL>
```

---

## 5. Verifying Runtime Control Hooks (`portify trace`)

Never auto-switch touch layouts from guessed symbol names. Emit structured `src=game` `PortifyTrace` log lines from core game code when states change (`PortifyTrace: v=1 src=game run=<nonce> seq=12 op=push state=battle`), play through each state on your phone, then run:

```bash
# Inspect deduplicated transitions from live ADB logcat:
portify trace --project ./ports/my-game --serial <DEVICE_SERIAL>

# Or inspect a saved log file and approve exact-matching src=game states in controls.json:
portify trace --project ./ports/my-game --log ./portify-trace.log --approve
```

With `--approve`, `portify trace` marks exact-matching `src=game` states in `controls.json` as `"hook_verified": true` (rejecting `src=shell` or `TBD*` placeholders) and writes a SHA-256 `receipts/gate-trace.json`.

---

## 5b. Visual Sanity, Parity, 9-Gate Matrix & 3-Pass Localization (`v0.5.0`–`v0.6.0`)

```bash
# Run the Sabotage Selftest Suite to prove portify's own gates catch broken builds:
portify selftest

# Check visual sanity on a named checkpoint (rejects black/white screens, passes static menus):
portify visual --project ./ports/my-game --shot ./shots/title.png --checkpoint title

# Run 16x9 block-grid SSIM parity against a reference emulator screenshot:
portify verify --project ./ports/my-game --lane parity --ref-shot ./ref/battle.png --port-shot ./port/battle.png --out-diff ./diff.png

# Pinpoint the first divergent checkpoint across ordered frames:
portify diverge --project ./ports/my-game --ref-dir ./ref_frames --port-dir ./port_frames

# View the 9-Gate Verification Matrix or record explicit human playtest signoff:
portify matrix --project ./ports/my-game
portify matrix --project ./ports/my-game --signoff --reviewer "Your Name" --notes "Completed Chapter 1 on physical phone"

# Initialize and deterministically validate 3-pass localization (tokens, glyphs, pixel width, max_bytes, glossary, SHA-256):
portify loc init   --project ./ports/my-game --from ja --to id
portify loc verify --project ./ports/my-game
```

---

## 6. Chained Pivots (`Console -> PC -> Android` or `Android -> PC`)

Once `port-profile.json` records verified facts and evidence from your first port:

```bash
portify pivot --project ./my-game-port --to windows-x64
portify report --project ./my-game-port
```

`portify` checks `baseline.repo_commit` staleness, calculates audited direct reuse strictly from verified layers, and updates the dashboard's **PAL & Pivot Delta** tab.

---

## 7. Ready-to-Use AI Agent Prompt

Copy-paste this prompt into Claude Code, Cursor, Codex, or Antigravity when starting a new port:

```text
You are porting a game using the `portify` gated porting skill.
First, read `<PATH_TO_PORTIFY>/SKILL.md` and follow every invariant strictly.

Project Context:
- Port workspace (per-game isolated): `./ports/<game-id>`
- Game title: [ORIGINAL GAME TITLE]
- Source game directory or console image: [PATH TO LEGALLY OWNED GAME FILES / .iso / .cso / .chd]
- Route: [e.g., windows-x64 -> android-arm64]
- Preferred path (verify first): [static-recomp | decomp-reimpl | engine-runtime-swap | engine-rebuild | embedded-emulator | lazy-jit-hybrid | direct-isa-shim | hybrid-recomp-emu | compat-layer | managed-vm-relocation | oracle-guided-reimpl | guest-os-virtualization | remote-stream | pivot-delta]
- Packaging mode: [decoupled-shell | bundled-standalone]
- Android rules: sideload arm64-v8a APK only, 16 KB page-size aligned, original game app_name and icon (never generic placeholders), no Google Play AAB/PAD.

Mandatory Gated Workflow:
1. Run `node <PATH_TO_PORTIFY>/bin/portify.mjs doctor --project ports/<game-id> --source "<SOURCE_PATH>"` to audit engine, shaders/DXBC traps, textures/S3TC, `.ogg`-only traps, `+` plugin filenames, PC SDKs, and arm64 deps.
2. Populate `port-plan.json` (including `app_name`, `icon_source`, `shell_dir`), `port-profile.json` (verified facts + evidence only), and initial `controls.json`.
3. Run `validate` and `report` to generate `./ports/<game-id>/portify-dashboard.html`.
4. STOP after Phase 1 (`doctor`) and present the feasibility verdict, blockers, recommended path, and dashboard path for my approval before writing platform code.
5. Maintain `HANDOFF.md` (with Proven Results and Ruled-Out List) and `MEMORY.md`, load only relevant playbooks from `<PATH_TO_PORTIFY>/references/`, and verify touch states via `portify trace` (`src=game`) before flipping `hook_verified: true`.
6. Track RE/recomp coverage with `portify re init|progress|check` and run `portify selftest` before pushing.
7. When in Zed, use the portify MCP tools (`portify.doctor` / `portify.verify` / `portify.re` / `portify.selftest`) or the `.zed/tasks.json` tasks instead of typing CLI commands manually.
```

## Field-proven enforcement (3.10.0)

- **Localization gate:** `port-plan.json` declares `localization`
  (translated + languages, or not_applicable + written reason; no
  declaration = INCOMPLETE). `validate`, `verify` (all lanes), and
  `loc verify` share `lib/loc-gate.mjs`, recomputed from the current
  `localization.json`: `loc.declaration`, `loc.deterministic-rules`,
  `loc.passes-complete`, `loc.human-signoff`,
  `loc.context-separation` are required. Schema 1.1 adds per-pass
  `pass_evidence`; missing evidence is INCOMPLETE, violating evidence
  fails. `context_id` is self-declared. `portify migrate` upgrades
  1.0 and never invents evidence.
- **Extractor:** `portify loc extract --engine rpgmv` reads
  Translations tables, event text, database fields, and System
  terms; all passes start pending. Font glyph widths are read from
  the bundled TTF/OTF/WOFF1 when parseable
  (`metrics_source: "font-file"`), otherwise estimated and labeled.
- **RPGMV traps:** doctor pattern-scans plugins/managers for NW.js
  `require` (`doctor.rpgmv-nwjs-require`, false positives/negatives
  possible); the shim storage bridge redirects StorageManager to
  WebView storage when `require` is unavailable and save failures
  throw. `portify paths traps --engine "RPG Maker MV"` lists the
  catalog.
- **Controls:** floating joystick template with deadzone/sector
  hysteresis, pointerId lock, and state-change survival;
  `release_all_on_state_change` releases buttons only.
- **Device lane:** intrusive ADB actions check the foreground app;
  another app in front stops INCOMPLETE with no input sent.
  `--force-device` bypasses and is recorded. `logcat -c` runs only
  with `--launch`.
- **Publishing:** `portify publish-check` staging gate (commercial
  assets, original text, screenshots/derived trees, secrets,
  .gitignore, README own-copy statement, recipegame answer).
  Check/report only; never pushes.
- **Drift/encoding:** gate summaries print the Portify version;
  `tool.version-drift` warns when the previous receipt came from
  another version. Text writers use explicit UTF-8 (no BOM); do not
  write project documents through PowerShell strings without
  explicit encoding — that is where `$(...)` placeholders and
  mojibake come from.
- **DEP0190:** Windows `.bat`/`.cmd` shims run as one fully quoted
  command string, no args array with `shell: true`. `%VAR%` in a
  path can still be expanded by cmd.exe.
- **Honest limits:** storage bridge, joystick, and extractor real
  pilots are `UNMEASURED`; synthetic fixtures prove contracts only.
  No new matrix gate; no BETA/STABLE claim without a real pilot.

## Auditable tools and evidence (3.9.0)

`portify tools list|resolve|preflight|run` exposes the pinned registry in
`patterns/tool-registry.json`; `portify evidence import|import-rea|verify|list|show`
imports and verifies hash-bound bundles. Portify computes T0/T1/T2 trust:
imported evidence caps at T1, runner-executed pinned tools can reach T2 for
the specific prerequisite checked, and forged/stale/tampered evidence is T0.
REA 7.2.0 is an optional adapter with catalog-drift downgrade; Portify never
downloads tools silently and `npx -y` is not a T2 path. Electron/.NET profiles
and N64Recomp preflight name unknowns without BETA/STABLE claims. MCP tool and
evidence discovery is read-only. See `references/auditable-tools.md` and
`references/evidence-trust.md`.
