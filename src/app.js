'use strict';

(function () {
  const els = {
    statusDot: document.getElementById('statusDot'),
    themeToggleBtn: document.getElementById('themeToggleBtn'),
    themeIconMoon: document.getElementById('themeIconMoon'),
    themeIconSun: document.getElementById('themeIconSun'),

    activityDropdown: document.getElementById('activityDropdown'),
    activityDropdownBtn: document.getElementById('activityDropdownBtn'),
    selectedDot: document.getElementById('selectedDot'),
    selectedLabel: document.getElementById('selectedLabel'),
    activityOptions: document.getElementById('activityOptions'),
    addActivityBtn: document.getElementById('addActivityBtn'),
    activityTodayStat: document.getElementById('activityTodayStat'),
    activityTodayValue: document.getElementById('activityTodayValue'),

    timerValue: document.getElementById('timerValue'),
    statusPill: document.getElementById('statusPill'),
    idleText: document.getElementById('idleText'),
    startStopBtn: document.getElementById('startStopBtn'),
    tabs: Array.from(document.querySelectorAll('.tab')),
    totalActive: document.getElementById('totalActive'),
    totalIdle: document.getElementById('totalIdle'),
    breakdownList: document.getElementById('breakdownList'),
    chartSvg: document.getElementById('chartSvg'),
    exportBtn: document.getElementById('exportBtn'),
    settingsBtn: document.getElementById('settingsBtn'),
    managePanel: document.getElementById('managePanel'),
    manageList: document.getElementById('manageList'),
    closeManageBtn: document.getElementById('closeManageBtn'),
    manageActivitiesBtn: document.getElementById('manageActivitiesBtn'),

    idleModal: document.getElementById('idleModal'),
    idleDuration: document.getElementById('idleDuration'),
    idleKeepBtn: document.getElementById('idleKeepBtn'),
    idleDiscardBtn: document.getElementById('idleDiscardBtn'),
    idleTimeoutBar: document.getElementById('idleTimeoutBar'),

    addModal: document.getElementById('addModal'),
    newActivityName: document.getElementById('newActivityName'),
    addActivityError: document.getElementById('addActivityError'),
    cancelAddBtn: document.getElementById('cancelAddBtn'),
    confirmAddBtn: document.getElementById('confirmAddBtn'),

    settingsModal: document.getElementById('settingsModal'),
    idleTimeoutInput: document.getElementById('idleTimeoutInput'),
    cancelSettingsBtn: document.getElementById('cancelSettingsBtn'),
    saveSettingsBtn: document.getElementById('saveSettingsBtn'),

    toast: document.getElementById('toast')
  };

  const state = {
    activities: [],
    currentSession: null,
    isIdle: false,
    range: 'day',
    settings: { idleTimeoutMinutes: 5, theme: 'dark' },
    selectedActivityId: null,
    dropdownOpen: false,

    todayBounds: null,
    todayBaselineMs: 0,
    todayBreakdownBaseline: {}, // activityId -> ms (completed sessions only)

    rangeBounds: null,
    rangeTotalActiveBaseline: 0,
    rangeTotalIdleBaseline: 0,
    rangeBreakdownBaseline: [], // [{activityId, name, color, durationMs}]

    dailyData: [],
    chartRects: []
  };

  // ---------- Formatting helpers ----------

  function pad(n) { return String(n).padStart(2, '0'); }

  function formatHMS(ms) {
    const totalSeconds = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    const s = totalSeconds % 60;
    return `${pad(h)}:${pad(m)}:${pad(s)}`;
  }

  function formatHM(ms) {
    const totalMinutes = Math.round(ms / 60000);
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;
    return `${h}h ${m}m`;
  }

  function showToast(message) {
    els.toast.textContent = message;
    els.toast.hidden = false;
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => { els.toast.hidden = true; }, 3200);
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  // ---------- Live time math ----------
  // A running session's active/idle time is computed locally every second
  // from its start/idleBlocks, clipped to whatever range we need (today,
  // or the selected history tab range). This avoids an IPC round trip per
  // tick and makes every number on screen update live.

  function liveActiveMs(session, rangeStart, rangeEnd, now) {
    if (!session) return 0;
    const start = Math.max(session.start, rangeStart);
    const sessionEnd = session.end !== null ? session.end : Infinity;
    const end = Math.min(now, rangeEnd, sessionEnd);
    if (end <= start) return 0;
    let discarded = 0;
    for (const block of session.idleBlocks) {
      if (block.kept !== false) continue;
      const bStart = Math.max(block.start, start);
      const bEnd = Math.min(block.end !== null ? block.end : now, end);
      if (bEnd > bStart) discarded += bEnd - bStart;
    }
    return Math.max(0, (end - start) - discarded);
  }

  function liveIdleMs(session, rangeStart, rangeEnd, now) {
    if (!session) return 0;
    const start = Math.max(session.start, rangeStart);
    const sessionEnd = session.end !== null ? session.end : Infinity;
    const end = Math.min(now, rangeEnd, sessionEnd);
    if (end <= start) return 0;
    let idle = 0;
    for (const block of session.idleBlocks) {
      const bStart = Math.max(block.start, start);
      const bEnd = Math.min(block.end !== null ? block.end : now, end);
      if (bEnd > bStart) idle += bEnd - bStart;
    }
    return idle;
  }

  function getRangeBounds(range) {
    const now = new Date();
    if (range === 'day') {
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
      return { start: start.getTime(), end: end.getTime() };
    }
    if (range === 'week') {
      const dayOfWeek = (now.getDay() + 6) % 7; // Monday = 0
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dayOfWeek);
      const end = new Date(start.getTime() + 7 * 24 * 60 * 60 * 1000);
      return { start: start.getTime(), end: end.getTime() };
    }
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    const end = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    return { start: start.getTime(), end: end.getTime() };
  }

  // ---------- Theme ----------

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    els.themeIconSun.hidden = theme !== 'dark';
    els.themeIconMoon.hidden = theme === 'dark';
  }

  els.themeToggleBtn.addEventListener('click', async () => {
    const next = state.settings.theme === 'dark' ? 'light' : 'dark';
    state.settings.theme = next;
    applyTheme(next);
    await window.api.updateSettings({ theme: next });
  });

  // ---------- Activities & custom dropdown ----------

  async function loadActivities() {
    state.activities = await window.api.listActivities();
    if (!state.selectedActivityId || !state.activities.some((a) => a.id === state.selectedActivityId)) {
      state.selectedActivityId = state.activities.length ? state.activities[0].id : null;
    }
    renderActivityOptions();
    renderDropdownTrigger();
    renderManageList();
  }

  function renderDropdownTrigger() {
    const activity = state.activities.find((a) => a.id === state.selectedActivityId);
    if (!activity) {
      els.selectedLabel.textContent = 'Nejprve vytvor aktivitu';
      els.selectedDot.style.background = 'var(--text-faint)';
      els.activityDropdownBtn.disabled = true;
      els.startStopBtn.disabled = true;
      return;
    }
    els.activityDropdownBtn.disabled = false;
    els.startStopBtn.disabled = false;
    els.selectedLabel.textContent = activity.name;
    els.selectedDot.style.background = activity.color;
  }

  function renderActivityOptions() {
    els.activityOptions.innerHTML = '';
    for (const a of state.activities) {
      const li = document.createElement('li');
      li.className = 'select-option' + (a.id === state.selectedActivityId ? ' is-active' : '');
      li.setAttribute('role', 'option');
      li.dataset.id = a.id;
      li.innerHTML = `<span class="select-option-dot" style="background:${a.color}"></span><span>${escapeHtml(a.name)}</span>`;
      els.activityOptions.appendChild(li);
    }
  }

  function openDropdown() {
    if (els.activityDropdownBtn.disabled) return;
    els.activityOptions.hidden = false;
    els.activityDropdown.classList.add('is-open');
    els.activityDropdownBtn.setAttribute('aria-expanded', 'true');
    state.dropdownOpen = true;
  }

  function closeDropdown() {
    els.activityOptions.hidden = true;
    els.activityDropdown.classList.remove('is-open');
    els.activityDropdownBtn.setAttribute('aria-expanded', 'false');
    state.dropdownOpen = false;
  }

  els.activityDropdownBtn.addEventListener('click', () => {
    state.dropdownOpen ? closeDropdown() : openDropdown();
  });

  els.activityOptions.addEventListener('click', async (e) => {
    const li = e.target.closest('.select-option');
    if (!li) return;
    const id = li.dataset.id;
    closeDropdown();
    if (id === state.selectedActivityId) return;
    state.selectedActivityId = id;
    renderDropdownTrigger();
    renderActivityOptions();
    if (state.currentSession) {
      state.currentSession = await window.api.switchTimer(id);
      renderTimerIdleState();
      await refreshBaselines();
      showToast('Aktivita prepnuta');
    }
  });

  document.addEventListener('click', (e) => {
    if (state.dropdownOpen && !els.activityDropdown.contains(e.target)) closeDropdown();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.dropdownOpen) closeDropdown();
  });

  function renderManageList() {
    els.manageList.innerHTML = '';
    if (state.activities.length === 0) {
      const li = document.createElement('li');
      li.className = 'empty-note';
      li.textContent = 'Zadne aktivity. Vytvor prvni pomoci "+ Novou".';
      els.manageList.appendChild(li);
      return;
    }
    for (const a of state.activities) {
      const li = document.createElement('li');
      li.className = 'manage-item';
      li.innerHTML = `
        <span class="breakdown-dot" style="background:${a.color}"></span>
        <span>${escapeHtml(a.name)}</span>
        <button data-id="${a.id}" title="Smazat">Smazat</button>
      `;
      els.manageList.appendChild(li);
    }
  }

  els.manageList.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-id]');
    if (!btn) return;
    try {
      await window.api.removeActivity(btn.dataset.id);
      await loadActivities();
    } catch (err) {
      showToast(err.message || 'Aktivitu nelze smazat');
    }
  });

  // ---------- Timer status (pill / dot) ----------

  function renderTimerIdleState() {
    els.statusDot.classList.toggle('is-active', !!state.currentSession && !state.isIdle);
    els.statusDot.classList.toggle('is-idle', !!state.currentSession && state.isIdle);

    if (!state.currentSession) {
      els.statusPill.textContent = 'Zastaveno';
      els.statusPill.className = 'meta-pill';
      els.idleText.textContent = '';
      els.startStopBtn.textContent = 'Start';
      els.startStopBtn.classList.remove('is-stop');
    } else if (state.isIdle) {
      els.statusPill.textContent = 'Necinnost';
      els.statusPill.className = 'meta-pill is-idle';
      const m = Math.floor((state.idleSeconds || 0) / 60);
      const s = (state.idleSeconds || 0) % 60;
      els.idleText.textContent = `${m}:${String(s).padStart(2, '0')}`;
      els.startStopBtn.textContent = 'Stop';
      els.startStopBtn.classList.add('is-stop');
    } else {
      els.statusPill.textContent = 'Aktivni';
      els.statusPill.className = 'meta-pill is-running';
      els.idleText.textContent = '';
      els.startStopBtn.textContent = 'Stop';
      els.startStopBtn.classList.add('is-stop');
    }
  }

  // ---------- Baselines (completed-session totals, refetched on session boundaries) ----------

  async function refreshBaselines() {
    state.todayBounds = getRangeBounds('day');
    state.rangeBounds = getRangeBounds(state.range);

    const [todaySummary, rangeSummary, daily] = await Promise.all([
      window.api.getSummary(state.todayBounds.start, state.todayBounds.end, true),
      window.api.getSummary(state.rangeBounds.start, state.rangeBounds.end, true),
      window.api.getDaily(state.range === 'month' ? 30 : 7)
    ]);

    state.todayBaselineMs = todaySummary.totalActiveMs;
    state.todayBreakdownBaseline = {};
    for (const b of todaySummary.breakdown) state.todayBreakdownBaseline[b.activityId] = b.durationMs;

    state.rangeTotalActiveBaseline = rangeSummary.totalActiveMs;
    state.rangeTotalIdleBaseline = rangeSummary.totalIdleMs;
    state.rangeBreakdownBaseline = rangeSummary.breakdown;

    state.dailyData = daily;
    renderChart(daily, true);
    renderLiveNumbers();
  }

  // Recomputes every number that depends on "now" - called every second.
  function renderLiveNumbers() {
    const now = Date.now();
    const session = state.currentSession;

    // Main day timer
    let todayTotal = state.todayBaselineMs;
    if (session) todayTotal += liveActiveMs(session, state.todayBounds.start, state.todayBounds.end, now);
    els.timerValue.textContent = formatHMS(todayTotal);

    // "This activity today" mini stat
    const selected = state.selectedActivityId;
    if (selected) {
      let selectedTodayMs = state.todayBreakdownBaseline[selected] || 0;
      if (session && session.activityId === selected) {
        selectedTodayMs += liveActiveMs(session, state.todayBounds.start, state.todayBounds.end, now);
      }
      els.activityTodayStat.hidden = false;
      els.activityTodayValue.textContent = formatHMS(selectedTodayMs);
    } else {
      els.activityTodayStat.hidden = true;
    }

    // Selected-tab totals + breakdown
    let rangeActive = state.rangeTotalActiveBaseline;
    let rangeIdle = state.rangeTotalIdleBaseline;
    const liveByActivity = {};
    if (session && state.rangeBounds) {
      const liveActive = liveActiveMs(session, state.rangeBounds.start, state.rangeBounds.end, now);
      const liveIdle = liveIdleMs(session, state.rangeBounds.start, state.rangeBounds.end, now);
      rangeActive += liveActive;
      rangeIdle += liveIdle;
      liveByActivity[session.activityId] = liveActive;
    }
    els.totalActive.textContent = formatHM(rangeActive);
    els.totalIdle.textContent = formatHM(rangeIdle);
    renderBreakdown(state.rangeBreakdownBaseline, liveByActivity, session ? session.activityId : null);

    // Live-update today's bar in the chart without a full redraw
    updateTodayChartBar(todayTotal);

    // Day rollover safety check (in case the app stays open across midnight)
    if (state.todayBounds && now >= state.todayBounds.end) {
      refreshBaselines();
    }
  }

  function renderBreakdown(baseline, liveByActivity, liveActivityId) {
    const merged = baseline.map((b) => ({ ...b }));
    if (liveActivityId && liveByActivity[liveActivityId] !== undefined) {
      const existing = merged.find((b) => b.activityId === liveActivityId);
      if (existing) {
        existing.durationMs += liveByActivity[liveActivityId];
      } else {
        const activity = state.activities.find((a) => a.id === liveActivityId);
        merged.push({
          activityId: liveActivityId,
          name: activity ? activity.name : 'Aktivita',
          color: activity ? activity.color : '#888888',
          durationMs: liveByActivity[liveActivityId]
        });
      }
    }
    merged.sort((a, b) => b.durationMs - a.durationMs);

    els.breakdownList.innerHTML = '';
    if (merged.length === 0) {
      const li = document.createElement('li');
      li.className = 'empty-note';
      li.textContent = 'Zatim zadna data pro toto obdobi.';
      els.breakdownList.appendChild(li);
      return;
    }
    const max = Math.max(...merged.map((b) => b.durationMs), 1);
    for (const b of merged) {
      const li = document.createElement('li');
      li.className = 'breakdown-item' + (b.activityId === liveActivityId ? ' is-live' : '');
      const pct = Math.max(4, Math.round((b.durationMs / max) * 100));
      li.innerHTML = `
        <span class="breakdown-dot" style="background:${b.color}"></span>
        <span class="breakdown-name">${escapeHtml(b.name)}</span>
        <span class="breakdown-value">${formatHM(b.durationMs)}</span>
        <div class="breakdown-bar-wrap"><div class="breakdown-bar" style="width:${pct}%; background:${b.color}"></div></div>
      `;
      els.breakdownList.appendChild(li);
    }
  }

  // ---------- Start / Stop ----------

  els.startStopBtn.addEventListener('click', async () => {
    if (state.currentSession) {
      await window.api.stopTimer();
      state.currentSession = null;
      state.isIdle = false;
      renderTimerIdleState();
      await refreshBaselines();
    } else {
      const id = state.selectedActivityId;
      if (!id) return;
      state.currentSession = await window.api.startTimer(id);
      renderTimerIdleState();
      await refreshBaselines();
    }
  });

  let tickTimer = null;
  function startLocalTicker() {
    if (tickTimer) return;
    tickTimer = setInterval(renderLiveNumbers, 1000);
  }

  window.api.onTick((payload) => {
    state.currentSession = payload.currentSession;
    state.isIdle = payload.isIdle;
    state.idleSeconds = payload.idleSeconds || 0;
    renderTimerIdleState();
    renderLiveNumbers();
  });

  window.api.onIdleStatus(({ isIdle }) => {
    state.isIdle = isIdle;
    renderTimerIdleState();
  });

  window.api.onDegraded(() => {
    showToast('Globalni sledovani aktivity se nepodarilo spustit - necinnost se nebude detekovat mimo okno.');
  });

  // ---------- Idle prompt modal ----------

  window.api.onIdlePrompt(({ durationMs, promptSeconds }) => {
    const minutes = Math.round(durationMs / 60000);
    els.idleDuration.textContent = minutes <= 0 ? 'mene nez minutu' : `${minutes} ${minutes === 1 ? 'minutu' : (minutes < 5 ? 'minuty' : 'minut')}`;
    els.idleModal.hidden = false;

    els.idleTimeoutBar.style.transition = 'none';
    els.idleTimeoutBar.style.transform = 'scaleX(1)';
    requestAnimationFrame(() => {
      els.idleTimeoutBar.style.transition = `transform ${promptSeconds}s linear`;
      els.idleTimeoutBar.style.transform = 'scaleX(0)';
    });
  });

  window.api.onIdleResolved(() => {
    els.idleModal.hidden = true;
  });

  els.idleKeepBtn.addEventListener('click', async () => {
    await window.api.resolveIdle(true);
    els.idleModal.hidden = true;
    showToast('Cas zachovan jako aktivni');
  });

  els.idleDiscardBtn.addEventListener('click', async () => {
    await window.api.resolveIdle(false);
    els.idleModal.hidden = true;
    showToast('Cas odecten jako necinnost');
  });

  // ---------- Add activity modal ----------

  els.addActivityBtn.addEventListener('click', () => {
    els.addActivityError.hidden = true;
    els.newActivityName.value = '';
    els.addModal.hidden = false;
    els.newActivityName.focus();
  });

  els.cancelAddBtn.addEventListener('click', () => { els.addModal.hidden = true; });
  els.confirmAddBtn.addEventListener('click', confirmAddActivity);
  els.newActivityName.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') confirmAddActivity();
  });

  async function confirmAddActivity() {
    const name = els.newActivityName.value;
    try {
      const activity = await window.api.addActivity(name);
      await loadActivities();
      state.selectedActivityId = activity.id;
      renderDropdownTrigger();
      renderActivityOptions();
      els.addModal.hidden = true;
    } catch (err) {
      els.addActivityError.textContent = err.message || 'Nepodarilo se vytvorit aktivitu';
      els.addActivityError.hidden = false;
    }
  }

  // ---------- Manage panel ----------

  els.manageActivitiesBtn.addEventListener('click', () => {
    els.settingsModal.hidden = true;
    els.managePanel.hidden = false;
  });
  els.closeManageBtn.addEventListener('click', () => { els.managePanel.hidden = true; });

  // ---------- Settings modal ----------

  els.settingsBtn.addEventListener('click', async () => {
    state.settings = await window.api.getSettings();
    els.idleTimeoutInput.value = state.settings.idleTimeoutMinutes;
    els.settingsModal.hidden = false;
  });

  els.cancelSettingsBtn.addEventListener('click', () => { els.settingsModal.hidden = true; });

  els.saveSettingsBtn.addEventListener('click', async () => {
    const minutes = Math.min(60, Math.max(1, parseInt(els.idleTimeoutInput.value, 10) || 5));
    await window.api.updateSettings({ idleTimeoutMinutes: minutes });
    els.settingsModal.hidden = true;
    showToast('Nastaveni ulozeno');
  });

  // ---------- History tabs ----------

  els.tabs.forEach((tab) => {
    tab.addEventListener('click', async () => {
      els.tabs.forEach((t) => t.classList.remove('is-active'));
      tab.classList.add('is-active');
      state.range = tab.dataset.range;
      await refreshBaselines();
    });
  });

  // ---------- Chart ----------

  function isToday(dateStr) {
    const today = new Date();
    const todayStr = new Date(today.getFullYear(), today.getMonth(), today.getDate()).toISOString().slice(0, 10);
    return dateStr === todayStr;
  }

  function renderChart(daily) {
    const svg = els.chartSvg;
    svg.innerHTML = '';
    state.chartRects = [];
    const W = 600, H = 140, padBottom = 22, padTop = 10;
    const maxBaseline = Math.max(...daily.map((d) => d.totalActiveMs), 1, 60 * 60000);
    const barWidth = W / daily.length;
    const ns = 'http://www.w3.org/2000/svg';

    daily.forEach((d, i) => {
      const barH = ((H - padBottom - padTop) * d.totalActiveMs) / maxBaseline;
      const x = i * barWidth + barWidth * 0.22;
      const w = barWidth * 0.56;
      const y = H - padBottom - barH;

      const rect = document.createElementNS(ns, 'rect');
      rect.setAttribute('x', x);
      rect.setAttribute('y', y);
      rect.setAttribute('width', w);
      rect.setAttribute('height', Math.max(barH, 1));
      rect.setAttribute('rx', 2);
      rect.setAttribute('class', 'chart-bar');
      rect.setAttribute('fill', isToday(d.date) ? 'var(--accent)' : 'var(--surface-3)');
      svg.appendChild(rect);

      state.chartRects.push({ date: d.date, rect, x, w });

      if (daily.length <= 8) {
        const text = document.createElementNS(ns, 'text');
        text.setAttribute('x', x + w / 2);
        text.setAttribute('y', H - 6);
        text.setAttribute('text-anchor', 'middle');
        text.setAttribute('font-size', '9');
        text.setAttribute('fill', 'var(--text-faint)');
        text.setAttribute('font-family', 'Inter, sans-serif');
        text.textContent = d.label;
        svg.appendChild(text);
      }
    });

    state.chartMax = maxBaseline;
  }

  function updateTodayChartBar(todayTotalMs) {
    if (!state.chartRects || !state.chartRects.length) return;
    const todayStr = new Date().toISOString().slice(0, 10);
    const entry = state.chartRects.find((r) => r.date === todayStr);
    if (!entry) return;
    const H = 140, padBottom = 22, padTop = 10;
    const max = Math.max(state.chartMax, todayTotalMs, 1);
    const barH = ((H - padBottom - padTop) * todayTotalMs) / max;
    entry.rect.setAttribute('y', H - padBottom - barH);
    entry.rect.setAttribute('height', Math.max(barH, 1));
  }

  // ---------- Export ----------

  els.exportBtn.addEventListener('click', async () => {
    const result = await window.api.exportCsv();
    if (!result.canceled) showToast('Export ulozen');
  });

  // ---------- Init ----------

  async function init() {
    state.settings = await window.api.getSettings();
    applyTheme(state.settings.theme || 'dark');

    await loadActivities();

    const timerState = await window.api.getTimerState();
    state.currentSession = timerState.currentSession;
    state.isIdle = timerState.isIdle;
    if (state.currentSession) state.selectedActivityId = state.currentSession.activityId;
    renderDropdownTrigger();
    renderActivityOptions();
    renderTimerIdleState();

    await refreshBaselines();
    startLocalTicker();

    // Safety net: re-sync baselines periodically in case the app was left
    // open for a long time (covers day rollover and any drift).
    setInterval(refreshBaselines, 30000);
  }

  init();
})();
