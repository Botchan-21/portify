/**
 * Portify template conformance fixture (v3.11.0). Own synthetic content,
 * no commercial assets and no RPG Maker runtime: it mimics the contracts
 * the rpgmv-webview shell must honor on a real device —
 *   1. PNG loaded through the VFS transport and drawImage'd to canvas
 *      (the field failure: file present and intact, drawImage broken).
 *   2. MP4 with trailing moov probed/played through the transport
 *      (suffix-range path).
 *   3. Save written to WebView storage, read back after relaunch
 *      (Continue), emitting a save_loaded trace.
 *   4. Named states (title -> gameplay) for scenario assert_state and
 *      the shim health emitter.
 * Runtime behavior on AVD/physical hardware is UNMEASURED until a
 * conformance receipt with that device_class exists.
 */
(function () {
  "use strict";
  var stateEl = document.getElementById("state");
  var canvas = document.getElementById("game");
  var ctx = canvas.getContext("2d");
  var frame = 0;

  function setState(state) {
    window.__portifyState = state;
    if (stateEl) stateEl.textContent = state;
    console.log("PortifyTrace: v=1 src=fixture op=state state=" + state);
    if (window.PortifyBridge && window.PortifyBridge.trace) {
      try { window.PortifyBridge.trace("v=1 src=fixture op=state state=" + state); } catch (e) {}
    }
  }

  // Save/Continue contract: a previous run's save means Continue loads.
  var SAVE_KEY = "portify-save:1";
  var existing = null;
  try { existing = window.localStorage.getItem(SAVE_KEY); } catch (e) {}
  if (existing) {
    console.log("PortifyTrace: v=1 src=fixture op=save_loaded state=gameplay");
    if (window.PortifyBridge && window.PortifyBridge.trace) {
      try { window.PortifyBridge.trace("v=1 src=fixture op=save_loaded state=gameplay"); } catch (e) {}
    }
    setState("gameplay");
  } else {
    setState("title");
  }

  var icon = new Image();
  icon.onload = function () {
    window.__portifyFixtureIconLoaded = true;
  };
  icon.onerror = function () {
    window.__portifyFixtureIconLoaded = false;
    console.error("PortifyFixture: IconSet.png failed to load through transport");
  };
  icon.src = "img/system/IconSet.png";

  var video = document.getElementById("probe");
  if (video) {
    video.addEventListener("canplay", function () {
      window.__portifyFixtureVideoReady = true;
      video.play().catch(function () {});
    });
    video.addEventListener("error", function () {
      window.__portifyFixtureVideoReady = false;
      console.error("PortifyFixture: probe.mp4 failed through transport");
    }, true);
  }

  function startGame() {
    try {
      window.localStorage.setItem(SAVE_KEY, JSON.stringify({ slot: 1, at: Date.now() }));
    } catch (e) {
      console.error("PortifyFixture: save failed: " + e.message);
      throw e;
    }
    setState("gameplay");
  }
  document.addEventListener("click", startGame);
  document.addEventListener("keydown", startGame);

  function loop() {
    frame += 1;
    ctx.fillStyle = "#101418";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (window.__portifyFixtureIconLoaded) {
      // drawImage through the transport-decoded bitmap: the exact
      // operation that broke in the field report.
      ctx.drawImage(icon, (frame % 200), 80, 64, 64);
    }
    ctx.fillStyle = "#e8eef4";
    ctx.font = "16px sans-serif";
    ctx.fillText(window.__portifyState || "boot", 16, 32);
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
})();
