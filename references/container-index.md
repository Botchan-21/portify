# Container-Index & Boot Honesty (3.10.1)

Field report: two bundled ports (Ren'Py, Godot) passed
`verify --lane headless` and force-closed on device. Both causes were
container indexes disagreeing with contents. 3.10.1 closes that class.

## verify.container-index (required, headless Android)

- ZIP/APK: central directory must parse fully (no silent truncation),
  local headers must agree with central records (name/method/CRC/
  sizes), duplicates are named, offsets/sizes stay in bounds. CRC is
  verified for stored + critical entries; `--deep` inflates and
  CRC-checks every entry.
- Godot `assets.sparsepck`: every indexed file must exist in the APK
  with the indexed size. A stale size after patching fails by name
  with both sizes. Embedded `.pck` entries must stay in bounds;
  encrypted packs are refused by name (BLOCKED_PROVEN).
- Ren'Py `.rpa` inside the APK fails: Android does not index it.
  Ship loose files, or declare
  `packaging.container_index.renpy_rpa_reason` with evidence.
- Bundled mode no longer skips APK contents. Headless Android
  without `--apk` is INCOMPLETE, never PASSED without the artifact.

## Boot honesty

Headless receipts carry `boot: "untested"` until a device-lane
receipt for the same APK sha proves alive + clean crash buffer.
Terminal label: `PASSED (headless; boot untested)`.

`verify --lane adb --install <apk> --smoke [--tap x,y;x,y]` installs
(foreground guard applies), launches, waits, checks the process,
captures screenshot + logcat, classifies known engine crash patterns
(Ren'Py LabelNotFound/tokenizer, Godot sparsepck, UnsatisfiedLinkError)
into a named diagnosis with a repair hint, and updates BOOT bound to
the APK sha. VISUAL/INPUT judgement still needs a human.

## Localization coverage (schema 1.2)

`chunks[]` represent dialogue-scale strings per source file with
per-chunk pass evidence; `loc.coverage` requires represented +
declared not_applicable >= detected strings, else INCOMPLETE.
`text_images[]` audits text-bearing images in the gate. Extractors:
`loc extract --engine renpy|godot|rpgmv`. Migration 1.1 -> 1.2 never
invents evidence or coverage.

## Patch bundles

`portify patch create --apk <final.apk> --entries <dir> --out <bundle>`
and `patch apply` (plus standalone `apply.mjs` in the bundle).
Non-native entries + indexes only; wrong APK sha is refused;
resigning happens at the destination with the owner's keystore.
A patched APK must pass full verify + smoke-boot before any claim.

## Honest limits

Parsers read indexes, not runtimes. Ren'Py loose-files rule and crash
patterns come from field reports; real game/device pilots are
UNMEASURED (`metrics/pilot-3.10.1.json`). Smoke-boot is mock-adb
proven. Coverage is only as good as the extractor; dynamic runtime
strings must be declared. No new matrix gate; no BETA/STABLE claim.
