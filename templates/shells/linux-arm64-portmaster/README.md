# Linux ARM64 PortMaster-Compatible Handheld Shell (`linux-arm64-portmaster`)

Minimal, CFW-agnostic launcher and manifest template modeled directly on [`PortsMaster/PortMaster-New`](https://github.com/PortsMaster/PortMaster-New) (`AGENTS.md` compliance).

## Mandatory Hygiene Rules
1. **LF Line Endings Only:** `.sh`, `.ini`, and `.gptk` files MUST use LF (`\n`). CRLF produces a silent black screen on Linux handhelds.
2. **Zero Symlinks & Exact `libs.aarch64/` Delta:** Ship only real files named after exact `DT_SONAME`s shown missing by `portify verify --lane headless` [test:verify.headless-elf-closure]. Never bundle `libc`, `libGL`, `libEGL`, `libGLESv2`, or `libSDL2`.
3. **exFAT-Safe Saves:** Always use `bind_directories` / `bind_files` rather than raw symlinks so saves survive Batocera and exFAT SD cards.
4. **Controls Compilation:** Generate `portname.ini` deterministically from `controls.json` via:
   ```bash
   portify export-controls --project . --format gptokeyb2 --out shell/portname/portname.ini
   ```
5. **Licenses & Size:** Place one upstream `LICENSE.<component>.txt` per bundled component in `licenses/` and keep individual files under 90 MB.
