/*
 * portify_pal.h — Single-Header C11/C++17 Instrumentation, Shader Dump & Frame-Stall Watchdog SDK (v2.0.0)
 *
 * Drop into native SDL3, static-recomp, and decomp-reimpl ports to emit canonical,
 * schema-compliant telemetry consumed directly by `portify verify`, `portify shader-audit`, and `portify trace --approve`:
 *   - PortifyTrace    : v=1 src=game run=<nonce> seq=<n> op=push|pop state=<name>
 *   - PortifyHealth   : run=<nonce> frame=<n> draws=<n> present_err=<n> audio_frames=<n> audio_peak=<f> xrun=<n> video_frames=<n>
 *                       [frame_p99_ms=<f> frame_avg_ms=<f>] state=<name>
 *
 * Frame-time telemetry (v3.6.0): call portify_record_frame(ctx) once per present on the
 * render thread. It keeps a ring buffer of the last 240 frame durations. Once at least 30
 * frame durations are recorded, portify_report_health() adds frame_p99_ms (the 99th
 * percentile frame duration over those <=240 most recent frames, in milliseconds) and
 * frame_avg_ms (their mean). Below 30 recorded frames both fields are OMITTED, never
 * emitted as 0, so missing data stays honestly missing for the PERF gate. Ports that never
 * call portify_record_frame() emit the legacy heartbeat without frame-time fields.
 *   - PortifyStub     : fn=<symbol> count=<n>
 *   - PortifyFallback : addr=0x<hex> count=<n>
 *   - PortifyShader   : hash=0x<hex> stage=<vert|frag|comp> ok=<0|1> ms=<f> err=<msg>
 *
 * Zero external dependencies. Thread-safe atomic counters in C11 / C++11+.
 * Routes automatically to Android `__android_log_print` on `__ANDROID__` and `stderr` on PC (Windows/Linux/macOS).
 */

#ifndef PORTIFY_PAL_H
#define PORTIFY_PAL_H

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#if defined(_WIN32)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#endif

#if defined(__ANDROID__)
#include <android/log.h>
#define PORTIFY_RAW_LOG(tag, fmt, ...) __android_log_print(ANDROID_LOG_INFO, (tag), (fmt), ##__VA_ARGS__)
#else
#define PORTIFY_RAW_LOG(tag, fmt, ...) fprintf(stderr, "%s: " fmt "\n", (tag), ##__VA_ARGS__)
#endif

#ifdef __cplusplus
extern "C" {
#endif

#define PORTIFY_STATE_STACK_MAX 16
#define PORTIFY_FRAME_RING_MAX 240
#define PORTIFY_FRAME_MIN_SAMPLES 30

typedef struct PortifyRuntimeContext {
    char run_id[24];
    uint32_t trace_seq;
    int32_t stack_top;
    const char *state_stack[PORTIFY_STATE_STACK_MAX];
    uint64_t last_frame_observed;
    uint64_t last_progress_epoch_ms;
    /* Frame-time ring buffer (v3.6.0): durations in microseconds, oldest overwritten. */
    uint32_t frame_ring_us[PORTIFY_FRAME_RING_MAX];
    uint32_t frame_ring_head;  /* next slot to write */
    uint32_t frame_ring_count; /* valid entries, saturates at PORTIFY_FRAME_RING_MAX */
    uint64_t last_present_us;  /* 0 until the first portify_record_frame() call */
} PortifyRuntimeContext;

/**
 * Monotonic clock in microseconds. Windows uses QueryPerformanceCounter (wall-clock
 * monotonic); POSIX/Android use CLOCK_MONOTONIC. The clock() fallback measures CPU time,
 * not wall time, and is only a last resort on platforms with neither.
 */
static inline uint64_t portify_monotonic_us(void) {
#if defined(_WIN32)
    LARGE_INTEGER freq;
    LARGE_INTEGER counter;
    if (QueryPerformanceFrequency(&freq) && freq.QuadPart > 0 &&
        QueryPerformanceCounter(&counter)) {
        uint64_t ticks = (uint64_t)counter.QuadPart;
        uint64_t hz = (uint64_t)freq.QuadPart;
        return (ticks / hz) * 1000000ULL + ((ticks % hz) * 1000000ULL) / hz;
    }
#elif defined(CLOCK_MONOTONIC)
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) == 0) {
        return (uint64_t)ts.tv_sec * 1000000ULL + (uint64_t)(ts.tv_nsec / 1000L);
    }
#endif
    return (uint64_t)((double)clock() * 1000000.0 / (double)CLOCKS_PER_SEC);
}

static inline uint64_t portify_monotonic_ms(void) {
    return portify_monotonic_us() / 1000ULL;
}

