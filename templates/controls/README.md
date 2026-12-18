# Portify Touch & Pinch-to-Zoom Control Templates

Use these templates when porting **touch-first** or **PC-to-mobile** games (`direct-touch`, `trackpad-cursor`, or `hybrid` paradigms in `controls.json`) instead of forcing a virtual gamepad overlay:

- **`TouchZoomOverlay.kt`** — Android `FrameLayout` wrapper for Unity, Godot, SDL3, and native ports:
  - 2-finger pinch-to-zoom (`1.0x`–`3.0x`) + 2-finger pan
  - Inverse coordinate remapping (`remapToGameCoords`) so clicks stay accurate while zoomed
  - `DIRECT_TOUCH` and `TRACKPAD_CURSOR` (`SOURCE_MOUSE` / `TOOL_TYPE_MOUSE`) modes
  - 2-finger tap -> right-click callback, plus `resetZoom()` (`1x`)
- **`portify-touch-zoom.js`** — Drop-in WebView / RPG Maker MV-MZ / HTML5 helper:
  - 2-finger pinch-to-zoom (`1.0x`–`3.0x`) + 2-finger pan with CSS transform
  - `PortifyTouchZoom.remapClientToCanvas(x, y)` inverse coordinate helper
  - Auto-hiding floating `1x` reset button (>= 48dp) + 2-finger tap right-click (`contextmenu`)
