/**
 * portify RPG Maker MV / MZ Pre-Plugin Compatibility Shim (v1.2, v3.10.0 storage bridge, v3.11.0 health emitter)
 * Inject this script BEFORE `js/plugins.js` in index.html.
 */
(function () {
  "use strict";

  // 1. Pre-plugin window.process shim (fixes SRD_TranslationEngine.js & NW.js-checking plugins)
  if (typeof window.process === "undefined") {
    window.process = { versions: { "node-webkit": "0.0.0" } };
  }

  const RUN_ID = "rpgmv_" + Math.random().toString(16).slice(2, 10);
  let traceSeq = 0;

  // Canonical mapping from RPG Maker MV/MZ Scene constructors to controls.json state tokens
  const SCENE_STATE_MAP = {
    Scene_Title: "title",
    Scene_Map: "gameplay",
    Scene_Battle: "battle",
    Scene_Menu: "menu",
    Scene_Item: "menu",
    Scene_Skill: "menu",
    Scene_Equip: "menu",
    Scene_Status: "menu",
    Scene_Options: "menu",
    Scene_Save: "menu",
    Scene_Load: "menu",
    Scene_Shop: "menu",
    Scene_Name: "menu",
    Scene_GameEnd: "menu",
    Scene_Gameover: "menu",
  };

  function emitStructuredTrace(op, sceneClass) {
    const rawSymbol = sceneClass && sceneClass.name ? String(sceneClass.name).replace(/\s+/g, "_") : "UnknownScene";
    const mappedState = SCENE_STATE_MAP[rawSymbol] || rawSymbol;
    traceSeq += 1;
    const payload =
      "v=1 src=game run=" +
      RUN_ID +
      " seq=" +
      traceSeq +
      " op=" +
      op +
      " state=" +
      mappedState +
      " symbol=" +
      rawSymbol;
    if (window.PortifyBridge && typeof window.PortifyBridge.trace === "function") {
      try {
        window.PortifyBridge.trace(payload);
      } catch (_e) {}
    }
    console.log("PortifyTrace: " + payload);
  }

  // 2. Storage bridge (v3.10.0): desktop MV/MZ StorageManager branches
  // to NW.js file storage via require('fs'), which throws in WebView —
  // the autosave-crash class. When require is unavailable, redirect
  // save/load/backup/clean/restore to WebView storage. A native shell
  // bridge (window.PortifyBridge.storage) wins; a real NW.js require
  // means desktop, so nothing is overridden. Save failures throw:
  // silently swallowing a failed save is how players lose progress.
  // Real-device pilot: UNMEASURED (synthetic harness only).
  function installStorageBridge() {
    if (typeof require === "function") return false;
    var SM = window.StorageManager;
    if (!SM || SM.__portifyStorageBridge) return false;
    var native = window.PortifyBridge && window.PortifyBridge.storage;
    var store = native || window.localStorage;
    if (!store) return false;
    var PREFIX = "portify-save:";
    function key(id) { return PREFIX + id; }
    function backupKey(id) { return PREFIX + "backup:" + id; }
    function read(k) {
      var v = typeof store.getItem === "function" ? store.getItem(k) : store[k];
      return v === undefined ? null : v;
    }
    function write(k, v) {
      if (typeof store.setItem === "function") store.setItem(k, v);
      else store[k] = v;
    }
    function removeKey(k) {
      if (typeof store.removeItem === "function") store.removeItem(k);
      else delete store[k];
    }
    SM.__portifyStorageBridge = true;
    SM.isLocalMode = function () { return false; };
    SM.save = function (savefileId, json) {
      try {
        write(key(savefileId), json);
      } catch (e) {
        console.error("PortifyStorageBridge: save failed for slot " + savefileId + ": " + (e && e.message));
        throw e;
      }
    };
    SM.load = function (savefileId) { return read(key(savefileId)); };
    SM.exists = function (savefileId) { return read(key(savefileId)) !== null; };
    SM.remove = function (savefileId) { removeKey(key(savefileId)); };
    SM.backup = function (savefileId) {
      var json = read(key(savefileId));
      if (json !== null) write(backupKey(savefileId), json);
    };
    SM.backupExists = function (savefileId) { return read(backupKey(savefileId)) !== null; };
    SM.restoreBackup = function (savefileId) {
      var json = read(backupKey(savefileId));
      if (json !== null) write(key(savefileId), json);
    };
    SM.cleanBackup = function (savefileId) { removeKey(backupKey(savefileId)); };
    return true;
  }


  // 5. PortifyHealth emitter (v3.11.0): the Android verify lane has
  // required a fail-closed heartbeat + PERF telemetry since 3.6.0, but
  // this template never produced one, so a project built from the
  // official shell could not pass its own gate. Emit one kv line per
  // second through PortifyBridge.health (native logcat tag
  // PortifyHealth) and console.log as fallback.
  // Honesty rules, mirroring the native PAL emitter:
  // - frame_p99_ms/frame_avg_ms only after >=30 measured frames;
  //   below that the fields are omitted, never 0.
  // - audio_frames/video_frames/audio_peak are omitted when the shell
  //   cannot measure them; an omitted field fails AUDIO/VIDEO closed
  //   instead of fabricating a counter.
  // - draws is the WebGL draw-call count when the GL prototypes could
  //   be instrumented, else the number of live canvas surfaces.
  // Real-device pilot: UNMEASURED (synthetic harness only).
  var health = {
    frame: 0,
    lastTs: null,
    deltas: [],
    glDraws: 0,
    glInstrumented: false,
    videoFrames: 0,
    videoTracked: typeof WeakSet === "function" ? new WeakSet() : null,
    analyser: null,
  };

  function instrumentGlDraws() {
    ["WebGLRenderingContext", "WebGL2RenderingContext"].forEach(function (name) {
      var ctor = window[name];
      if (!ctor || !ctor.prototype || ctor.prototype.__portifyDrawCount) return;
      ctor.prototype.__portifyDrawCount = true;
      ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced"].forEach(function (fn) {
        var orig = ctor.prototype[fn];
        if (typeof orig !== "function") return;
        ctor.prototype[fn] = function () {
          health.glDraws += 1;
          return orig.apply(this, arguments);
        };
      });
      health.glInstrumented = true;
    });
  }

  function currentState() {
    if (typeof window.__portifyState === "string" && window.__portifyState) return window.__portifyState;
    var scene = window.SceneManager && window.SceneManager._scene;
    var name = scene && scene.constructor && scene.constructor.name;
    if (!name) return null;
    return SCENE_STATE_MAP[name] || String(name).replace(/\s+/g, "_");
  }

  function mediaElements() {
    try {
      return Array.prototype.slice.call(document.querySelectorAll("video,audio"));
    } catch (_e) {
      return [];
    }
  }

  function trackVideoFrames() {
    mediaElements().forEach(function (el) {
      if (!el || String(el.tagName || "").toLowerCase() !== "video") return;
      if (typeof el.requestVideoFrameCallback !== "function") return;
      if (health.videoTracked && health.videoTracked.has(el)) return;
      if (health.videoTracked) health.videoTracked.add(el);
      var step = function () {
        health.videoFrames += 1;
        try { el.requestVideoFrameCallback(step); } catch (_e) {}
      };
      try { el.requestVideoFrameCallback(step); } catch (_e) {}
    });
  }

  function audioFrames() {
    var ctx = window.__portifyAudioContext ||
      (window.WebAudio && window.WebAudio._context) || null;
    if (ctx && typeof ctx.currentTime === "number" && typeof ctx.sampleRate === "number") {
      return Math.floor(ctx.currentTime * ctx.sampleRate);
    }
    return null;
  }

  function audioPeak() {
    if (typeof window.__portifyAudioPeak === "number") return window.__portifyAudioPeak;
    try {
      var ctx = window.WebAudio && window.WebAudio._context;
      var master = window.WebAudio && window.WebAudio._masterGainNode;
      if (!ctx || !master || typeof ctx.createAnalyser !== "function") return null;
      if (!health.analyser) {
        health.analyser = ctx.createAnalyser();
        master.connect(health.analyser);
      }
      var buf = new Float32Array(health.analyser.fftSize || 2048);
      if (typeof health.analyser.getFloatTimeDomainData !== "function") return null;
      health.analyser.getFloatTimeDomainData(buf);
      var peak = 0;
      for (var i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i]));
      return peak;
    } catch (_e) {
      return null;
    }
  }

  function emitHealth() {
    trackVideoFrames();
    var parts = ["run=" + RUN_ID, "frame=" + health.frame];
    var draws = health.glInstrumented
      ? health.glDraws
      : (function () {
          try { return document.querySelectorAll("canvas").length; } catch (_e) { return 0; }
        })();
    parts.push("draws=" + draws);
    var af = audioFrames();
    if (af !== null) parts.push("audio_frames=" + af);
    var peak = audioPeak();
    if (peak !== null) parts.push("audio_peak=" + peak.toFixed(4));
    if (health.videoFrames > 0 || typeof window.__portifyVideoFrames === "number") {
      parts.push("video_frames=" + (typeof window.__portifyVideoFrames === "number" ? window.__portifyVideoFrames : health.videoFrames));
    }
    if (health.deltas.length >= 30) {
      var sorted = health.deltas.slice().sort(function (a, b) { return a - b; });
      var p99 = sorted[Math.min(sorted.length - 1, Math.ceil(0.99 * sorted.length) - 1)];
      var avg = health.deltas.reduce(function (a, b) { return a + b; }, 0) / health.deltas.length;
      parts.push("frame_p99_ms=" + p99.toFixed(2));
      parts.push("frame_avg_ms=" + avg.toFixed(2));
    }
    var state = currentState();
    if (state) parts.push("state=" + state);
    var payload = parts.join(" ");
    if (window.PortifyBridge && typeof window.PortifyBridge.health === "function") {
      try { window.PortifyBridge.health(payload); } catch (_e) {}
    }
    console.log("PortifyHealth: " + payload);
    return payload;
  }

  function startHealthEmitter() {
    instrumentGlDraws();
    var raf = window.requestAnimationFrame ||
      (typeof requestAnimationFrame === "function" ? requestAnimationFrame : null);
    if (raf) {
      var loop = function (ts) {
        if (typeof ts === "number") {
          if (health.lastTs !== null && ts > health.lastTs) {
            health.deltas.push(ts - health.lastTs);
            if (health.deltas.length > 240) health.deltas.shift();
          }
          health.lastTs = ts;
        }
        health.frame += 1;
        raf(loop);
      };
      raf(loop);
    }
    var timer = window.setInterval ||
      (typeof setInterval === "function" ? setInterval : null);
    if (timer) timer(emitHealth, 1000);
    window.__portifyHealthEmit = emitHealth;
  }

  // 3. Patch AudioManager.audioFileExt() on mobile when PC-exported games ship .ogg only
  function installPatches() {
    installStorageBridge();
    if (typeof window.AudioManager !== "undefined" && !window.AudioManager.__portifyPatched) {
      window.AudioManager.__portifyPatched = true;
      window.AudioManager.audioFileExt = function () {
        return ".ogg";
      };
    }

    // 4. Structured PortifyTrace state hooks (`src=game`) ready for `portify trace --approve`
    if (typeof window.SceneManager !== "undefined" && !window.SceneManager.__portifyTrace) {
      window.SceneManager.__portifyTrace = true;
      let currentSymbol = "";

      const origGoto = window.SceneManager.goto;
      if (typeof origGoto === "function") {
        window.SceneManager.goto = function (sceneClass) {
          const nextSym = sceneClass && sceneClass.name ? sceneClass.name : "";
          if (nextSym && nextSym !== currentSymbol) {
            currentSymbol = nextSym;
            emitStructuredTrace("push", sceneClass);
          }
          return origGoto.apply(this, arguments);
        };
      }

      const origPush = window.SceneManager.push;
      if (typeof origPush === "function") {
        window.SceneManager.push = function (sceneClass) {
          const nextSym = sceneClass && sceneClass.name ? sceneClass.name : "";
          if (nextSym) {
            currentSymbol = nextSym;
            emitStructuredTrace("push", sceneClass);
          }
          return origPush.apply(this, arguments);
        };
      }
    }
  }

  startHealthEmitter();

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", installPatches);
  } else {
    installPatches();
  }
})();
