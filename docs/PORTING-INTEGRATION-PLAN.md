# Portify Toolchain and Platform Integration Plan

## Objective

Make Portify an evidence-backed router across its existing porting methods,
console families, PC engines, reverse-engineering tools, and target runtimes.
Portify should validate inputs, identify local tools, invoke only audited
capabilities, and preserve provenance. It must not imply that a tool name,
editor download, generated C file, or successful headless command is a
playable port.

Only common components are the receipt envelope, hash/provenance helpers,
local-tool discovery rules, and maturity vocabulary. Input parsing, tool
arguments, output contracts, subsystem gaps, and acceptance gates remain
specific to each platform and method.

## Non-negotiable boundaries

- Game ROMs, disc images, executables, assets, decrypted content, and generated
  proprietary code remain local to the user's workspace. Receipts contain
  identifiers and hashes, not file contents.
- Tools are installed by the user from audited upstream sources. Portify does
  not download, install, update, or accept licenses for them.
- Do not bypass DRM, anti-cheat, encryption, firmware protections, or license
  checks. A route that requires unlawful access is blocked.
- Every external invocation uses an argv array with no shell, explicit
  timeout/output limits, local executable hash, input hashes, exit status,
  output hashes, and a persisted tool-run receipt.
- `planned`, `experimental`, `beta`, and `stable` describe Portify's evidence,
  not upstream popularity. Static recompilation, host compilation, runtime
  integration, boot, parity, performance, and playability are separate
  claims.

## Porting-method treatment

| Method | Required treatment and evidence |
| --- | --- |
| `static-recomp` | Profile by console ISA, binary/container format, recompiler, symbol/relocation metadata, code-generation output, target runtime, and host compiler. Track unresolved instructions/functions and stubs. Generated code alone is not a port. |
| `decomp-reimpl` | Distinguish matching decompilation, non-matching decompilation, and clean-room reimplementation. Ghidra pseudocode is not matching source. Matching claims need compiler/build-identity evidence; clean-room claims need independent provenance and review. |
| `hybrid-recomp-emu` | Name which CPU/code is recompiled and which GPU, DMA, audio, I/O, kernel, or timing subsystems remain emulated. Pin the emulator/core and test synchronization and save-state behavior. |
| `engine-runtime-swap` | Require compatible game data, engine version, scripting ABI, native extensions, graphics backend, and license. Do not route a retail PC package to a target shell based on engine detection alone. |
| `engine-rebuild` | Require rights-cleared source/project, matching engine/toolchain, target modules, and compatible plugins. Record rendering, input, audio, save, and platform API changes separately. |
| `embedded-emulator` | Keep emulator/core profiles per platform. Record lawful firmware/BIOS requirements, core version, controller mapping, save semantics, shader/backend, and target performance. |
| `lazy-jit-hybrid` | Restrict to explicitly supported host/guest ISAs. Bind local caches to input/runtime hashes; verify invalidation and fallback. Never use as a DRM bypass. |
| `direct-isa-shim` | Require matching ISA plus explicit loader, syscall, CPU-feature, graphics, and ABI compatibility. Matching ISA is not proof of OS or GPU compatibility. |
| `compat-layer` | Profile Wine/Proton, Box64/FEX, DXVK/VKD3D, driver, graphics API, redistributables, storage, and DRM independently. Missing lawful prerequisites block the route. |
| `managed-vm-relocation` | Pin CLR/JVM/Lua/Python runtime and ABI; inventory P/Invoke/JNI/native modules, AOT boundaries, codecs, and save paths. |
| `oracle-guided-reimpl` | Lock deterministic inputs/state, define function/scenario comparisons, keep nondeterministic cases for human adjudication, and record the oracle version. |
| `guest-os-virtualization` | Keep frontier/experimental until device-specific acceleration, input, storage, and performance are proven. It is not the default port route. |
| `remote-stream` | Treat as a client/latency/input route. It cannot satisfy local boot or local-playability gates. |
| `pivot-delta` | Carry forward only evidence-backed layers; invalidate evidence when tool, runtime, ABI, or target changes; rerun the oracle for the changed delta. |

## Console and platform profiles

Each profile needs a format detector, a lawful local-input contract, tool/core
pin and license, target runtime responsibilities, reference oracle, known
unsupported features, and platform-specific fixtures. Emulator-first or
frontier status is an acceptable outcome; a generic recompiler is not.

