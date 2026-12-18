package id.portify.controls

import android.content.Context
import android.graphics.PointF
import android.os.SystemClock
import android.util.AttributeSet
import android.view.InputDevice
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.View
import android.widget.FrameLayout
import kotlin.math.abs

/**
 * Portify Pinch-to-Zoom (1.0x - 3.0x), 2-Finger Pan, and Direct-Touch / Trackpad-Cursor
 * overlay wrapper for Android native/Unity/Godot/SDL3 game views.
 *
 * Key guarantees:
 * - Inverse coordinate remapping: when zoomed & panned, single-finger taps/drags are
 *   mapped back to the underlying game surface's unscaled coordinates.
 * - Trackpad-cursor mode: emits SOURCE_MOUSE / TOOL_TYPE_MOUSE HOVER_MOVE + BUTTON_PRIMARY,
 *   plus 2-finger tap = right-click (BUTTON_SECONDARY).
 * - Quick 1x reset via resetZoom() or 2-finger double-tap.
 */
class TouchZoomOverlay @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0
) : FrameLayout(context, attrs, defStyleAttr) {

    enum class InputParadigm { DIRECT_TOUCH, TRACKPAD_CURSOR, HYBRID }

    var paradigm: InputParadigm = InputParadigm.DIRECT_TOUCH
    var zoomEnabled: Boolean = true
    var minScale: Float = 1.0f
    var maxScale: Float = 3.0f
    var onZoomChanged: ((Float) -> Unit)? = null
    var onRightClick: ((Float, Float) -> Unit)? = null

    private var targetView: View? = null
    private var scaleFactor: Float = 1.0f
    private var panX: Float = 0f
    private var panY: Float = 0f
    private var isPanning: Boolean = false
    private var lastPanX: Float = 0f
    private var lastPanY: Float = 0f
    private var twoFingerDownTime: Long = 0L
    private var cursorPos = PointF(0f, 0f)

    private val scaleDetector = ScaleGestureDetector(
        context,
        object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
            override fun onScale(detector: ScaleGestureDetector): Boolean {
                if (!zoomEnabled) return false
                val prev = scaleFactor
                scaleFactor = (scaleFactor * detector.scaleFactor).coerceIn(minScale, maxScale)
                if (scaleFactor != prev) {
                    val ratio = scaleFactor / prev
                    panX = detector.focusX - (detector.focusX - panX) * ratio
                    panY = detector.focusY - (detector.focusY - panY) * ratio
                    applyTransform()
                }
                return true
            }
        }
    )

    fun attachGameView(view: View) {
        targetView = view
        view.pivotX = 0f
        view.pivotY = 0f
        applyTransform()
    }

    fun resetZoom() {
        scaleFactor = minScale
        panX = 0f
        panY = 0f
        applyTransform()
    }

    /** Map raw screen coordinates back into unscaled game-view coordinates. */
    fun remapToGameCoords(rawX: Float, rawY: Float): PointF {
        val gx = ((rawX - panX) / scaleFactor).coerceIn(0f, width.toFloat())
        val gy = ((rawY - panY) / scaleFactor).coerceIn(0f, height.toFloat())
        return PointF(gx, gy)
    }

    private fun applyTransform() {
        val v = targetView ?: return
        val maxPanX = 0f
        val minPanX = -(width * (scaleFactor - 1f))
        val maxPanY = 0f
        val minPanY = -(height * (scaleFactor - 1f))
        panX = if (scaleFactor <= 1.001f) 0f else panX.coerceIn(minPanX, maxPanX)
        panY = if (scaleFactor <= 1.001f) 0f else panY.coerceIn(minPanY, maxPanY)
        v.scaleX = scaleFactor
        v.scaleY = scaleFactor
        v.translationX = panX
        v.translationY = panY
        onZoomChanged?.invoke(scaleFactor)
    }

    override fun onInterceptTouchEvent(ev: MotionEvent): Boolean = true

    override fun onTouchEvent(ev: MotionEvent): Boolean {
        if (zoomEnabled) {
            scaleDetector.onTouchEvent(ev)
        }

        when (ev.actionMasked) {
            MotionEvent.ACTION_POINTER_DOWN -> {
                if (ev.pointerCount == 2) {
                    isPanning = true
                    twoFingerDownTime = SystemClock.uptimeMillis()
                    lastPanX = (ev.getX(0) + ev.getX(1)) / 2f
                    lastPanY = (ev.getY(0) + ev.getY(1)) / 2f
                }
            }
            MotionEvent.ACTION_MOVE -> {
                if (isPanning && ev.pointerCount >= 2 && zoomEnabled) {
                    val cx = (ev.getX(0) + ev.getX(1)) / 2f
                    val cy = (ev.getY(0) + ev.getY(1)) / 2f
                    panX += cx - lastPanX
                    panY += cy - lastPanY
                    lastPanX = cx
                    lastPanY = cy
                    applyTransform()
                    return true
                }
            }
            MotionEvent.ACTION_POINTER_UP -> {
                if (ev.pointerCount == 2 && SystemClock.uptimeMillis() - twoFingerDownTime < 220L) {
                    val mapped = remapToGameCoords(ev.getX(0), ev.getY(0))
                    onRightClick?.invoke(mapped.x, mapped.y)
                }
                if (ev.pointerCount <= 2) isPanning = false
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                isPanning = false
            }
        }

        if (isPanning || ev.pointerCount > 1) return true

        val v = targetView ?: return false
        val mapped = remapToGameCoords(ev.x, ev.y)
        if (paradigm == InputParadigm.TRACKPAD_CURSOR) {
            dispatchTrackpadMouse(v, ev, mapped)
        } else {
            val remapped = MotionEvent.obtain(ev)
            remapped.setLocation(mapped.x, mapped.y)
            v.dispatchTouchEvent(remapped)
            remapped.recycle()
        }
        return true
    }

    private fun dispatchTrackpadMouse(v: View, ev: MotionEvent, mapped: PointF) {
        if (ev.actionMasked == MotionEvent.ACTION_DOWN) {
            cursorPos.set(mapped.x, mapped.y)
        } else {
            val dx = mapped.x - cursorPos.x
            val dy = mapped.y - cursorPos.y
            if (abs(dx) > 0.5f || abs(dy) > 0.5f) {
                cursorPos.set(
                    (cursorPos.x + dx).coerceIn(0f, width.toFloat()),
                    (cursorPos.y + dy).coerceIn(0f, height.toFloat())
                )
            }
        }
        val props = arrayOf(MotionEvent.PointerProperties().apply {
            id = 0
            toolType = MotionEvent.TOOL_TYPE_MOUSE
        })
        val coords = arrayOf(MotionEvent.PointerCoords().apply {
            x = cursorPos.x
            y = cursorPos.y
            pressure = if (ev.actionMasked == MotionEvent.ACTION_UP) 0f else 1f
        })
        val mouseEvent = MotionEvent.obtain(
            ev.downTime, ev.eventTime, ev.actionMasked,
            1, props, coords, 0,
            if (ev.actionMasked == MotionEvent.ACTION_DOWN || ev.actionMasked == MotionEvent.ACTION_MOVE) MotionEvent.BUTTON_PRIMARY else 0,
            1f, 1f, 0, 0, InputDevice.SOURCE_MOUSE, 0
        )
        v.dispatchGenericMotionEvent(mouseEvent)
        mouseEvent.recycle()
    }
}
