/**
 * Portify Pinch-to-Zoom (1.0x - 3.0x), 2-Finger Pan & Direct-Touch / Right-Click
 * shim for WebView, RPG Maker MV/MZ, Ren'Py Web, and HTML5 ports.
 */
(function () {
  "use strict";

  const CFG = Object.assign(
    {
      minScale: 1.0,
      maxScale: 3.0,
      targetSelector: "canvas, #GameCanvas, #canvas",
      showResetButton: true,
    },
    window.PORTIFY_TOUCH_ZOOM_CONFIG || {}
  );

  let scale = CFG.minScale;
  let panX = 0;
  let panY = 0;
  let pinchStartDist = 0;
  let pinchStartScale = 1.0;
  let lastCenter = null;
  let twoFingerStartMs = 0;

  function getTarget() {
    return document.querySelector(CFG.targetSelector) || document.body;
  }

  function applyTransform() {
    const el = getTarget();
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const baseW = el.offsetWidth || rect.width / scale || window.innerWidth;
    const baseH = el.offsetHeight || rect.height / scale || window.innerHeight;
    if (scale <= 1.001) {
      scale = CFG.minScale;
      panX = 0;
      panY = 0;
    } else {
      const minX = -(baseW * (scale - 1));
      const minY = -(baseH * (scale - 1));
      panX = Math.min(0, Math.max(minX, panX));
      panY = Math.min(0, Math.max(minY, panY));
    }
    el.style.transformOrigin = "0 0";
    el.style.transform = `translate(${panX.toFixed(1)}px, ${panY.toFixed(1)}px) scale(${scale.toFixed(3)})`;
    updateResetBtn();
  }

  /** Convert screen clientX/clientY back to unscaled game canvas coordinates. */
  function remapClientToCanvas(clientX, clientY) {
    return {
      x: (clientX - panX) / scale,
      y: (clientY - panY) / scale,
      scale,
    };
  }

  let resetBtn = null;
  function updateResetBtn() {
    if (!CFG.showResetButton) return;
    if (!resetBtn) {
      resetBtn = document.createElement("button");
      resetBtn.id = "portify-zoom-reset";
      resetBtn.textContent = "1x";
      Object.assign(resetBtn.style, {
        position: "fixed",
        top: "12px",
        left: "12px",
        zIndex: "99999",
        minWidth: "48px",
        minHeight: "48px",
        borderRadius: "24px",
        border: "1px solid rgba(255,255,255,0.28)",
        background: "rgba(15,23,42,0.78)",
        color: "#f8fafc",
        fontWeight: "700",
        fontSize: "14px",
        display: "none",
      });
      resetBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        scale = CFG.minScale;
        panX = 0;
        panY = 0;
        applyTransform();
      });
      document.body.appendChild(resetBtn);
    }
    resetBtn.style.display = scale > 1.05 ? "inline-flex" : "none";
    resetBtn.style.alignItems = "center";
    resetBtn.style.justifyContent = "center";
    resetBtn.textContent = `${scale.toFixed(1)}x`;
  }

  function dist(t0, t1) {
    return Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
  }

  function center(t0, t1) {
    return { x: (t0.clientX + t1.clientX) / 2, y: (t0.clientY + t1.clientY) / 2 };
  }

  window.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length === 2) {
        pinchStartDist = dist(e.touches[0], e.touches[1]);
        pinchStartScale = scale;
        lastCenter = center(e.touches[0], e.touches[1]);
        twoFingerStartMs = Date.now();
      }
    },
    { passive: true }
  );

  window.addEventListener(
    "touchmove",
    (e) => {
      if (e.touches.length === 2 && pinchStartDist > 0) {
        const curDist = dist(e.touches[0], e.touches[1]);
        const curCenter = center(e.touches[0], e.touches[1]);
        const prevScale = scale;
        scale = Math.min(CFG.maxScale, Math.max(CFG.minScale, pinchStartScale * (curDist / pinchStartDist)));
        if (lastCenter) {
          const ratio = scale / prevScale;
          panX = curCenter.x - (curCenter.x - panX) * ratio + (curCenter.x - lastCenter.x);
          panY = curCenter.y - (curCenter.y - panY) * ratio + (curCenter.y - lastCenter.y);
        }
        lastCenter = curCenter;
        applyTransform();
      }
    },
    { passive: true }
  );

  window.addEventListener(
    "touchend",
    (e) => {
      if (e.touches.length < 2 && twoFingerStartMs > 0) {
        const dt = Date.now() - twoFingerStartMs;
        twoFingerStartMs = 0;
        if (dt < 220 && Math.abs(scale - pinchStartScale) < 0.05) {
          const target = getTarget();
          if (target) {
            target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
          }
        }
      }
    },
    { passive: true }
  );

  window.PortifyTouchZoom = {
    remapClientToCanvas,
    resetZoom() {
      scale = CFG.minScale;
      panX = 0;
      panY = 0;
      applyTransform();
    },
    getScale: () => scale,
  };
})();
