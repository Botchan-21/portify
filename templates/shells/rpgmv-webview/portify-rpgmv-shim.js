/**
 * portify RPG Maker MV / MZ Pre-Plugin Compatibility Shim (v1.0)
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

  // 2. Patch AudioManager.audioFileExt() on mobile when PC-exported games ship .ogg only
  function installPatches() {
    if (typeof window.AudioManager !== "undefined" && !window.AudioManager.__portifyPatched) {
      window.AudioManager.__portifyPatched = true;
      window.AudioManager.audioFileExt = function () {
        return ".ogg";
      };
    }

    // 3. Structured PortifyTrace state hooks (`src=game`) ready for `portify trace --approve`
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

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", installPatches);
  } else {
    installPatches();
  }
})();
