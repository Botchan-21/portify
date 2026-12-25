# Console Static Recompilation Playbook (`static-recomp`)

This playbook addresses the hard realities of static recompilation (PSP, N64, PS2, Xbox 360) learned from real-world failures (such as PSP `Sol Trigger` false-positive boot passes).

## 1. Five-Step Black / White Screen Diagnosis Order

Never guess at shader or Vulkan fixes when a screen is black, white, or missing elements. Diagnose strictly in this order:

1. **Is the game thread advancing?**
   Check `PortifyHealth` heartbeat: `frame` must increment continuously. If `frame` is frozen, the bug is a deadlock, infinite loop, or unimplemented sync primitive — NOT a graphics bug.
2. **Are draw calls being issued?**
   Check `draws` in `PortifyHealth`. If `frame` increments while `draws=0`, the display list parser or HLE `sceGeListEnQueue` is broken or stubbed.
3. **Does the render target contain valid pixels?**
   Capture a frame in **RenderDoc** (desktop or Android) and inspect the color attachment right after the main geometry pass.
4. **Does the blit/present to the swapchain happen?**
   Check `present_err` and verify that the final framebuffer address (`sceDisplaySetFrameBuf`) matches the texture being presented.
5. **Is a subsequent pass overwriting the result?**
   Verify whether a Vulkan render pass with `LOADOP_CLEAR` is wiping a CPU-written VRAM region (such as decoded video or 2D sprites). **Never globally switch all passes to `LOADOP_LOAD`** — prove exact pass ordering in RenderDoc first.

## 2. Multi-Pass VRAM & Custom GPU Registers (PSP GE Example)

- **Multi-pass Render-to-Texture (RTT):** Console titles frequently render shadows, bloom, or portraits into multiple VRAM addresses (e.g., `0x04044000`, `0x04088000`, `0x040AA000`) at **half-resolution** or different pixel formats (`RGBA5551`, `RGBA4444`, `RGBA8888`). Never hardcode all `VkRenderTarget` dimensions to `480x272`. Key render targets by `(vram_addr, stride, pixel_format)`.
- **Custom GPU Registers (`TEXENV`, `FIXA`/`FIXB`):** Missing or hardcoded `GE_TFX_BLEND` (register `0xCA`) turns dialog boxes and battle UI solid white. Implement all texture function modes (`MODULATE`, `DECAL`, `BLEND`, `REPLACE`, `ADD`) and verify against reference hardware/emulator output.

## 3. HLE Guest Struct Layouts & Audio Pacing

- **Guest Memory Fidelity:** HLE functions (e.g., PSP `SceSasCore` / `libwave` ATRAC3+ voice handles) often have guest game code reading struct fields directly from guest RAM (`handle + voice*56 + 20`, stream offsets `+0xA0`, `+0xA4`, `+0xBC`). Returning `0` without populating those guest fields causes delayed null-pointer crashes on sound threads.
- **Audio Architecture:**
  - Never perform file I/O, heap allocation, mutex locking, or logging inside the `AAudio` / `Oboe` audio callback.
  - Decode on a dedicated worker thread into a lock-free **SPSC ring buffer** sized in milliseconds (`audio_ring_ms`, e.g., `200 ms`).
  - Track `AAudioStream_getXRunCount` (not just logcat strings) and report `audio_frames`, `audio_peak`, and `xrun` in `PortifyHealth`.
  - Remember: **zero underrun logs ≠ working audio** (completely silent audio has 0 underruns).

## 4. Console Video Cutscenes (PMF / PSMF)

PSP `PMF`/`PSMF` is a proprietary container wrapping **H.264 video + ATRAC3+ audio**. Android `AMediaCodec` is a decoder, **not** a PSMF demuxer.

| Option | Approach | Trade-offs |
| --- | --- | --- |
| **Option A (Recommended)** | PC Asset Cooker transcodes `PMF` → standard `MP4` (H.264 + AAC) | Simple, reliable `AMediaExtractor` + `AMediaCodec` runtime; map loop points & sync timestamps in metadata. |
| **Option B** | Custom PSMF demuxer + `AMediaCodec` (H.264) + software ATRAC3+ decoder | Faithful to original container, significantly more complex; audit decoder license. |

- Fullscreen video can render zero-copy to a dedicated `Surface`.
- In-scene video textures require `AImageReader` → `AHardwareBuffer` → Vulkan YCbCr import.
- **VIDEO Gate Requirement:** `video_frames` must increment, mid-cutscene screenshot must pass visual sanity (not blank), skip must work, decoder must be released cleanly, and game must return to gameplay — repeat 10× to catch leaks.

## 5. Stub Debt Ledger & Interpreter Fallbacks

Every HLE stub or AOT-to-interpreter fallback MUST emit a structured counter log instead of silently returning `0`:

```text
PortifyStub: fn=__sceSasConcatenateATRAC3 count=14
PortifyFallback: addr=0x08F30010 count=420
```

`portify verify` aggregates these into the **Stub Debt Ledger**. Silent stubs are the #1 reason a game "doesn't crash" while video, audio, or triggers silently fail.

## 6. Reference Parity & First-Divergence Finder

