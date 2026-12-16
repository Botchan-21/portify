/**
 * portify RPG Maker MV / MZ Pre-Plugin Compatibility Shim
 * Inject this script BEFORE `js/plugins.js` in index.html.
 */
(function () {
  "use strict";

  // 1. Pre-plugin window.process shim (fixes SRD_TranslationEngine.js & NW.js-checking plugins)
  if (typeof window.process === "undefined") {
    window.process = { versions: { "node-webkit": "0.0.0" } };
  }

  // 2. Patch AudioManager.audioFileExt() on mobile when PC-exported games ship .ogg only
  function installPatches() {
    if (typeof window.AudioManager !== "undefined" && !window.AudioManager.__portifyPatched) {
      window.AudioManager.__portifyPatched = true;
      window.AudioManager.audioFileExt = function () {
        return ".ogg";
      };
    }

    // 3. PortifyTrace state logger (verify observed transitions with `portify trace --approve`)
    if (typeof window.SceneManager !== "undefined" && !window.SceneManager.__portifyTrace) {
      window.SceneManager.__portifyTrace = true;
      const origGoto = window.SceneManager.goto;
      let lastScene = "Boot";
      window.SceneManager.goto = function (sceneClass) {
        const nextName = (sceneClass && sceneClass.name) ? sceneClass.name : "UnknownScene";
        if (nextName !== lastScene) {
          console.log("PortifyTrace: " + lastScene + " -> " + nextName);
          lastScene = nextName;
        }
        return origGoto.apply(this, arguments);
      };
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", installPatches);
  } else {
    installPatches();
  }
})();
