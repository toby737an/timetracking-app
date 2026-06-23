'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_DATA = {
  version: 1,
  settings: {
    idleTimeoutMinutes: 5,
    idlePromptSeconds: 20
  },
  activities: [],
  sessions: []
};

const PALETTE = [
  '#C99B5E', '#6FA287', '#7C93C9', '#C97B5E',
  '#9B7EC9', '#5EA3C9', '#C9A75E', '#7EC9A0'
];

class Store {
  constructor(filePath) {
    this.filePath = filePath;
    this.data = this._load();
  }

  _load() {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw);
      return Object.assign({}, DEFAULT_DATA, parsed);
    } catch (err) {
      return JSON.parse(JSON.stringify(DEFAULT_DATA));
    }
  }

  // Atomic write: write to temp file then rename, so a crash mid-write
  // can never corrupt the existing data file.
  save() {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmpPath = this.filePath + '.tmp';
    fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), 'utf-8');
    fs.renameSync(tmpPath, this.filePath);
  }

  // ---------- Activities ----------

  listActivities() {
    return this.data.activities.slice().sort((a, b) => a.name.localeCompare(b.name, 'cs'));
  }

  addActivity(name) {
    const trimmed = (name || '').trim();
    if (!trimmed) throw new Error('Nazev aktivity nemuze byt prazdny');
    const exists = this.data.activities.some(
      (a) => a.name.toLowerCase() === trimmed.toLowerCase()
    );
    if (exists) throw new Error('Aktivita s timto nazvem uz existuje');
    const usedColors = new Set(this.data.activities.map((a) => a.color));
    const color = PALETTE.find((c) => !usedColors.has(c)) || PALETTE[this.data.activities.length % PALETTE.length];
    const activity = {
      id: crypto.randomUUID(),
      name: trimmed,
      color,
      createdAt: Date.now()
    };
    this.data.activities.push(activity);
    this.save();
    return activity;
  }

  renameActivity(id, name) {
    const activity = this.data.activities.find((a) => a.id === id);
    if (!activity) throw new Error('Aktivita nenalezena');
    const trimmed = (name || '').trim();
    if (!trimmed) throw new Error('Nazev aktivity nemuze byt prazdny');
    activity.name = trimmed;
    this.save();
    return activity;
  }

  removeActivity(id) {
    const hasSessions = this.data.sessions.some((s) => s.activityId === id);
    if (hasSessions) {
      throw new Error('Aktivitu s existujicimi zaznamy nelze smazat');
    }
    this.data.activities = this.data.activities.filter((a) => a.id !== id);
    this.save();
  }

  // ---------- Sessions / timer ----------

  getCurrentSession() {
    const last = this.data.sessions[this.data.sessions.length - 1];
    if (last && last.end === null) return last;
    return null;
  }

  startSession(activityId) {
    const activity = this.data.activities.find((a) => a.id === activityId);
    if (!activity) throw new Error('Aktivita nenalezena');
    const current = this.getCurrentSession();
    if (current) this.endSession(Date.now());
    const session = {
      id: crypto.randomUUID(),
      activityId,
      start: Date.now(),
      end: null,
      idleBlocks: []
    };
    this.data.sessions.push(session);
    this.save();
    return session;
  }

  // Stop current session entirely (no new session started after).
  endSession(at) {
    const current = this.getCurrentSession();
    if (!current) return null;
    current.end = at || Date.now();
    this.save();
    return current;
  }

  // Switch keeps tracking continuous: ends current, starts new immediately.
  switchSession(activityId) {
    return this.startSession(activityId);
  }

  addIdleBlock(sessionId, start, end) {
    const session = this.data.sessions.find((s) => s.id === sessionId);
    if (!session) return null;
    const block = { start, end, kept: null };
    session.idleBlocks.push(block);
    this.save();
    return block;
  }

  resolveIdleBlock(sessionId, blockStart, kept) {
    const session = this.data.sessions.find((s) => s.id === sessionId);
    if (!session) return;
    const block = session.idleBlocks.find((b) => b.start === blockStart);
    if (!block) return;
    block.kept = kept;
    this.save();
  }

  // ---------- Aggregation ----------

  // Effective active duration of a session (ms), excluding idle blocks
  // that were not kept. Blocks still unresolved (kept === null) count
  // as active until resolved, since the user has not decided yet.
  sessionActiveDuration(session, nowFallback) {
    const end = session.end !== null ? session.end : (nowFallback || Date.now());
    const total = end - session.start;
    let discarded = 0;
    for (const block of session.idleBlocks) {
      if (block.kept === false) {
        const blockEnd = block.end !== null ? block.end : (nowFallback || Date.now());
        discarded += blockEnd - block.start;
      }
    }
    return Math.max(0, total - discarded);
  }

  sessionIdleDuration(session, nowFallback) {
    let idle = 0;
    for (const block of session.idleBlocks) {
      const blockEnd = block.end !== null ? block.end : (nowFallback || Date.now());
      idle += blockEnd - block.start;
    }
    return idle;
  }

  // Returns sessions overlapping [rangeStart, rangeEnd)
  sessionsInRange(rangeStart, rangeEnd) {
    return this.data.sessions.filter((s) => {
      const sEnd = s.end !== null ? s.end : Date.now();
      return s.start < rangeEnd && sEnd > rangeStart;
    });
  }

  // Aggregates active time per activity and per day within range.
  summarize(rangeStart, rangeEnd) {
    const sessions = this.sessionsInRange(rangeStart, rangeEnd);
    const byActivity = {};
    let totalActive = 0;
    let totalIdle = 0;

    for (const s of sessions) {
      // Clip session to range for fair aggregation
      const clipStart = Math.max(s.start, rangeStart);
      const clipEnd = Math.min(s.end !== null ? s.end : Date.now(), rangeEnd);
      if (clipEnd <= clipStart) continue;
      const fraction = (clipEnd - clipStart) / Math.max(1, (s.end !== null ? s.end : Date.now()) - s.start);

      const active = this.sessionActiveDuration(s) * fraction;
      const idle = this.sessionIdleDuration(s) * fraction;

      if (!byActivity[s.activityId]) byActivity[s.activityId] = 0;
      byActivity[s.activityId] += active;
      totalActive += active;
      totalIdle += idle;
    }

    const activities = this.listActivities();
    const breakdown = Object.keys(byActivity).map((activityId) => {
      const activity = activities.find((a) => a.id === activityId);
      return {
        activityId,
        name: activity ? activity.name : 'Smazana aktivita',
        color: activity ? activity.color : '#888888',
        durationMs: byActivity[activityId]
      };
    }).sort((a, b) => b.durationMs - a.durationMs);

    return { totalActiveMs: totalActive, totalIdleMs: totalIdle, breakdown };
  }

  // Daily totals for charting over N days ending today (local time).
  dailyTotals(days) {
    const result = [];
    const now = new Date();
    for (let i = days - 1; i >= 0; i--) {
      const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i, 0, 0, 0, 0);
      const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
      const summary = this.summarize(dayStart.getTime(), dayEnd.getTime());
      result.push({
        date: dayStart.toISOString().slice(0, 10),
        label: dayStart.toLocaleDateString('cs-CZ', { weekday: 'short', day: 'numeric', month: 'numeric' }),
        totalActiveMs: summary.totalActiveMs,
        totalIdleMs: summary.totalIdleMs
      });
    }
    return result;
  }

  getSettings() {
    return this.data.settings;
  }

  updateSettings(patch) {
    this.data.settings = Object.assign({}, this.data.settings, patch);
    this.save();
    return this.data.settings;
  }

  // Flat export of all sessions joined with activity names, for CSV.
  exportRows() {
    const activities = this.data.activities;
    const rows = [];
    for (const s of this.data.sessions) {
      const activity = activities.find((a) => a.id === s.activityId);
      rows.push({
        aktivita: activity ? activity.name : 'Smazana aktivita',
        zacatek: new Date(s.start).toLocaleString('cs-CZ'),
        konec: s.end !== null ? new Date(s.end).toLocaleString('cs-CZ') : '',
        aktivniMinuty: Math.round(this.sessionActiveDuration(s) / 60000),
        nečinnostMinuty: Math.round(this.sessionIdleDuration(s) / 60000)
      });
    }
    return rows;
  }
}

module.exports = { Store };
