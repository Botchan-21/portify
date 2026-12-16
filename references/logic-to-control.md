# Logic-to-Control & Simulator Playbook

Load this playbook during **Phase 6 (Controls & Simulator)**.

## 1. The Four-Stage State Verification Rule
AI may propose candidate game states, but **only verified runtime hooks may switch control layouts**. Guessing from symbol/function names alone is forbidden.

1. **Static Analysis:** Locate state enums, main-loop switch statements, input polling functions, and menu/inventory/dialog entry points → emit candidate states.
2. **Runtime Trace:** Instrument candidates with lightweight logging while a human plays through every game mode.
3. **Human Confirmation:** Correlate logged transitions with actual on-screen states.
4. **Explicit Hook Stack:** Insert explicit API calls at verified transitions:
   ```c
   portify_push_state(PF_INVENTORY); // pushed when inventory opens
   portify_pop_state(PF_INVENTORY);  // popped when inventory closes
   ```

- States form a **stack** (`gameplay -> inventory -> confirm_dialog`).
- Unknown states fall back to a safe generic layout.
- For `binary_only` ports or Phase 1–2 builds where native state hooks are not yet wired (`hook_verified: false`), ship a **Manual Layout Switcher** so the game is immediately playable without guessing broken state hooks.

### Manual Layout Switcher UX Checklist (Unverified Runtime Tier)
- Place a compact, low-opacity switcher pill (e.g., `Full | Dialog | Menu`) anchored inside the top safe area, clear of notches and gameplay HUD.
- Keep touch target `>= 48 dp` tall (or a single `>= 48 dp` gear/cycle button that opens a quick preset bar).
- Release all active virtual inputs immediately when the user switches layout presets (anti-sticky-input).
- Automatically hide the switcher pill alongside touch controls when a physical Bluetooth/USB gamepad is active.
- Log candidate state transitions via `PortifyTrace` in parallel so `portify trace --approve` can upgrade the port to verified hooks later.

### Canonical `PortifyTrace` Log Specification
Emit structured log lines with tag `PortifyTrace` (via Android `Log.i("PortifyTrace", ...)` or WebView `console.log("PortifyTrace: ...")`):
```text
PortifyTrace: v=1 src=game run=<nonce> seq=12 op=push state=battle
PortifyTrace: v=1 src=game run=<nonce> seq=13 op=pop state=battle
```
- **Only `src=game` entries may flip `hook_verified: true`** via `portify trace --approve`. Shell/Activity lifecycle logs (`src=shell`) are ignored for approval.
- Matching is **exact** (`state` must equal the exact key in `controls.json` or a non-`TBD` `hook_symbol`—substring matching is forbidden).

## 2. Genre-Aware Control Strategy (Avoid Generic Gamepad Clutter)
- **Console Action/RPG → Mobile:** Context-aware buttons (e.g., show Reload/Interact only in valid state), direct touch in menus/inventory, optional `FF>>` hold button.
- **PC RTS / Point-and-Click / Card → Mobile:** Use `direct-touch` (tap = left click, long-press / two-finger = right click, pinch = zoom, drag = box select) instead of a virtual stick.
- **PC FPS / TPS → Mobile:** Hybrid `drag-zone` (right half direct touch look/aim) + left floating `stick` + `radial` wheel for keyboard hotkeys (`1–9`).
- **Mobile → PC (Reverse Pivot):** Map the same `actions[]` via `desktop_bindings` (Keyboard + Mouse + Gamepad), disable touch overlays, and enable keyboard/gamepad UI focus navigation.

## 3. Runtime Safety Rules (APK)
1. **Pointer Locking:** Lock each active finger/pointer ID to one control until pointer-up.
2. **Anti-Sticky-Input:** Release all active virtual inputs whenever the state stack changes.
3. **Hardware Gamepad Auto-Hide:** Automatically hide touch overlays when a physical Bluetooth/USB gamepad sends input.
4. **Canvas Tap Guard:** Respect per-state `canvas_touch_enabled` (`false` when virtual buttons alone should drive gameplay; `true` for direct-touch menus/RTS).
5. **Ergonomics Floor:** Every interactive touch target must be `>= 48 dp`, non-overlapping, and inside the safe area. Validate in `portify-dashboard.html` and confirm on a real phone.
6. **Unbuffered Touch & Lift-Loss Isolation (v0.7.0):**
   - Call `requestUnbufferedDispatch()` on the touchscreen input handler to minimize touch-to-photon latency (`melonDS-android`).
   - Enforce **pointer lift-loss isolation** (`lost_lift_isolation: true` in `controls.json`): if a pointer loses its `ACTION_UP` event, it must never hijack or drag the opposite virtual stick (`ShaolinMonks-Android`).
   - Support simultaneous multi-touch across multi-button views (`melonDS-android`).
7. **Dual-Source Gyro & Hardware-Quirk Remapping (v0.7.0):**
   - Support `gyro_mode: "dual_source"` (phone gyro during touch play, DS4/DualSense gyro when a controller is active — `Black-Android`).
   - Map exotic console hardware inputs (e.g., DualSense/DS microphone blow, touchpad swipe) to standard actions via `hardware_quirk_mappings[]` in `controls.json` (`SoS-PS5`).
