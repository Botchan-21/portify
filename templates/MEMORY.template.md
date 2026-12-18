# MEMORY — <Game Title>

Curated, long-lived technical facts, architectural decisions, and constraints for this port.

## Architectural Decisions
- **Selected Path:** `<static-recomp | decomp-reimpl | engine-runtime-swap | engine-rebuild | embedded-emulator | lazy-jit-hybrid | direct-isa-shim | hybrid-recomp-emu | compat-layer | managed-vm-relocation | oracle-guided-reimpl | guest-os-virtualization | remote-stream | pivot-delta>` (registry: `patterns/path-registry.json`)
- **Packaging Mode:** `<decoupled-shell | bundled-standalone>`
- **Package Name & Keystore:** `<com.example.port>` (signing key backed up externally; never rotate)
- **Graphics Backend:** `<Vulkan | GLES 3.0>`

## Verified Game Facts
- **Code Origin & License:** `<origin / license>`
- **Resolution & Aspect Ratio:** `<e.g. 480x272 or 800x600 4:3>`
- **Fixed Timestep / Frame Lock:** `<e.g. 30 FPS physics tied to vblank>`
- **Verified Control States:** `<e.g. gameplay, menu, inventory, dialog>`

## Third-Party Dependencies & Stubs
- `<SDK / middleware>` -> `<stubbed via ... | arm64 verified>`