| Family | Input/tool treatment | Explicit gaps and acceptance |
| --- | --- | --- |
| NES, SMS, GB/GBC, SNES, Genesis, GBA | Identify each image/container and region/revision; prefer a pinned emulator/core as reference. Audit any fan recompiler separately. | Firmware/mapper/chip support, controller, save, audio/video parity. No cross-platform recomp claim based on a shared 8/16-bit label. |
| NDS | NDS image and ARM9/ARM7/overlay metadata; melonDS reference; keep ndsrecomp experimental with per-component license review. | ARM7/ARM9 synchronization, DMA, 3D, firmware, saves, and generated-code gaps. |
| 3DS | NCCH/NCSD and ARM11/ARM9 boundaries; Azahar reference; 3dsrecomp remains experimental with upstream license unresolved. | Do not add decryption or firmware bypass. Require explicit lawful input and graphics/kernel coverage. |
| N64 | N64 ROM byte order/revision; select exactly one N64Recomp mode: ELF, or symbols plus ROM. Validate upstream TOML paths, symbol metadata, entrypoint when supplied, relocatable sections, and an empty declared output directory. Hash config and every referenced input/output. | N64Recomp emits C, not a runtime. RSP overlay, TLB relocations, unresolved functions, host build, runtime, parity, and performance remain separate gates. |
| GameCube/Wii | Standalone DOL input/codegen is experimental through pinned DolRecomp; GameCube and Wii select distinct CPU profiles and Wii requires a six-character title ID. REL batches remain a separate candidate; use Dolphin as reference. | Relocations/overlays, GX, audio, input, timing, and runtime remain host responsibilities. Wii support is not inherited from GameCube evidence. |
| Wii U | RPX/RPL, CafeOS, GX2, and Cemu-specific reference profile. | Keep frontier/experimental absent a verified compiler, runtime, and target-device route. Never reuse GC/Wii assumptions. |
| Switch | Separate loader/ISA/API/graphics profile; accept only user-supplied inputs already lawful for use. | No decryption or protection bypass. Split direct-ISA, emulator, and compatibility routes; syscall, OS, shader, and loader gaps block unsupported routes. |
| PS1 | BIN/CUE or ISO identity, executable/relocation format, and DuckStation reference. Audit PSXRecomp independently. | CD audio, timing, MIPS coverage, GPU/SPU, firmware, and title-specific runtime remain separate. |
| Saturn | Disc/track layout and SH-2/VDP/audio profile; Mednafen or another pinned reference. | Do not reuse PS1 assumptions; dual CPU/timing and graphics coverage need evidence. |
| Dreamcast | Disc/GDI/CHD and SH-4/PowerVR profile; Flycast or another pinned reference. | GD-ROM layout, SH-4, PowerVR, audio, and system services remain distinct from Saturn/PS1. |
| PS2 | Validate ELF32 little-endian MIPS and PS2Recomp TOML; use the upstream Ghidra exporter as a separate interactive function-map stage; PCSX2 is the reference. | R5900, IOP/IRX, VU, GS, syscall/stub coverage, runtime, and host build remain separate. C++ codegen is runnable experimentally but does not prove any of those layers. |
| PSP | EBOOT/ELF and PSP-specific toolchain; PPSSPP reference. | Do not claim a generic PSP recompiler without a verified tool; firmware, graphics, kernel APIs, and ARM runtime remain separate. |
| PS Vita | ARM32 ELF and Vita3K reference. | ARM32-to-ARM64 translation remains experimental until loader, syscall, GPU, runtime, and ABI evidence exists. |
| PS3 | Profile PPU, SPU, RSX, and RPCS3 separately. | No single CPU adapter implies SPU/RSX support. Verify tool license and lawful executable access. |
| PS4 | x86-64 executable plus OS/syscall, loader, GNM/GPU profile. | Keep frontier/experimental until tool/runtime/device route is verified; do not inherit PS3 or PC evidence. |
| Original Xbox | XBE, x86, DirectX/runtime profile; CXBX-Reloaded reference. | Do not reuse Xbox 360 XEX/Xenon assumptions. |
| Xbox 360 | XEX/PPC; XenonAnalyse/XenonRecomp metadata and jump-table treatment; Xenia reference. | Track exception/MMIO, vector/endianness, runtime, and unsupported instructions. Codegen is not runtime parity. |
| DOS and arcade | Separate DOS executable/container from arcade board/ROM sets; use DOSBox-X or MAME profiles. | Ownership and firmware checks, board-specific hardware, frame/audio/input oracle. An `.exe` suffix is not enough to classify a binary. |
| ARM32-to-ARM64, Win32-to-ARM64 | Inventory architecture, ABI, imports, CPU features, native DLLs, and graphics API before ranking recompilation, compatibility, or JIT. | Do not rank a bridge as viable until all host dependencies and DRM state are known. |

## PC engine profiles

