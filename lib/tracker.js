'use strict';

const { EventEmitter } = require('events');

// Wraps uiohook-napi to provide a simple "last global input timestamp"
// and an idle state machine. Works even when the app window is
// minimized or not focused, because uiohook listens at the OS level.
class ActivityTracker extends EventEmitter {
  constructor(store) {
    super();
    this.store = store;
    this.lastInputAt = Date.now();
    this.isIdle = false;
    this.idleSince = null;
    this.hookStarted = false;
    this.pollHandle = null;
    this._lastEmit = 0;
  }

  start() {
    if (this.hookStarted) return;
    try {
      // Lazy require so the app can still launch (in a degraded mode)
      // if the native module fails to load on an unusual system.
      const { uIOhook } = require('uiohook-napi');
      this.uIOhook = uIOhook;
      const markInput = () => this._onInput();
      uIOhook.on('mousemove', markInput);
      uIOhook.on('mousedown', markInput);
      uIOhook.on('wheel', markInput);
      uIOhook.on('keydown', markInput);
      uIOhook.start();
      this.hookStarted = true;
      this.degraded = false;
    } catch (err) {
      // Fall back gracefully: idle detection simply will not work
      // while the app is out of focus, but everything else still does.
      this.degraded = true;
      this.emit('degraded', err.message);
    }

    const settings = this.store.getSettings();
    this._applyTimeout(settings.idleTimeoutMinutes);

    this.pollHandle = setInterval(() => this._tick(), 1000);
  }

  _applyTimeout(minutes) {
    this.idleTimeoutMs = Math.max(1, minutes) * 60 * 1000;
  }

  setIdleTimeoutMinutes(minutes) {
    this._applyTimeout(minutes);
  }

  _onInput() {
    const now = Date.now();
    this.lastInputAt = now;

    if (this.isIdle) {
      // Returning from idle: close out the idle block and ask the
      // renderer whether to keep or discard that stretch of time.
      const idleStart = this.idleSince;
      const idleEnd = now;
      this.isIdle = false;
      this.idleSince = null;
      this.emit('idle-ended', { start: idleStart, end: idleEnd, durationMs: idleEnd - idleStart });
    }
  }

  _tick() {
    const now = Date.now();
    const current = this.store.getCurrentSession();
    if (!current) return; // nothing to track when no activity is running

    const sinceInput = now - this.lastInputAt;

    if (!this.isIdle && sinceInput >= this.idleTimeoutMs) {
      this.isIdle = true;
      this.idleSince = this.lastInputAt;
      this.emit('idle-started', { start: this.idleSince });
    }

    // Throttle the regular tick event to once per second (already at 1s
    // interval, kept here in case poll interval changes later).
    if (now - this._lastEmit >= 1000) {
      this._lastEmit = now;
      this.emit('tick', {
        now,
        isIdle: this.isIdle,
        idleSeconds: this.isIdle ? Math.floor((now - this.idleSince) / 1000) : 0
      });
    }
  }

  stop() {
    if (this.pollHandle) clearInterval(this.pollHandle);
    if (this.hookStarted && this.uIOhook) {
      try { this.uIOhook.stop(); } catch (err) { /* ignore */ }
    }
  }
}

module.exports = { ActivityTracker };
