/**
 * Portify floating joystick (v3.10.0 phase 5).
 *
 * First proper stick template: dynamic origin where the thumb lands,
 * visible knob, engage/disengage deadzone hysteresis, 8-way output
 * with anti-flicker sector hysteresis, multi-touch locked by
 * pointerId, and an active stick that survives game state changes
 * (release_all_on_state_change applies to buttons, never mid-drag
 * sticks). Pure logic is unit-tested in the Portify suite; the DOM
 * binding is a thin pointer-events wrapper.
 *
 * Honest limit: unit/harness tested only; real-player pilot
 * UNMEASURED.
 */
(function (global) {
  "use strict";

  var DIRECTIONS = ["right", "down-right", "down", "down-left", "left", "up-left", "up", "up-right"];

  function FloatingJoystick(options) {
    var opts = options || {};
    this.radius = opts.radius || 60; // px of thumb travel for magnitude 1
    this.engageDeadzone = opts.engageDeadzone != null ? opts.engageDeadzone : 0.25;
    this.disengageDeadzone = opts.disengageDeadzone != null ? opts.disengageDeadzone : 0.15;
    this.sectorHysteresisDeg = opts.sectorHysteresisDeg != null ? opts.sectorHysteresisDeg : 10;
    this.reset();
  }

  FloatingJoystick.prototype.reset = function () {
    this.active = false;
    this.pointerId = null;
    this.origin = null;
    this.knob = null;
    this.vector = { x: 0, y: 0 };
    this.magnitude = 0;
    this.engaged = false;
    this.direction8 = null;
    this._sector = null;
  };

  FloatingJoystick.prototype.pointerDown = function (pointerId, x, y) {
    if (this.active) return false; // second pointer cannot hijack the stick
    this.active = true;
    this.pointerId = pointerId;
    this.origin = { x: x, y: y };
    this.knob = { x: x, y: y };
    this.vector = { x: 0, y: 0 };
    this.magnitude = 0;
    this.engaged = false;
    this.direction8 = null;
    this._sector = null;
    return true;
  };

  FloatingJoystick.prototype.pointerMove = function (pointerId, x, y) {
    if (!this.active || pointerId !== this.pointerId) return false;
    var dx = x - this.origin.x;
    var dy = y - this.origin.y;
    var dist = Math.hypot(dx, dy);
    var clamped = Math.min(dist, this.radius);
    var ux = dist > 0 ? dx / dist : 0;
    var uy = dist > 0 ? dy / dist : 0;
    this.knob = { x: this.origin.x + ux * clamped, y: this.origin.y + uy * clamped };
    this.magnitude = clamped / this.radius;
    // Deadzone hysteresis: engage at the outer threshold, release at
    // the inner one, so a thumb resting near the boundary cannot
    // chatter movement on/off.
    if (!this.engaged && this.magnitude >= this.engageDeadzone) this.engaged = true;
    if (this.engaged && this.magnitude <= this.disengageDeadzone) {
      this.engaged = false;
      this.direction8 = null;
      this._sector = null;
    }
    if (this.engaged) {
      this.vector = { x: ux * this.magnitude, y: uy * this.magnitude };
      this._updateDirection(Math.atan2(uy, ux));
    } else {
      this.vector = { x: 0, y: 0 };
    }
    return true;
  };

  FloatingJoystick.prototype._updateDirection = function (angleRad) {
    var deg = (angleRad * 180) / Math.PI;
    if (deg < 0) deg += 360;
    var sector = Math.round(deg / 45) % 8;
    if (this._sector === null) {
      this._sector = sector;
    } else if (sector !== this._sector) {
      // Anti-flicker: only switch when the angle is past the sector
      // boundary by the hysteresis margin, so diagonal/straight
      // wobble at the boundary does not oscillate.
      var center = this._sector * 45;
      var diff = Math.abs(((deg - center + 540) % 360) - 180);
      if (diff > 22.5 + this.sectorHysteresisDeg) this._sector = sector;
    }
    this.direction8 = DIRECTIONS[this._sector];
  };

  FloatingJoystick.prototype.pointerUp = function (pointerId) {
    if (!this.active || pointerId !== this.pointerId) return false;
    this.reset();
    return true;
  };

  /**
   * Game state changed (menu -> gameplay etc.). Buttons release;
   * an active stick mid-drag survives with origin/pointer intact.
   */
  FloatingJoystick.prototype.onStateChange = function () {
    return { stickSurvived: this.active, pointerId: this.pointerId };
  };

  FloatingJoystick.prototype.snapshot = function () {
    return {
      active: this.active,
      pointerId: this.pointerId,
      origin: this.origin,
      knob: this.knob,
      vector: this.vector,
      magnitude: this.magnitude,
      engaged: this.engaged,
      direction8: this.direction8,
    };
  };

  /** Thin DOM binding: floating base+knob rendered where touched. */
  function attachFloatingJoystick(element, options, onChange) {
    var stick = new FloatingJoystick(options);
    var base = document.createElement("div");
    var knob = document.createElement("div");
    base.className = "portify-stick-base";
    knob.className = "portify-stick-knob";
    base.style.cssText = "position:absolute;width:120px;height:120px;border-radius:50%;border:2px solid rgba(255,255,255,.55);background:rgba(0,0,0,.25);display:none;pointer-events:none;transform:translate(-50%,-50%)";
    knob.style.cssText = "position:absolute;width:52px;height:52px;border-radius:50%;background:rgba(255,255,255,.75);display:none;pointer-events:none;transform:translate(-50%,-50%)";
    element.appendChild(base);
    element.appendChild(knob);
    function render() {
      var s = stick.snapshot();
      base.style.display = s.active ? "block" : "none";
      knob.style.display = s.active ? "block" : "none";
      if (s.active) {
        base.style.left = s.origin.x + "px";
        base.style.top = s.origin.y + "px";
        knob.style.left = s.knob.x + "px";
        knob.style.top = s.knob.y + "px";
      }
      if (onChange) onChange(s);
    }
    element.addEventListener("pointerdown", function (e) {
      if (stick.pointerDown(e.pointerId, e.offsetX, e.offsetY)) {
        element.setPointerCapture(e.pointerId);
        render();
      }
    });
    element.addEventListener("pointermove", function (e) {
      if (stick.pointerMove(e.pointerId, e.offsetX, e.offsetY)) render();
    });
    function up(e) {
      if (stick.pointerUp(e.pointerId)) render();
    }
    element.addEventListener("pointerup", up);
    element.addEventListener("pointercancel", up);
    return stick;
  }

  var api = { FloatingJoystick: FloatingJoystick, attachFloatingJoystick: attachFloatingJoystick, DIRECTIONS: DIRECTIONS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.PortifyFloatingJoystick = api;
})(typeof window !== "undefined" ? window : globalThis);