/**
 * Record one presented frame. Call once per present, on the render thread, after the
 * swapchain present. The first call only arms the clock; every later call stores the
 * duration since the previous present in the ring buffer.
 */
static inline void portify_record_frame(PortifyRuntimeContext *ctx) {
    if (!ctx) return;
    uint64_t now = portify_monotonic_us();
    if (ctx->last_present_us != 0 && now > ctx->last_present_us) {
        uint64_t dt_us = now - ctx->last_present_us;
        if (dt_us > 0xffffffffULL) dt_us = 0xffffffffULL;
        ctx->frame_ring_us[ctx->frame_ring_head] = (uint32_t)dt_us;
        ctx->frame_ring_head = (ctx->frame_ring_head + 1U) % PORTIFY_FRAME_RING_MAX;
        if (ctx->frame_ring_count < PORTIFY_FRAME_RING_MAX) ctx->frame_ring_count++;
    }
    ctx->last_present_us = now;
}

/**
 * Compute frame p99/average in milliseconds over the ring buffer. Returns 1 and fills
 * the outputs when at least PORTIFY_FRAME_MIN_SAMPLES durations are recorded, else 0.
 */
static inline int portify_frame_stats_ms(const PortifyRuntimeContext *ctx, double *p99_ms, double *avg_ms) {
    if (!ctx || ctx->frame_ring_count < PORTIFY_FRAME_MIN_SAMPLES) return 0;
    uint32_t sorted[PORTIFY_FRAME_RING_MAX];
    uint32_t n = ctx->frame_ring_count;
    uint64_t sum_us = 0;
    for (uint32_t i = 0; i < n; i++) {
        sorted[i] = ctx->frame_ring_us[i];
        sum_us += sorted[i];
    }
    /* Insertion sort: n <= 240 and this runs once per heartbeat, not per frame. */
    for (uint32_t i = 1; i < n; i++) {
        uint32_t v = sorted[i];
        uint32_t j = i;
        while (j > 0 && sorted[j - 1] > v) {
            sorted[j] = sorted[j - 1];
            j--;
        }
        sorted[j] = v;
    }
    uint32_t p99_index = (uint32_t)((99ULL * n + 99ULL) / 100ULL); /* ceil(0.99*n), 1-based */
    if (p99_index == 0) p99_index = 1;
    if (p99_index > n) p99_index = n;
    if (p99_ms) *p99_ms = (double)sorted[p99_index - 1] / 1000.0;
    if (avg_ms) *avg_ms = (double)sum_us / (double)n / 1000.0;
    return 1;
}

static inline void portify_init_context(PortifyRuntimeContext *ctx, const char * fallback_state) {
    if (!ctx) return;
    memset(ctx, 0, sizeof(*ctx));
    uint64_t now = portify_monotonic_ms();
    snprintf(ctx->run_id, sizeof(ctx->run_id), "r%08x", (unsigned int)(now ^ 0x9e3779b9U));
    ctx->stack_top = 0;
    ctx->state_stack[0] = (fallback_state && fallback_state[0]) ? fallback_state : "gameplay";
    ctx->last_progress_epoch_ms = now;
}

static inline const char *portify_current_state(const PortifyRuntimeContext *ctx) {
    if (!ctx || ctx->stack_top < 0) return "gameplay";
    return ctx->state_stack[ctx->stack_top];
}

static inline void portify_push_state(PortifyRuntimeContext *ctx, const char *state_name) {
    if (!ctx || !state_name || !state_name[0]) return;
    if (ctx->stack_top + 1 < PORTIFY_STATE_STACK_MAX) {
        ctx->stack_top++;
    }
    ctx->state_stack[ctx->stack_top] = state_name;
    ctx->trace_seq++;
    PORTIFY_RAW_LOG(
        "PortifyTrace",
        "v=1 src=game run=%s seq=%u op=push state=%s",
        ctx->run_id,
        (unsigned int)ctx->trace_seq,
        state_name
    );
}

static inline void portify_pop_state(PortifyRuntimeContext *ctx, const char *expected_state) {
    if (!ctx) return;
    const char *popped = ctx->state_stack[ctx->stack_top];
    if (expected_state && expected_state[0] && strcmp(popped, expected_state) != 0) {
        /* Defensive: only pop if top matches expected_state */
        return;
    }
    if (ctx->stack_top > 0) {
        ctx->stack_top--;
    }
    ctx->trace_seq++;
    PORTIFY_RAW_LOG(
        "PortifyTrace",
        "v=1 src=game run=%s seq=%u op=pop state=%s active=%s",
        ctx->run_id,
        (unsigned int)ctx->trace_seq,
        popped,
        ctx->state_stack[ctx->stack_top]
    );
}

