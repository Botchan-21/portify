# Cooker Recipes per Engine

Official recipes for the asset transforms field ports kept rewriting
by hand. Execution of transcodes stays with external tools (registry
T0-T2); Portify owns the manifest, the honesty labels, and the
verification that the cooked output's indexes describe its contents
(`verify.container-index`).

## Ren'Py: loose files, no RPA in APK

- Unpack `.rpa` archives into loose files under `assets/game/`
  (Ren'Py `noarchive` layout). Android does not index `.rpa` inside
  the APK; shipping one is a `verify.container-index` failure unless
  `packaging.container_index.renpy_rpa_reason` declares evidence.
- Recompile `.rpyc` with the exact Ren'Py version in the shell.
- Voice/music: transcode to Opus/Vorbis at the tier bitrate; keep the
  original file names so script references resolve.

## Godot: sparsepck regeneration

- After any script or asset patch, regenerate `assets.sparsepck`
  from the final file set. A stale index size is a
  `verify.container-index` failure naming the file and both sizes.
- Zip cook: store already-compressed media, deflate text/scripts;
  never recompress `.so` (16 KB mmap alignment).

## Voice transcode (all engines)

- WAV banks above the tier `uncompressed_audio_warn_mb` transcode to
  Vorbis/Opus; record codec + bitrate in the cook manifest.
- Video VP9/Theora/AV1 on weak SoCs is a VIDEO-gate checklist item
  (`doctor.asset-risk-checklist`); H.264 hardware decode is the
  default target.

## Manifest profile

`templates/cooker/profiles.json` carries the per-engine profile the
cook manifest references. A cooked tree is not trusted until
container-index verification passes on the final APK and a
smoke-boot receipt exists for the same APK sha.
