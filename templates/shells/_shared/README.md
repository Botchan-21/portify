# Shared Android Shell Templates

- **`DirectZipImporter.kt`** — Standardized `importFrom()` for Direct-Import-by-Default Android shells:
  - Streams archives via 64 KB `ZipInputStream` (safe for 2.5 GB+ ZIPs on 4 GB RAM devices)
  - Case-insensitive marker discovery (`resources/app/dist/`, `www/`, `gamedata/`, `game/`) — never hardcodes versioned root folders
  - Optional `portify-pack-manifest.json` / `cooked-manifest.json` support
  - `StatFs` space check, Zip Slip canonical-path guard, `stagingDir` atomic swap, and save preservation (`www/save`, `saves`, `save`)
