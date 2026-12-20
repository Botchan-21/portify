# Lifecycle, PAL, VFS, and Hardware Playbook

Load this playbook during **Phase 2 (PAL & VFS)** and **Phase 4 (Lifecycle & Save)**.

## 1. Platform Abstraction Layer (PAL)
- Base native C/C++ ports on **SDL3** whenever possible (handles windowing, Vulkan/GLES surface creation, multi-touch, gamepad, audio, and core Android lifecycle).
- Keep all OS-specific code inside `pal/` — zero raw `#ifdef __ANDROID__` sprinkled through simulation code.

## 2. Android Surface Recreation State Machine
`onPause` and surface destruction are independent events. Model them explicitly:

```text
RUNNING    -> PAUSED     : stop simulation & audio, trigger atomic auto-save
PAUSED     -> NO_SURFACE : destroy swapchain + surface; keep CPU-side assets resident
NO_SURFACE -> PAUSED     : recreate surface; if GPU context lost, re-upload GPU resources
PAUSED     -> RUNNING    : reset delta time (avoid physics spike), resume audio
```

- **Vulkan:** Handle `VK_ERROR_OUT_OF_DATE_KHR` and `VK_ERROR_SURFACE_LOST_KHR`.
- **GLES:** Handle `EGL_CONTEXT_LOST` and retain CPU-side descriptors/buffers needed to rebuild GPU objects.
- **Atomic Saves:** Write to `<save>.tmp`, call `fsync()`, then `rename()`. Never write directly over a live save file.
- **UI Thread Discipline:** Never run ZIP extraction, texture transcoding, or heavy asset loads on the Android UI thread (prevents ANR).

## 3. Virtual File System (VFS) & Packaging Access
- Build a lowercase path index at startup using `/` separators.
- Fail builds immediately on case collisions (`Hero.PNG` vs `hero.png`).
- Separate roots: `assets` (read-only), `saves`, `config`, `cache`. Preserve `saves` across ZIP re-imports and in-place APK upgrades.
- Reject archive entries containing `../` (zip-slip) or raw Windows backslashes (`\`).
- For uncompressed APK assets: obtain offset via `AAsset_openFileDescriptor64`, round down to `sysconf(_SC_PAGESIZE)`, and add the remainder to the `mmap` pointer.
- For SAF imports: `detachFd()` + `fdopen()` works for single large files, but for thousands of small files perform a one-time atomic staging copy into app-private storage.

## 4. Display, Cutouts, Thermal & 16 KB Alignment
- Read `DisplayCutout` and window insets; anchor HUD & touch controls inside the **safe area**, while the game world may render full-bleed.
- Support `16:9` through `21:9` and near-square foldables; set `android:appCategory="game"`.
- Monitor thermal state (`AThermal` API 30+ / ADPF). Step down render resolution first (`100% -> 85% -> 70%`), then FPS (`60 -> 40 -> 30`) with hysteresis.
- Decouple fixed-timestep physics from render FPS.
- Verify **16 KB page alignment** on every `.so` (`llvm-objdump -p <lib>.so | grep LOAD` → `2**14`), APK (`zipalign -v -c -P 16 4`), and audit source for hardcoded `4096`.

## Production PAL Hardening (v0.7.0 — Learned from Real-World Android Ports)
- **10-Second Hang Watchdog:** Spawn a lightweight watchdog thread that dumps a hang report (thread state, last frame/draw count, current `PortifyTrace` state) to `<game>/logs/` if `frame` does not advance for 10 seconds (`MostWanted-Android`).
- **Tombstone Crash Harvester:** On next launch after a native crash, copy Android tombstone / exit-info traces into user-accessible `<game>/logs/` so bug reports contain actionable stacks (`MostWanted-Android`).
- **Rolling N-Copy Save Backups + Cut-Short Recovery:** Keep the last 10 valid save snapshots alongside atomic `.tmp` + `fsync` + `rename`; automatically restore the last good backup if a truncated save is detected (`MostWanted-Android`).
- **Custom Vulkan Driver Auto-Rollback:** If the user selects a custom Vulkan driver (Turnip/PanVK) and the process fails before reaching the first presented frame, automatically revert to the stock system driver on next boot (`GOD-OF-WAR-HD-COLLECTION-ANDROID-PORT`). The same applies when the driver runs but is slow: if median `frame_p99_ms` stays over the tier perf budget across gameplay heartbeats (the PERF gate evidence, `references/performance.md`) and an alternative driver exists, offer rollback to the stock driver, remember the user's choice per title, and never silently flip drivers back and forth. This rollback is shell-runtime behavior to implement per port; Portify verifies the frame-time evidence, it does not ship the driver switch itself.
- **Choreographer / Monotonic Timing:** Drive frame pacing from Android `Choreographer` or `CLOCK_MONOTONIC`, never `ValueAnimator` (which freezes on a black screen if *"Animator duration scale = Off"* is enabled in Developer Options).
- **Android `StorageManager` Volumes & Frontend Intents:** Enumerate SD card roots via `StorageManager.getStorageVolumes()` for phones that hide `/storage`, and optionally support standard `Intent` URI launching for Pegasus/Daijisho frontends (`ShaolinMonks-Android`, `melonDS-android`).
- **No `android:largeHeap="true"`:** Never rely on `largeHeap` to mask memory leaks; enforce fixed GPU/RAM budgets and bounded parallel archive I/O (`melonDS-android`).
- **Android 10 `statx` Seccomp Guard:** When `min_sdk <= 29`, disable Linux `statx()` in C++ filesystem dependencies (e.g. `-DBOOST_FILESYSTEM_DISABLE_STATX`) to prevent `SIGSYS` crashes (`Boost-for-Android`).
