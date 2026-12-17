# android-recomp-byor

Modern Android ARM64 clean-shell for **BYOR (Bring Your Own ROM)** zero-PC ports.
The APK ships zero game code; the user imports their legally owned dump and the app
verifies it against a hash-pinned `source_identity` manifest before extracting.

## What is inside

| File | Purpose |
| :--- | :--- |
| `AndroidManifest.xml` | 16 KB-aligned, READ_EXTERNAL_STORAGE-free SAF-only manifest |
| `SafObbImporter.kt` | SAF / zero-copy OBB importer (never duplicates a 10–30 GB container) |
| `SourceIdentityValidator.kt` | Hash-pinned `source_identity` validator (title_id/region/revision/sha256) |
| `DriverSelector.kt` | Optional `libadrenotools` Turnip driver selector hook |
| `AdpfPacing.kt` | ADPF (`APerformanceHintManager`) 30/60/120 FPS pacing hook |
| `DualScreenPresentation.kt` | Dual-screen `Presentation` API stub for AYN Thor / foldables |
| `jniLibs/README.md` | Where `lib<game>_runtime.so` + `lib<game>_code.so` (user-built) go |

## Rules

- Never commit ROMs, ISOs, EBOOTs, decrypted binaries, or recompiled game `.so` files.
- `GAME_ABI_VERSION` must match the recompiled `lib<game>_code.so` before `dlopen`.
- 16 KB page alignment for every native library (`-Wl,-z,max-page-size=16384`).
