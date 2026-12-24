# Archived session note — v3.0.0 upgrade (historical, not current rules)

> Archived from the repo root in v3.11.1 (ICM restructure). This was a compaction-recovery note for the completed v2.2.0 → v3.0.0 upgrade. It describes no current behavior; current routing is `../../AGENTS.md`, current protocol is `../../SKILL.md`. Kept for provenance only.

[COMPACTION-RECOVERY]
Route: upgrade-v3-0-0 | workflow=fase1→fase2→fase3→verify | primary=schema engineering / reverse engineering
Active target: C:\Users\dafic\portify
Goal: Upgrade portify v2.2.0 → v3.0.0 per portify-v3-research-and-upgrade-plan.md — COMPLETE

Completed:
- package.json version 2.2.0 → 3.0.0; _shared.mjs VERSION 3.0.0
- schemas/port-plan.schema.json: web-wasm/ios-arm64 targets; lazy-jit-hybrid/direct-isa-shim/hybrid-recomp-emu paths; source_identity, collection/shared_runtime, graphics.upscaler/driver_selector, packaging.zero_copy_container
- schemas/recipegame.schema.json: same targets/paths + source_identity block
- schemas/controls.schema.json: display_modes (single/dual-screen, collapse, ratio, widgets), runtime_rules (auto_hide_on_gamepad, widescreen_hud_anchor, hold_to_aim, gyro_toggle_chord); AYN Thor preset in dashboard.template.html
- lib/schema.mjs: VALID_PATHS/VALID_TARGETS constants; recomp-progress.schema optional contract registered
- patterns/recomp-ecosystem.json: 20+ platforms (ISA, binary formats, GPU backends, reference emulators, maturity)
- lib/probes.mjs: DOL/REL, RPX/RPL, NSO/NRO/NSP, CIA/3DS/NDS, XBE, XEX, EBOOT.BIN/SELF, VPK, IPA Mach-O, APK ARM32-only detection wired into scanSourceGameDir
- commands/doctor.mjs: ARM32→ARM64 revival advisory, direct-isa-shim same-ISA advisory, lazy-jit-hybrid PC→Android advisory
- commands/re.mjs (init|progress|check), schemas/recomp-progress.schema.json, templates/re/REVERSE.template.md + labels.template.csv; gate-re.json receipt
- patterns/mobile-gpu-quirks.json: Adreno/Turnip selector, Mali/Xclipse gaps, ADPF pacing, legacy GPU spoofing
- patterns/failure-patterns.json: arm32-snapdragon8-elite-install-block, lazy-jit-cache-invalidation, dual-screen-aspect-clipping, zero-copy-obb-fuse-stall, cpu-isa-extension-sigill
- references/lazy-jit-and-direct-shim.md (playbook); references/console-static-recomp.md (§8 multi-emulator parity); REFERENCES.md (135-repo synthesis); references/paths.md (nine paths)
- templates/shells/android-recomp-byor/ (README, AndroidManifest.xml, SafObbImporter.kt, SourceIdentityValidator.kt, DriverSelector.kt, AdpfPacing.kt, DualScreenPresentation.kt, jniLibs/README.md)
- lib/recipe.mjs: source_identity + collection/shared_runtime passthrough
- commands/_shared.mjs: SHELL_TEMPLATE_MAP recomp-byor → android-recomp-byor
- commands/init.mjs: accepts new targets/paths/recomp-byor template
- bin/portify.mjs: v3.0.0 header, `re` command registered, --to/--path --template help text
- commands/verify.mjs: source_identity manifest check, ARM32-only libs gate, recomp-progress.json validation
- README.md/SPEC.md/docs/TUTORIAL.md headers → v3.0.0

Verification:
- npm test: 30/33 pass; 3 failures are pre-existing adb-lane mock tests (Windows ENOENT running extensionless `adb` shebang mock) — unrelated to v3.0.0 edits
- npm run selftest: PASSED (22/22 caught)
- node scripts/replay-corpus.mjs: 25/25 passed

Next action: none — v3.0.0 upgrade complete. Hand off to user.
