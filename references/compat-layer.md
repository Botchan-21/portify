# Playbook: compat-layer

Run the original Windows executable through a Wine/Proton-style compatibility layer inside an Android container. The game binary is not recompiled; the layer supplies Win32, DirectX (via DXVK/VKD3D-style translation), registry, and filesystem semantics.

## When this path fits

- Windows x86/x64 binary-only title with no source, no decompilation, and no engine runtime to swap.
- The title is legally owned and DRM-free, or the store build runs without a launcher check.
- Size, CPU, and thermal budgets fit a container: rule of thumb, installed size under ~20 GB and a device tier that sustains x86 translation (box64/FEX-style) plus GPU translation.
- Offline single-player is the goal; anti-cheat titles are out.

## When it does not

- DRM or encryption present: `BLOCKED_PROVEN (legal)`. Never bypass.
- Kernel anti-cheat, always-online checks, or a launcher that must phone home.
- The port must be a clean, asset-free shell for distribution: a container carrying the original executable is a personal/local build, not a decoupled shell. Say so in the plan (`mode` and legal notes), never silently.
- A proven native path exists (`engine-runtime-swap`, `static-recomp`): native beats container on battery, thermals, and input latency.

## Preconditions and evidence

1. `portify doctor` shows no `drm-present` / `encrypted-archive` blocker and ranks `compat-layer` alive (`portify paths rank`).
2. Record in the plan: executable architecture, DirectX version, installer type, installed size, save location, and required redistributables (VC++ runtime, .NET, PhysX, media codecs).
3. Capture reference behavior on Windows first: boot-to-menu time, first playable scene, save/load round-trip. These become oracle inputs.

## Workflow

1. **Container recipe.** Pin the layer versions (Wine build, DXVK/VKD3D, box64/FEX, Mesa/Turnip driver) in the project; unpinned layers are unreproducible ports. Record the recipe beside `port-plan.json`.
2. **Prefix discipline.** One prefix per game. Registry tweaks, DLL overrides, and winetricks-style components are scripted, never clicked by hand, so the prefix can be rebuilt from zero.
3. **Graphics translation.** DirectX 9/10/11 goes through DXVK-style Vulkan translation; DirectX 12 through VKD3D-style. Shader compile stutter is measured, not guessed: record pipeline-cache warm-up time on the target SoC tier.
4. **Input.** Map gamepad first (the container sees a virtual XInput device), then touch overlay via `controls.json` states. Verify hooks with the 4-stage flow; never guess.
5. **Filesystem and saves.** Redirect saves into the app's external files directory so they survive container rebuilds. Test save/load and suspend/resume (Android lifecycle kills containers aggressively).
6. **Audio and media.** Check for WMF/Media Foundation video, XAudio2, and FMOD/Wwise middleware; missing codecs present as black cutscenes, not crashes.

## Oracles

Lock these before tuning (`portify oracle add` + `lock`):

- `O-boot`: container reaches the main menu within the recorded reference time budget.
- `O-scene`: first playable scene screenshot matches the Windows reference within tolerance.
- `O-save`: save, kill container, relaunch, load — state identical.
- `O-perf`: frame-time capture on the lowest target SoC tier meets the plan's budget.

## Known blockers and frontier hooks

- Missing DLL / redistributable: known resolution, script it into the prefix recipe.
- Shader translation artifacts (magenta surfaces, missing textures): `FRONTIER` candidate; flip one assumption per experiment (driver version, DXVK config, shader cache state) and log it in the ledger.
- x86 translation crashes in a specific instruction path: isolate with the smallest reproducer before touching layer config.
- Launcher/DRM check appears only after install: stop. That is `BLOCKED_PROVEN (legal)` for this path, not a puzzle.

## Exit criteria

Doctor feasibility is `feasible` or explicitly `conditional` with user-approved constraints, all four oracles pass under their locks, and the plan states plainly that this is a container build carrying the original executable. `PLAYABLE_OK` still requires `human_signoff`.
