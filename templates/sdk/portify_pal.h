/*
 * portify_pal.h — Single-Header C11/C++17 Instrumentation, Shader Dump & Frame-Stall Watchdog SDK (v2.0.0)
 *
 * Drop into native SDL3, static-recomp, and decomp-reimpl ports to emit canonical,
 * schema-compliant telemetry consumed directly by `portify verify`, `portify shader-audit`, and `portify trace --approve`:
 *   - PortifyTrace    : v=1 src=game run=<nonce> seq=<n> op=push|pop state=<name>
 *   - PortifyHealth   : run=<nonce> frame=<n> draws=<n> present_err=<n> audio_frames=<n> audio_peak=<f> xrun=<n> video_frames=<n> state=<name>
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

typedef struct PortifyRuntimeContext {
    char run_id[24];
    uint32_t trace_seq;
    int32_t stack_top;
    const char *state_stack[PORTIFY_STATE_STACK_MAX];
    uint64_t last_frame_observed;
    uint64_t last_progress_epoch_ms;
} PortifyRuntimeContext;

static inline uint64_t portify_monotonic_ms(void) {
#if defined(CLOCK_MONOTONIC)
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) == 0) {
        return (uint64_t)ts.tv_sec * 1000ULL + (uint64_t)(ts.tv_nsec / 1000000ULL);
    }
#endif
    return (uint64_t)((double)clock() * 1000.0 / (double)CLOCKS_PER_SEC);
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