| Engine/profile | Detection and route |
| --- | --- |
| Unity Mono | Read exact Unity version, scripting backend, data layout, plugins/P/Invoke, graphics API, and shader formats. A source project with rights uses the matching Unity Editor plus Android Build Support/SDK/NDK/JDK. A retail PC player does not become an Android player by downloading Unity. |
| Unity IL2CPP | Detect `GameAssembly`/metadata and native ABI. Do not offer CIL patching as runtime swap. Require a rights-cleared project/target build or a separately demonstrated native/compat route. |
| Unreal 4/5 | Distinguish source project from packaged PC `.pak`/IoStore. Source builds need the matching engine, Android toolchain/RHI, and target-compatible native plugins. Editor installation alone does not retarget a retail package. |
| Godot 3.x | Pin exact major/minor and PCK/GDPC format; validate export template, GDNative/native modules, graphics backend, and platform APIs. |
| Godot 4 GDScript | Pin exact editor/export-template minor and audit GDExtension ABI, renderer, shader/imported resources, and input. |
| Godot 4 .NET | Separate from GDScript: matching .NET editor/export template/runtime, managed assemblies, AOT needs, and native extensions. |
| GameMaker VM | Verify runner generation and VM bytecode (`CODE`) data. Match the target runner, shader profile, and native extensions. |
| GameMaker YYC | Treat as native code, not VM content. Evaluate target ABI or a separate compatibility route. |
| RPG Maker MV/MZ | Separate NW.js desktop export from WebView shell. Validate Node/plugin dependencies, local VFS, save, audio/video, and input behavior. |
| RPG Maker VX Ace/RGSS | Pin Ruby/RGSS generation and mkxp-z ABI; inspect Win32API/native extensions, archives, and save persistence. Do not route through MV/MZ. |
| Ren'Py | Pin Ren'Py/Python ABI and Android runtime; audit native Python wheels, codecs, movie assets, archives, and save paths. |
| FNA/MonoGame/XNA | Pin CIL/.NET framework and FNA/MonoGame version; audit FNA3D/FAudio, P/Invoke, XNB/DDS, shader profile, and ARM64 libraries. |
| LÖVE | Pin LÖVE and Lua versions; audit `.love` archive, native modules/FFI, graphics API, and virtual gamepad behavior. |
| Unknown PC executable | Detect executable format, architecture, runtime, graphics API, and DRM first. Route to a specific compatibility profile or frontier; do not infer engine from extension alone. |

## Tool adapter and provenance contract

1. A registry descriptor has an immutable upstream URL and exact commit or
   release, audited license, capability list, platform constraints, local
   executable discovery, allowed effects, timeout, output cap, and honest
   maturity.
2. The adapter validates platform-specific config before invoking the tool.
   Paths resolve relative to the upstream config file exactly as upstream
   does. Invalid/mixed modes fail before execution.
3. The invocation is an argv array with `shell: false`; tools are never
   installed by the runner. A local executable hash is recorded. If an
   upstream tool offers no version probe, the receipt explicitly says the
   binary-to-source-commit relationship is not attested.
4. Tool-run evidence binds tool ID/pin, executable hash, command argv,
   primary config hash, additional input hashes, output hashes, exit status,
   bounded stdout/stderr hashes, and timestamps. File contents are not copied
   into receipts.
5. Adapter output validation is separate from process exit. For N64, a zero
   exit without generated C files fails the output contract. Generated C is
   not compiled, linked to a runtime, or treated as a playable artifact.
6. Build/runtime/parity receipts refer to the codegen run ID and hash all
   downstream inputs/outputs. A change in input, tool, runtime, ABI, or target
   invalidates dependent evidence.

### Ghidra-specific contract

Ghidra is an analyzer/disassembler/decompiler, not a universal source
decompiler or recompiler. The PS2Recomp GUI CSV handoff now has a versioned
Portify import contract for function ranges and provenance; it records the
ELF supplied during import but cannot prove which ELF the GUI session loaded.
The standalone headless adapter (3.12.0) covers the function-export slice of
that contract: pinned descriptor, JDK probe, audited embedded script,
throwaway deleted project, completeness sentinel, and validated
`Name,Start,End,Size` CSV with limitations recorded. Symbols, references,
relocations, and unresolved-import exports remain explicitly deferred — the
descriptor claims function export only, and maturity stays experimental
until a real-Ghidra pilot and those exports exist. Pseudocode must never be
classified as matching source. Human review and the target-specific oracle
remain required.

### Recompiler-specific contract

N64Recomp, PS2Recomp, XenonRecomp/XenonAnalyse, and DolRecomp each need their
own config parser, local binary/version policy, output format, unresolved-work
report, and target-runtime contract. Do not share a generic TOML/ELF parser as
the adapter contract. Import/export from Binary Ninja or IDA is local and
user-licensed only; Portify does not bundle or download either product.

## Localization opt-in

