# Fixed-Budget Lazy Streaming Playbook (`v0.6.0`)

Lazy streaming reduces RAM/VRAM peaks on Android devices by streaming textures, audio, and video on demand rather than loading everything into memory at boot.

## 1. Applicability Rule (Don't Fight Your Engine)

In `port-plan.json`, declare `streaming.applicability`:
- `"custom_renderer"`: Required for `static-recomp` and `decomp-reimpl` ports where `portify` owns the renderer and VFS.
- `"engine_managed"` or `"not_applicable"`: For `engine-runtime-swap` (Godot, Unity, RPG Maker WebView), use the engine's native resource streaming and mark custom streaming `not_applicable` with a reason.

```json
"streaming": {
  "applicability": "custom_renderer",
  "texture_budget_mb": 256,
  "upload_budget_kb_per_frame": 4096,
  "audio_ring_ms": 200,
  "video": { "strategy": "transcode_mp4" },
  "telemetry": ["xrun", "audio_frames", "video_frames", "tex_bytes", "frame_p99_ms"]
}
```
*(Numbers above are starting points, not universal constants — tune per device tier.)*

## 2. Why `onTrimMemory()` Is NOT Reliable

> **Android 14+ Warning:** Since Android 14 (API 34), `ComponentCallbacks2.TRIM_MEMORY_RUNNING_*` levels are **no longer dispatched** to running apps. Do **not** build your eviction policy around `onTrimMemory`.

Instead, enforce a **fixed GPU byte budget** (`texture_budget_mb`) as the primary eviction mechanism.

## 3. Texture Streaming Rules

1. **Count real GPU bytes:** Track actual allocated GPU bytes (including mipmap chains and compressed block sizes for ASTC/ETC2), not compressed file sizes on disk.
2. **Wait on GPU fences before eviction:** Never destroy a `VkImage` or `GLuint` texture that is still referenced by an in-flight command buffer/frame. Retire textures into a deferred-destroy queue gated by the frame fence.
3. **Disable mipmaps for UI:** 2D HUD, portraits, and dialog boxes without minification do not need mipmaps — disabling them saves ~25% of mipmapped texture memory.
4. **Worker decode, budgeted render-thread upload:** Decode KTX2/ASTC/PNG on a background worker thread; upload to GPU on the render thread capped at `upload_budget_kb_per_frame` (e.g., `4096 KB/frame`) to avoid frame spikes.
5. **State-based prefetch:** Use verified `PortifyTrace` / `portify_push_state` transitions (e.g., entering `battle` or `town`) to prefetch upcoming scene assets ahead of the first draw call.
6. **Measure stutter (`p95`/`p99`):** Lazy loading can **increase** frame-time stutter if eviction/upload thresholds thrash. Always benchmark `frame_p99_ms` before and after enabling streaming.

## 4. Audio Streaming Rules

- Store ring buffer capacity in **milliseconds** (`audio_ring_ms`, e.g. `200 ms`) rather than raw frames, since frame count depends on sample rate (`44100` vs `48000` Hz).
- Architecture: dedicated decoder thread reads compressed audio (`.ogg` / `.opus` / `ATRAC3+`) from VFS and writes PCM into a lock-free **SPSC ring buffer**. The `AAudio` / `Oboe` callback **only** copies from the ring buffer — zero file I/O, zero allocations, zero locks, zero logging.
- Register an `AAudio` error callback so headset plug/unplug cleanly closes and recreates the stream on a non-callback thread.

## 5. Video Streaming Rules

- **Option A (Recommended):** Transcode proprietary console containers (`PMF`/`PSMF`, `BIK`, `USM`) to standard `MP4` (H.264 + AAC) in the PC Asset Cooker, then stream via `AMediaExtractor` + `AMediaCodec`.
- **Fullscreen video:** Render directly to a dedicated `Surface`.
- **In-scene video texture:** Stream through `AImageReader` → `AHardwareBuffer` → Vulkan external image with YCbCr sampler conversion.
- Release decoder & buffers immediately on cutscene end or skip; repeat 10× in soak testing to verify zero leaks.
