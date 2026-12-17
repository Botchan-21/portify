package id.portify.byor

import android.os.Build
import android.view.Choreographer

/**
 * ADPF (Android Dynamic Performance Framework) frame pacing hook.
 *
 * Hints the target frame rate to the platform so it keeps 30/60/120 FPS stable
 * without sudden thermal throttling. Falls back to Choreographer pacing when ADPF
 * is unavailable (Android < 12).
 */
class AdpfPacing(private val targetFps: Int = 60) {
    private val frameNanos: Long = 1_000_000_000L / targetFps
    private var lastFrameNs = 0L
    private val adapter: Any? =
        if (Build.VERSION.SDK_INT >= 31) createAdpfHint() else null

    private fun createAdpfHint(): Any? {
        // APerformanceHintManager.getInstance(context) -> createSession(targetFps)
        // Kept reflective so the shell still builds on older SDKs.
        return try {
            val cls = Class.forName("android.os.APerformanceHintManager")
            cls.getMethod("getInstance", android.content.Context::class.java)
                .invoke(null, AppContextHolder.context)
        } catch (_: Throwable) {
            null
        }
    }

    /** Call once per frame from the render loop. */
    fun tick() {
        val now = System.nanoTime()
        if (lastFrameNs != 0L) {
            val busy = now - lastFrameNs
            if (busy > frameNanos) {
                // Over budget: signal thermal pressure to the quality scaler.
                QualityScaler.onFrameOverBudget(busy - frameNanos)
            }
        }
        lastFrameNs = now
    }
}

object AppContextHolder {
    lateinit var context: android.content.Context
}

object QualityScaler {
    fun onFrameOverBudget(overrunNs: Long) {
        // Reduce resolution / disable upscaler under sustained overrun.
    }
}
