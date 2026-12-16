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
- For `binary_only` ports without hooks, expose a manual layout switcher (`Full`, `Dialog`, `Menu`, etc.).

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
