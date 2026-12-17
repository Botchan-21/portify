package id.portify.byor

/**
 * Optional libadrenotools Turnip driver selector hook.
 *
 * Only load Turnip per-app when the stock Adreno driver caps out (feature gaps /
 * false GL/VK version detection). Keep a driver auto-rollback path and a stock
 * driver profile for titles that need vendor quirks.
 */
object DriverSelector {
    // AAR: org.libadrenotools:... (add via gradle in the real shell project)
    private val turnipEnabled = java.util.concurrent.atomic.AtomicBoolean(false)

    fun setTurnipEnabled(enabled: Boolean) {
        turnipEnabled.set(enabled)
    }

    fun isTurnipEnabled(): Boolean = turnipEnabled.get()

    /**
     * Native hook: called from JNI_OnLoad of the Vulkan layer before vkCreateInstance.
     * Returns the driver directory to load (or null for stock).
     */
    fun driverDirOrNull(): String? = if (turnipEnabled.get()) "turnip" else null
}
