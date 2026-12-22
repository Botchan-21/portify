/**
 * portify RPG Maker MV / MZ Pre-Plugin Compatibility Shim (v1.1, v3.10.0 storage bridge)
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

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", installPatches);
  } else {
    installPatches();
  }
})();
