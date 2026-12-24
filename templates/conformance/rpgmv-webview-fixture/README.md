# RPGMV WebView Conformance Fixture (v3.11.0)

Own synthetic fixture — no commercial game assets, no RPG Maker runtime.
It mimics the contracts the `rpgmv-webview` shell must honor: PNG through
the VFS transport into `drawImage`, trailing-moov MP4 through the range
transport, save/Continue through WebView storage, and named states for
the scenario runner and health emitter.

Assets were generated for this repo (canvas-gradient PNG via the repo PNG
encoder; `testsrc` MP4 with moov after mdat and a sine-tone OGG via
ffmpeg) and are MIT-licensed with the rest of Portify.

Deploy: copy this directory plus `portify-rpgmv-shim.js` from
`templates/shells/rpgmv-webview/` into the shell's web root, build, then:

```bash
portify template conformance --template rpgmv-webview --project .            # headless checks, runtime UNMEASURED
portify verify --project . --lane avd --package <pkg> --force-device \
  --scenario templates/conformance/rpgmv-webview-fixture/scenario-device.json
```

Headless conformance proves fixture integrity, scenario schema, shim
emitter presence, and claim markers. It does **not** prove the template
runs on AVD or physical hardware; that stays UNMEASURED until a receipt
with `device_class: avd|physical` is produced or imported
(`--import-receipt`, digest-verified, provenance-labeled).
