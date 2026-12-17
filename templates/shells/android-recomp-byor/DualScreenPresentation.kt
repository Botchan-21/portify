package id.portify.byor

import android.app.Presentation
import android.content.Context
import android.hardware.display.DisplayManager
import android.view.Display
import android.view.View
import android.widget.FrameLayout
import android.widget.TextView

/**
 * Dual-screen companion stub for AYN Thor / foldables / external displays.
 *
 * Presents a secondary screen (map, HUD, inventory, touch deck, EWRAM companion)
 * on the second physical display via the Presentation API. When only one display
 * exists (single-screen collapse), the companion content is folded into a PiP
 * overlay on the main screen instead.
 */
class DualScreenPresentation(
    private val context: Context,
    outerDisplay: Display,
    private val widget: String = "minimap",
) : Presentation(context, outerDisplay) {

    override fun onCreate() {
        super.onCreate()
        val root = FrameLayout(context)
        val label = TextView(context).apply { text = "Secondary: $widget" }
        root.addView(label)
        setContentView(root)
    }

    companion object {
        fun secondaryDisplay(context: Context): Display? {
            val dm = context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
            return dm.displays.firstOrNull { it.displayId != Display.DEFAULT_DISPLAY }
        }

        fun show(context: Context, widget: String = "minimap"): DualScreenPresentation? {
            val display = secondaryDisplay(context) ?: return null
            val presentation = DualScreenPresentation(context, display, widget)
            presentation.show()
            return presentation
        }
    }
}
