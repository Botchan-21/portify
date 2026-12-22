# Multi-Lane Testing & Verification Playbook

Load this playbook during **Stage 4 (`portify verify`)** and **Phase 4–7**.

## The Five Verification Lanes

### Lane 1 — `headless` (Fast, No Device Required)
- Schema validation (`port-plan.json`, `port-profile.json`, `controls.json`).
- 16 KB page-size ELF alignment check (`llvm-objdump -p *.so | grep LOAD` → `2**14`) & APK alignment (`zipalign -v -c -P 16 4`).
- Source scan for hardcoded `4096` page assumptions.
- Shader compilation check (`glslangValidator` / `dxc` / `spirv-cross`).
- Clean-shell hygiene check: verify zero copyrighted game assets are bundled in `decoupled-shell` mode.
- Controls hygiene check: every touch target `>= 48 dp`, zero duplicate IDs, all actions declared, zero unverified states marked production-ready.

### Lane 2 — `adb` (Real Android Device)
- Pass `--package <pkg>` (or let `portify` read `packaging.package_name` from `port-plan.json`) and optional `--launch` + `--serial <id>`.
- Automatically verifies package installation (`adb shell pm path <pkg>`), `PAGE_SIZE`, scans `adb logcat -d` for `FATAL EXCEPTION`, `SIGSEGV`, `SIGABRT`, `ANR in`, and `JNI DETECTED ERROR`, and records `TOTAL PSS` from `adb shell dumpsys meminfo <pkg>` into `receipts/gate-verify-adb.json`.
- Capture `adb exec-out screencap -p` at boot/menu/gameplay milestones and optional image-based automation via **Airtest (`AirtestProject/Airtest`)** for OpenGL/Vulkan games without Android View trees.

### Lane 3 — `avd` (Android Virtual Device / Waydroid / CI Emulator)
- Matrix testing across `16:9`, `20:9`, foldable ratios, and `16 KB` emulator images (e.g., `reactivecircus/android-emulator-runner` + `Maestro` flows for launcher/importer UI).

### Lane 4 — `pc` (Windows / Linux / Proton Runner)
- Native launch, stdout/stderr crash capture, resolution/alt-tab focus test, and Mouse+KB / Gamepad input verification.

### Lane 5 — `parity` (Reference Emulator & Visual Diff)
- Run deterministic input replay (fixed seed + input script) on both the original/reference platform (or emulator) and the ported target.
- Compare captured screenshots via **OpenCV SSIM / Pixelmatch** to catch shader, gamma, sRGB, or aspect-ratio regressions.

## Mandatory 8-Point Pre-Release Android Torture Checklist
1. Lock and unlock screen 20 consecutive times.
2. Switch apps during loading and while saving.
3. Incoming phone call or notification during gameplay.
4. Hot-plug and unplug Bluetooth gamepad and headset.
5. Enable Android Developer Option *"Don't keep activities"*.
6. Kill process via `adb shell am kill <pkg>` and verify save integrity.
7. Play 30 minutes continuously while logging FPS and thermal state.
8. Test on at least one **Adreno**, one **Mali**, and one **16 KB page-size** device/emulator.

## Daily-use device rule (v3.10.0)

`verify --lane adb` is state-aware. Intrusive actions (`--launch`
force-stop/monkey, `--torture` input, `--capture` screencap, and the
`logcat -c` that now only runs with `--launch`) check the foreground
app first:

- Target app, launcher, or no user app in front: proceed.
- Another app in front (or foreground undeterminable): stop before
  touching anything, send no input, and report `INCOMPLETE` naming
  the foreground package. That is an honest result, not a failure of
  the port.
- `--force-device` bypasses the guard for dedicated devices/CI and
  is recorded in the receipt (`device_guard.force_device`).

On the owner's main phone, run device verification as **one final
batch** when the phone is free. Do not repeatedly inject input into
a phone in daily use, and do not retry in a loop hoping it frees up;
report `INCOMPLETE` and let the owner choose the moment.
