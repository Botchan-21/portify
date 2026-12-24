---
status: verified
verified_at: 2026-12-25
verified_against: 859bfd4 (v3.11.0 tree)
---

# Shells and templates — `templates/` + `assets/` payload

The factory payload copied into port projects: per-engine shell skeletons, touch controls, the PAL SDK header, cooker/publishing/RE starters, the dashboard template, and the legal conformance fixture. Templates carry no commercial game assets; the user supplies their own legal copy at import time.

## Why this shape

A shell is a claim ("this engine boots in this wrapper") that field ports kept falsifying, so template READMEs carry evidence markers — every strong claim is tagged `[test:<id>]` or `UNVERIFIED` and `claims lint --templates` enforces it ([`lib/claims.mjs:154`](../../lib/claims.mjs)). The rpgmv-webview shell additionally proves itself against an own legal HTML5 fixture via `template conformance`, with headless passes labeled runtime-untested until a device receipt exists. A template fix does not retro-apply to shells already copied into projects; the changelog must say when that matters.

## Shells (`templates/shells/`)

- `_shared` — shared importer code other shells build on.
- `android-recomp-byor` — bring-your-own-ROM recomp shell.
- `fna-monogame-sdl3` — FNA/MonoGame via SDL3.
- `gamemaker-runner` — GameMaker runner shell.
- `godot3-decoupled` — Godot 3 decoupled shell + SAF pack importer.
- `godot4-decoupled` — Godot 4 decoupled shell + SAF pack importer.
- `linux-arm64-portmaster` — Linux arm64 PortMaster packaging.
- `love2d-decoupled` — LÖVE decoupled shell.
- `mkxpz-rgss3` — mkxp-z RGSS3 (RPG Maker XP/VX/VX Ace) shell.
- `renpy-decoupled` — Ren'Py decoupled shell (loose files; `.rpa` in APK is refused by container-index).
- `rpgmv-webview` — RPG Maker MV/MZ in WebView with health-telemetry shim and storage bridge.

## Other payload

- `templates/controls/` — floating joystick, touch-zoom overlay (JS + Kotlin).
- `templates/sdk/` — `portify_pal.h`: frame telemetry (`frame_p99_ms` only after ≥30 measured deltas, never zero-filled) and health reporting the PERF gate consumes.
- `templates/cooker/` — cooker manifest runner + per-engine profiles.
- `templates/publishing/` — shell-only public repo starters (README/gitignore templates).
- `templates/re/` — reverse-engineering notes/labels starters.
- `templates/conformance/` — own legal HTML5 fixture (synthetic media) for template conformance.
- `templates/HANDOFF.template.md`, `templates/MEMORY.template.md` — stamped into new projects by `init` ([`commands/init.mjs:354`](../../commands/init.mjs)).
- `assets/dashboard.template.html` — offline single-file dashboard rendered by `report`.

Note: there is deliberately no `templates/CONTEXT.md` — anything placed under `templates/` risks being copied into generated projects, so this card is the shelf contract instead.

## If you change this

- Hits: template README claim markers, conformance fixture/scenario, `commands/init.mjs` and [`commands/template.mjs:268`](../../commands/template.mjs) wiring, claims lint, and every already-copied shell in the wild (state non-retroactivity in the changelog). Adding a shell without naming it here fails the structure gate.
- Does not hit: CLI gate semantics — a better shell still has to pass the same matrix on a physical device.

## Surfaces

Agents scaffolding ports, users importing their legal game copy into a shell, conformance runs. See: [../../references/stubbing-kit.md](../../references/stubbing-kit.md), [../../references/runtime-conformance.md](../../references/runtime-conformance.md), [../../references/publishing.md](../../references/publishing.md).
