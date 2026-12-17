# Lazy JIT Hybrid & Direct ISA Shim Playbook (`lazy-jit-hybrid` | `direct-isa-shim`)

Covers two v3.0 porting paths distilled from 135-repo research:
- `lazy-jit-hybrid` — On-Device Lazy JIT + persistent code cache + optional Self-Build AOT fallback (PC Win32/x64 → Android ARM64, e.g. `resident-evil-2-android`, `far-cry-3-android`, `assassins-creed-android`).
- `direct-isa-shim` — Same-ISA native execution + syscall host + AOT shader translation replay (Switch/Switch 2 ARM64 → Android ARM64, e.g. `peanuts-native`, `AnkaNative`; PS4 x86-64 → PC x86-64 trampoline, `GR2port`).

Both run 100% clean-room shells without copyrighted game bytecode inside the APK.

---

## 1. `lazy-jit-hybrid` — On-Device Lazy JIT

### Architecture
- Ship a ~4 MB clean-room APK shell (no game code, no decrypted binaries).
- Runtime: Rust + Cranelift (or equivalent) JIT translating x86/x64 function → ARM64 at first call.
- Persistent on-device keyed code cache: cache entries keyed to source binary SHA-256 + runtime version.
- Self-Build AOT option: optional offline compile of all functions ahead-of-time; falls back to lazy JIT automatically on cache miss/mismatch.

### Cache invalidation (addresses `lazy-jit-cache-invalidation`)
- On boot, hash the loaded game binary (SHA-256).
- Reject the persistent cache unless `cache_manifest_hash == sha256(game_binary)` AND runtime version matches.
- On mismatch: invalidate stale entries, re-JIT affected functions lazily, or fall back to interpreter/AOT for those functions.
- Never run file I/O or locks inside any audio callback; decode into an SPSC ring buffer.

### APK / packaging
- `packaging.zero_copy_container`: `obb` or `iso-direct` read from app-internal storage (`filesDir`) — never FUSE/scoped storage for multi-GB containers (`zero-copy-obb-fuse-stall`).
- `packaging.distribution`: `android-sideload-apk-arm64` only.
- `target_platform`: `android-arm64`.

### Runtime check (`portify doctor`)
- ARM32-only source + android-arm64 target → offer `lazy-jit-hybrid`? No: use `static-recomp` for ARM32→ARM64. `lazy-jit-hybrid` targets x86/x64 PC binaries only.

---

## 2. `direct-isa-shim` — Same-ISA Native Execution

### Architecture
- CPU ISA identical (ARM64→ARM64 or x86-64→x86-64): game machine code runs directly on host CPU.
- Runtime provides: loader (NSO / FSELF / SELF), syscall host, AOT shader translation (NVN/GNM → Vulkan).
- Addresses `cpu-isa-extension-sigill`: same-ISA code may still use host-absent extensions (SSE4a/AVX2/BMI1 on x86; ARMv8.x features). Provide an AOT trampoline / emulation stub for missing instructions, or fall back to lazy-JIT for unsupported instructions.

### Same-ISA detection (`portify doctor`)
- `source_platform` `switch`/`switch 2` + `target_platform` `android-arm64` → recommended `selected_path`: `direct-isa-shim`.
- Source NSO/NRO/NSP detected via `lib/probes.mjs` (`detectNsoNroNsp`).

### Shader replay
- AOT translate source GPU API (NVN/GNM) → Vulkan; cache translated pipelines by content hash; fall back to interpreter shader path on translate failure.

### Packaging
- `graphics.driver_selector`: `none` (use host driver) — no `adrenotools-turnip` needed unless targeting Qualcomm with explicit opt-in.
- `packaging.zero_copy_container`: `iso-direct` or `obb` from internal storage.

---

## 3. On-Device Builder UX (BYOR)

- Zero-PC setup: extraction, hash verification, patching, shader compilation, recompilation all run inside the Android app (`templates/shells/android-recomp-byor/`).
- Strict dump pinning: `source_identity` (`title_id`, `region`, `revision`, `expected_hashes`, `required_branch_or_update`) — reject mismatched user dumps with a specific error naming expected vs actual.
- Never commit ROMs/ISOs/EBOOTs/decrypted binaries.

---

## 4. Advisory Summary for `portify doctor`

| Signal | Advisory |
|--------|----------|
| ARM32-only APK + android-arm64 target | `static-recomp` ARM32→ARM64 revival (avoid android-armv7-legacy on Snapdragon 8 Elite) |
| Switch/Switch 2 ARM64 source + android-arm64 | `direct-isa-shim` (native exec + syscall host + AOT NVN→Vulkan) |
| PC Win32/x64 binary-only → android-arm64 | `lazy-jit-hybrid` (on-device JIT + persistent cache + Self-Build AOT fallback) |
