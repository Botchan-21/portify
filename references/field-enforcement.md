# Playbook: Field-proven enforcement (v3.10.0)

Portify 3.10.0 closes the gaps a real end-to-end RPG Maker MV port exposed:
standards that existed in playbooks but were not enforced by the pipeline,
templates that touch the player but were missing or unsafe, and a device
lane that assumed the phone was free to disturb.

## Phase 0 baseline (verified 2026-12-22, Portify 3.9.0 tree)

- `npm test`: 82/82 passed.
- `npm run selftest`: 50/50 caught.
- `node scripts/replay-corpus.mjs`: 25/25 passed.

## Sabotage contracts written before implementation

Each of these was red on the 3.9.0 tree and must be green before release:

1. A project declaring `localization.mode: "translated"` without
   `localization.json` passed `validate`/`verify`. A project with no
   localization declaration at all also passed; the pipeline could not
   distinguish "not translated" from "translation skipped".
2. `portify loc verify` returned `PASSED` with `human_signoff` unapproved
   and pass 2/3 still `pending`.
3. The deterministic validator read the RPG Maker control code `\c[14]` as
   an unclosed BBCode tag named `14` (false positive).
4. `portify doctor --source` did not flag NW.js `require('fs')` calls in
   RPG Maker MV plugins, the pattern behind WebView autosave crashes.
5. `portify verify --lane adb --launch` force-stopped and launched the
   target (and cleared logcat) even when another app was in the
   foreground on a daily-use device.

## Honest limits (apply to the whole release)

- Pass-context evidence (`context_id` per pass) is self-declared. It makes
  a fake 3-pass process explicit and auditable; it does not prove context
  separation cryptographically.
- The RPGMV storage bridge, floating joystick template, and RPGMV
  localization extractor are proven by synthetic fixtures and unit
  harnesses only. Real game/player pilots are `UNMEASURED` until a real
  port consumes them.
- The doctor NW.js scan is pattern-based text matching: matches inside
  comments/strings can be false positives, and dynamically constructed
  `require` calls can be missed.
- Font pixel metrics are only as accurate as the font data that can be
  read deterministically; unreadable fonts keep estimated metrics, and
  receipts say so.
- Projects that previously passed through these gaps become `INCOMPLETE`
  or `FAILED` until the localization declaration, signoff, and pass
  evidence are supplied. That is the point of the release.
- No new verification-matrix gate is added; localization becomes required
  checks inside the existing gates.