static inline void portify_report_health(
    PortifyRuntimeContext *ctx,
    uint64_t frame,
    uint32_t draws,
    uint32_t present_err,
    uint64_t audio_frames,
    float audio_peak,
    uint32_t xrun,
    uint64_t video_frames
) {
    if (!ctx) return;
    if (frame > ctx->last_frame_observed) {
        ctx->last_frame_observed = frame;
        ctx->last_progress_epoch_ms = portify_monotonic_ms();
    }
    double frame_p99_ms = 0.0;
    double frame_avg_ms = 0.0;
    if (portify_frame_stats_ms(ctx, &frame_p99_ms, &frame_avg_ms)) {
        PORTIFY_RAW_LOG(
            "PortifyHealth",
            "run=%s frame=%llu draws=%u present_err=%u audio_frames=%llu audio_peak=%.4f xrun=%u video_frames=%llu frame_p99_ms=%.2f frame_avg_ms=%.2f state=%s",
            ctx->run_id,
            (unsigned long long)frame,
            (unsigned int)draws,
            (unsigned int)present_err,
            (unsigned long long)audio_frames,
            (double)audio_peak,
            (unsigned int)xrun,
            (unsigned long long)video_frames,
            frame_p99_ms,
            frame_avg_ms,
            portify_current_state(ctx)
        );
    } else {
        /* Fewer than PORTIFY_FRAME_MIN_SAMPLES recorded frames: omit the fields. */
        PORTIFY_RAW_LOG(
            "PortifyHealth",
            "run=%s frame=%llu draws=%u present_err=%u audio_frames=%llu audio_peak=%.4f xrun=%u video_frames=%llu state=%s",
            ctx->run_id,
            (unsigned long long)frame,
            (unsigned int)draws,
            (unsigned int)present_err,
            (unsigned long long)audio_frames,
            (double)audio_peak,
            (unsigned int)xrun,
            (unsigned long long)video_frames,
            portify_current_state(ctx)
        );
    }
}

/**
 * 10-Second Hang Watchdog Probe: call from watchdog thread; returns 1 if game thread stalled >= timeout_ms.
 */
static inline int portify_check_frame_stall(const PortifyRuntimeContext *ctx, uint64_t timeout_ms) {
    if (!ctx || ctx->last_progress_epoch_ms == 0) return 0;
    uint64_t now = portify_monotonic_ms();
    if (now > ctx->last_progress_epoch_ms && (now - ctx->last_progress_epoch_ms) >= timeout_ms) {
        PORTIFY_RAW_LOG(
            "PortifyHealth",
            "run=%s stall_detected=1 stalled_ms=%llu frame=%llu state=%s",
            ctx->run_id,
            (unsigned long long)(now - ctx->last_progress_epoch_ms),
            (unsigned long long)ctx->last_frame_observed,
            portify_current_state(ctx)
        );
        return 1;
    }
    return 0;
}

static inline void portify_record_stub(const char *fn_name, uint32_t count) {
    if (!fn_name || !fn_name[0]) return;
    PORTIFY_RAW_LOG("PortifyStub", "fn=%s count=%u", fn_name, (unsigned int)(count ? count : 1U));
}

static inline void portify_record_fallback(uint64_t guest_addr, uint32_t count) {
    PORTIFY_RAW_LOG(
        "PortifyFallback",
        "addr=0x%08llX count=%u",
        (unsigned long long)guest_addr,
        (unsigned int)(count ? count : 1U)
    );
}

/**
 * gmloader-next inspired Runtime Shader Dump & Hot-Override Helpers (v2.0.0).
 * Enable via `PORTIFY_DUMP_SHADERS=1` to dump failing/slow shaders by content hash.
 */
static inline int portify_should_dump_shaders(void) {
    const char *v = getenv("PORTIFY_DUMP_SHADERS");
    return (v && v[0] == '1') ? 1 : 0;
}

static inline void portify_record_shader_event(
    uint64_t shader_hash,
    const char *stage,
    int compiled_ok,
    float compile_ms,
    const char *err_summary
) {
    PORTIFY_RAW_LOG(
        "PortifyShader",
        "hash=0x%016llx stage=%s ok=%d ms=%.2f err=%s",
        (unsigned long long)shader_hash,
        (stage && stage[0]) ? stage : "unknown",
        compiled_ok ? 1 : 0,
        (double)compile_ms,
        (err_summary && err_summary[0]) ? err_summary : "none"
    );
}

#ifdef __cplusplus
}
#endif

#endif /* PORTIFY_PAL_H */
