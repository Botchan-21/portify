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

- **`portify-floating-joystick.js`** — Floating analog stick for WebView shells (v3.10.0):
  - Dynamic origin where the thumb lands, visible base + knob
  - Engage/disengage deadzone hysteresis (no boundary chatter)
  - 8-way output with sector anti-flicker hysteresis
  - Multi-touch locked by `pointerId`; a second finger cannot hijack the stick
  - Active stick survives game state changes (`stick_survives_state_change`);
    `release_all_on_state_change` releases buttons only
  - Pure logic unit-tested in the Portify suite; real-player pilot `UNMEASURED`
