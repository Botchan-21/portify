# 3-Pass Localization Playbook (`portify loc`, v0.6.0)

This playbook defines how to translate games (especially non-Latin scripts such as Japanese Shift-JIS/CP932, Chinese GBK/UTF-8, or Korean EUC-KR into Roman-script languages like English or Indonesian) with deterministic engineering validation and human literary signoff.

> **Copyright & Git Hygiene (Core Invariant 6):** Original game scripts are copyrighted content. Keep `localization.json` and extracted scripts inside the per-game workspace (`ports/<game-id>/`, `.gitignore`d) — **never commit commercial game scripts to the `portify` repository**.

## 1. The 3-Pass Workflow

| Pass | Role | Goal | Context Rule |
| --- | --- | --- | --- |
| **Pass 1** | Story & Context Draft | Read full scene context, build `glossary[]` and `character_voices[]`, produce accurate literal draft preserving all control tokens. | Translator context |
| **Pass 2** | Naturalization & Voice | Eliminate stiff/unnatural phrasing ("translationese"), align each speaker's register (`character_voices`), enforce `glossary[]`, fit pixel box width. | Editor context |
| **Pass 3** | Independent Player LQA | Experience the translation as a player, checking pacing, emotional tone, UI line breaks, and context fit. | **Separate agent/context** from Pass 1/2 |

### `pass3_layout_lqa` vs `in_game_playtest`
- Set `"pass3_mode": "pass3_layout_lqa"` when Pass 3 only inspects dialog-box simulations / pixel metrics.
- Set `"pass3_mode": "in_game_playtest"` **ONLY** when Pass 3 reviews actual screenshots captured from the running game.
- **Human Signoff:** Deterministic checks cannot judge prose beauty or humor. `human_signoff.approved: true` is mandatory before declaring localization complete.

## 2. Engineering Strategies by Port Type

| Port Type | Recommended Text & Font Strategy |
| --- | --- |
| **Source Code Available** (`decomp-reimpl`, `engine-rebuild`) | External UTF-8 string table + **FreeType / HarfBuzz** proportional rendering. |
| **Engine Runtime Swap** (Godot, RPG Maker MV/MZ, Unity) | Native engine localization (`.po`/CSV, plugin translation tables, UTF-8 TTF/OTF font swap). |
| **Static Recomp / Binary Patch** (PSP, PS2, N64) | Hook the text-drawing function (e.g., `sceFont` / custom bitmap font renderer) to inject a **Variable-Width Font (VWF)** + glyph width table, or repoint string pointers to expanded memory when `max_bytes` is too tight. |

> **Never guess text expansion ratios:** Do not assume fixed multipliers. Measure exact **pixel width** (`box.width_px`) and line count (`box.max_lines`) using the game's actual font glyph width table (`fonts.<name>.glyph_widths`) and the longest allowed player name (`longest_player_name`).

## 3. Deterministic Validation (`portify loc verify`)

```bash
# Initialize localization.json in your per-game workspace
node <portify-dir>/bin/portify.mjs loc init --project ports/<game-id> --from ja --to id

# Run all 8 deterministic checks and generate receipts/gate-loc.json
node <portify-dir>/bin/portify.mjs loc verify --project ports/<game-id>
```

`portify loc verify` enforces 8 deterministic rules:
1. **Token Multiset & Paired Tag Order:** Control tokens (`{player_name}`, `%s`, `\n`, `<color=...>...</color>`) match source counts and remain properly nested.
2. **Encoding & Glyph Coverage:** Every rendered character matches the target font's `allowed_charset_regex`.
3. **Pixel Width & Line Count:** Every visible line fits within `box.width_px` and `box.max_lines` after substituting `longest_player_name`.
4. **Byte Budget (`max_bytes`):** Enforced when overwriting fixed-size binary slots (`max_bytes !== null`).
5. **Glossary Consistency:** Source glossary terms map to approved target terms.
6. **Completeness:** Zero empty or untranslated strings.
7. **Source Staleness (`source_sha256`):** Detects if upstream game script changed after translation.
8. **Target Hash Binding (`target_sha256`):** Editing `target` after Pass 3 invalidates the signoff until re-reviewed and re-hashed.

## 4. Enforcement (v3.10.0)

Localization is a required gate, not an optional file:

- `port-plan.json` must declare `localization`: `{"mode":"translated",
  "source_language":"ja","target_language":"id"}` or
  `{"mode":"not_applicable","reason":"..."}` with a written reason.
  No declaration means `validate`/`verify` are `INCOMPLETE` — the
  pipeline cannot distinguish "not translated" from "skipped".
  `portify init --localization translated|not-applicable` writes it.
- `validate`, `verify` (every lane), and `loc verify` share one gate
  (`lib/loc-gate.mjs`) that recomputes from the current
  `localization.json`; a stale `gate-loc.json` never passes a changed
  file. Required checks: `loc.declaration`, `loc.deterministic-rules`,
  `loc.passes-complete`, `loc.human-signoff`, `loc.context-separation`.
- Without named human signoff, `loc verify` is `INCOMPLETE` (exit 3).
  Passes not all `done` fail. There is no flag that prints `PASSED`
  without the human.
- Schema 1.1 records per-pass `pass_evidence`
  (`context_id`/`actor`/`at`/`target_sha256`): pass 2 context differs
  from pass 1, pass 3 from both, timestamps ordered, pass 3 hash bound
  to the final target. Missing evidence is `INCOMPLETE`; violating
  evidence fails. `context_id` is self-declared — auditable, not
  cryptographic proof. `portify migrate` upgrades 1.0 files and never
  invents evidence.
- Claims lint: "localization complete" / "fully localized" requires a
  `gate-loc.json` PASSED receipt hash-bound to the current
  `localization.json` with named signoff.

## 5. Extraction (v3.10.0)

```bash
portify loc extract --engine rpgmv --source <game-dir> --project ports/<game-id>
```

Reads `Translations.json` tables, map/common-event text (speaker and
scene preserved), database name/description/profile/note fields, and
`System.json` terms from the user's own copy. Entries start with all
passes `pending`; extraction is not translation. Box metrics come
from the game window configuration when readable. Glyph widths are
read from the bundled game font (TTF/OTF/WOFF1, zero-dependency)
when parseable — `fonts.main.metrics_source: "font-file"` — and stay
`estimated` with a written note otherwise (WOFF2/TTC unsupported).
Kerning/shaping are not modeled. Real-game pilot: `UNMEASURED`.
Ren'Py extraction is out of scope until a real project needs it.