`portify init` asks only on an interactive TTY:

- **Yes:** require source and target language, then declare the existing
  three-pass localization workflow and its evidence/signoff requirements.
- **No:** require a reason and record `not_applicable`.
- **Later:** leave the declaration unresolved; validate/verify must remain
  `INCOMPLETE`.
- **Non-TTY:** never hang on a prompt. Require an explicit CLI choice or leave
  the contract unresolved.

The three passes are optional for a project, not silently skipped once
selected. Existing deterministic extraction, human review, and per-pass
evidence gates stay in force.

## Delivery phases and gates

| Phase | Deliverable | Exit gate |
| --- | --- | --- |
| 0. Route/maturity audit | Reconcile every path, platform, engine, tool, documentation claim, and release metric. | No `stable`/`proven` label without matching target evidence; unknowns are explicit. |
| 1. Contracts | Version tool-run, platform profile, output artifact, and route-evidence schemas. | Synthetic fixtures cover valid, malformed, mixed-mode, missing-input, stale-hash, and unsupported-output cases. |
| 2. N64 vertical slice | Validate N64Recomp's actual ELF vs symbols+ROM modes, config-relative references, input hashes, empty output directory, and generated C output hashes. | Real local tool run is user-installed and tied to config/input/executable/output hashes; codegen, host build, runtime, boot, parity, and PERF each remain separate. |
| 3. Additional console adapters | PS2Recomp codegen/analyzer, DolRecomp DOL+REL+RPX, XenonAnalyse/XenonRecomp, and Ghidra headless export are experimental adapters with separate output contracts verified from upstream source at their pins; disc extraction and LLVM modes remain excluded. Other consoles get emulator-first, planned, experimental, or frontier treatment. | Closed in 3.12.1: all 11 capabilities measured at L2 on lawful homebrew (metrics/pilot-3.12.1.json), integration pilot-verified per capability, maturity still experimental; parity/PERF and third-party-title evidence where inputs were self-built remain open. |
| 4. Engine profiles | Add version/backend discovery and source-vs-packaged routing per engine, with official manual setup URLs. | Exact target build requirements are known; no editor download is represented as a retail-PC port. |
| 5. Localization | Make `yes/no/later` behavior and non-TTY contract explicit. | Prompt, flags, `not_applicable`, and `INCOMPLETE` semantics are covered by tests. |
| 6. System verification | Update playbooks, CLI catalogs, tutorials, selftests, replay corpus, and CI. | `npm test`, `selftest`, replay, structure check, and legal homebrew/manual smoke all pass; no proprietary game assets enter CI. |

N64Recomp and PS2Recomp codegen are now wired as experimental vertical slices.
PS2Recomp's `ps2_analyzer` fallback now validates its generated TOML's required
paths, same-ELF identity, and safe empty output destination; a separate
versioned Ghidra CSV import contract checks function records and binds the
supplied ELF/map hashes at import time. These remain bounded checks, not a
full TOML implementation, proof of Ghidra input identity, or runtime evidence.
DolRecomp checks DOL sections/entrypoint, REL module headers (duplicate IDs
refused), and RPX ET_RPL ELF identity, selects the distinct upstream CPU
modes, and recursively inventories generated C/header artifacts without
following symlinks; Wii runs must produce the `<TITLEID>_generated` layout or
fail as title-database fallback. XenonAnalyse/XenonRecomp and Ghidra headless
export are wired with the same output-validation discipline (upstream exit-0
usage traps, config-relative paths, required register addresses, throwaway
Ghidra project, JDK probe). Disc extraction and LLVM-native profiles remain
unwired. The 3.12.0 synthetic DolRecomp pilot is recorded in
`metrics/pilot-3.12.0.json`; 3.12.1 closed the remaining pilot debt with
real-tool homebrew pilots for every adapter, recorded per capability in
`metrics/pilot-3.12.1.json` (self-built-input limits written there).
Binary-to-commit attestation for user-installed tools remains open. Phases 2-4 can progress independently once the common
provenance contract is stable.
Localization is independent of tool integration. Broad stable claims wait for
phase 6 evidence; tools without completed adapters remain visibly non-runnable.

The current verification state is `npm test` 136/136,
`npm run selftest` 60/60, `npm run replay` 25/25, and structure/syntax/whitespace
checks passing (counts re-verified at release time). As of 3.12.1 all 11
adapter capabilities are MEASURED at L2 on lawful homebrew, with a PS2
L3 host-build-with-stubs + L4-smoke chain slice; parity and PERF remain
UNMEASURED, third-party-title evidence is still missing where pilot inputs
were self-built, and the smoke frame was a placeholder. Do not raise
maturity beyond experimental until target-specific runtime/boot/parity/PERF
evidence exists.