- Use a reference emulator with headless framedump capability (e.g., **PPSSPP** headless mode for PSP) driven by the **exact same input script or save state**.
- Run `portify verify --lane parity --ref-shot ref.png --port-shot port.png --out-diff diff.png` for 16×9 **block-grid SSIM** (so a single missing character or white UI box cannot be hidden by a high global average).
- Run `portify diverge --ref-dir ref_frames/ --port-dir port_frames/` to pinpoint the **first checkpoint** where the port diverges from reference hardware/emulator.
- **AI Vision Triage-Only Rule:** Never use a vision LLM as the final pass/fail judge (TempGlitch benchmark shows ~54.1% accuracy on inter-frame glitch detection vs 50% random chance). Vision models may only flag *"inspect this frame"* alongside a reference image; final decisions belong to deterministic metrics + human review.

## 7. Build Speed, Ordered Patch Queues & Mobile GPU Quirks (v0.7.0)

- **Always Compile Recompiled C++ as `Release` Even in Debug APKs:** Keep host/UI code in Debug if needed, but always compile AOT-recompiled game partitions with `-O2`/`Release` — unoptimized (`-O0`) recompiled partitions are unplayably slow (`Black-Android`).
- **Profile-Guided Optimization (PGO):** On hot vector/CPU recompilation paths (e.g., PS2 VU1), Clang PGO (`-fprofile-generate` → `-fprofile-use`) yields **+9% to +34% FPS** gains (`god-of-war-recomp`).
- **Ordered Topic-Scoped Patch Queue (`portify patch-check`):** Never hack directly on a floating upstream recompiler/SDK branch. Pin `patches.upstream_commit` in `port-plan.json`, keep one `.patch` per topic in `patches/`, list them in `patches.order[]`, and verify them in CI without needing copyrighted game files (`god-of-war-recomp`).
- **Mobile GPU & Android 17 Quirks (`patterns/mobile-gpu-quirks.json`):**
  - **Android 17+:** APK-bundled `libvulkan.so` is ignored — name your custom Vulkan shim `libvkshim.so` and use a translucent window if opaque surfaces present black.
  - **ARM Mali & Samsung Xclipse:** Never blit directly to the swapchain image (outputs solid black); always present via a Vulkan render pass with pre-rotation and 3-image **FIFO** (avoid `MAILBOX` touch flicker).
  - **Qualcomm Adreno:** Emit one `VkWriteDescriptorSet` per binding (prevents green video cutscenes), promote missing `USCALED`/`SSCALED` vertex attributes to float individually (never CPU-fallback the whole draw), and pad unsupported 3-component attributes to 4 on GPU.
  - **Env-Gated Diagnostics:** Gate verbose diagnostic dumps behind environment variables (e.g., `PORTIFY_DIAG_*`, `VITART_VK_THREAD=0`) and remove temporary logging once the bug is verified fixed.

## 8. Multi-Emulator Reference Parity

Static-recomp parity must be validated against the canonical emulator for each source platform — never a single emulator across all generations. `portify verify --lane parity --ref-emu <id>` selects the adapter preset.

| Source platform | Reference emulator(s) | Parity adapter id |
| --- | --- | --- |
| PSP | PPSSPP (headless framedump) | `ppsspp` |
| Arcade / early hardware (NES/SMS/Genesis/DOS) | MAME (state + picture + sound), DOSBox-X | `mame` / `dosbox` |
| GameCube / Wii | Dolphin (framedump) | `dolphin` |
| PS2 | PCSX2 (GS dump) | `pcsx2` |
| NDS | melonDS | `melonds` |
| 3DS | Azahar / Citra | `azahar` |
| Xbox 360 | Xenia | `xenia` |
| PS3 / PS4 | RPCS3 / orbital | `rpcs3` |
| Xbox (original) | CXBX-Reloaded | `cxxbx` |

- Always drive the reference emulator with the **exact same input script or save state** as the port.
- MAME parity (`sunset-port`, `AfterBurner2-Recomp`) requires **frame-by-frame state + picture + sound** diffs, not just a screenshot; DOS parity (`megarocket`) uses DOSBox frame-by-frame.
- Run `portify verify --lane parity --ref-shot ref.png --port-shot port.png --out-diff diff.png` for 16×9 **block-grid SSIM**, then `portify diverge --ref-dir ref_frames/ --port-dir port_frames/` to find the first divergent checkpoint.
- Keep the **AI Vision Triage-Only Rule** from §6: vision models flag *"inspect this frame"*, never final pass/fail.

## 9. Recompiler Ecosystem Notes (v3.0)

- **ReXGlue SDK** is the emerging standard for Xbox 360 → Android/PC static recomp (successor pattern to `XenonRecomp`); prefer it for new 360 ports.
- **`ps3recomp`** composites Cell PPU+SPU → C++ plus RSX → Vulkan/DX12; treat PS3 as `planned`/`catalogued` in `patterns/recomp-ecosystem.json` (upstream work exists; Portify has no PS3 adapter).
- **`DolRecomp` / `RecompCore`** formalize the GameCube/Wii AOT path (`.dol` / `.rel` executables) with Dolphin as the parity oracle.
- **`PortableKit`** (SDL3 + Vulkan) is the modern PSP portable shell; pair with PPSSPP parity and PGO.
- Never claim "100% recompiled" from an AI assertion — track deterministic coverage via `portify re progress` (`schemas/recomp-progress.schema.json`, `total_functions` / `recompiled_functions` / `verified_functions` / `fallback_functions` / `overlays[]`). A rising `fallback_functions` count between commits is a regression.

