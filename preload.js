'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // Activities
  listActivities: () => ipcRenderer.invoke('activities:list'),
  addActivity: (name) => ipcRenderer.invoke('activities:add', name),
  renameActivity: (id, name) => ipcRenderer.invoke('activities:rename', { id, name }),
  removeActivity: (id) => ipcRenderer.invoke('activities:remove', id),

  // Timer
  getTimerState: () => ipcRenderer.invoke('timer:state'),
  startTimer: (activityId) => ipcRenderer.invoke('timer:start', activityId),
  switchTimer: (activityId) => ipcRenderer.invoke('timer:switch', activityId),
  stopTimer: () => ipcRenderer.invoke('timer:stop'),

  // Idle
  resolveIdle: (kept) => ipcRenderer.invoke('idle:resolve', kept),

  // History
  getSummary: (rangeStart, rangeEnd) => ipcRenderer.invoke('history:summary', { rangeStart, rangeEnd }),
  getDaily: (days) => ipcRenderer.invoke('history:daily', days),

  // Settings
  getSettings: () => ipcRenderer.invoke('settings:get'),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),

  // Export
  exportCsv: () => ipcRenderer.invoke('export:csv'),

  // Events pushed from main
  onTick: (cb) => ipcRenderer.on('tracker:tick', (_e, payload) => cb(payload)),
  onIdleStatus: (cb) => ipcRenderer.on('tracker:idle-status', (_e, payload) => cb(payload)),
  onIdlePrompt: (cb) => ipcRenderer.on('tracker:idle-prompt', (_e, payload) => cb(payload)),
  onIdleResolved: (cb) => ipcRenderer.on('tracker:idle-resolved', (_e, payload) => cb(payload)),
  onDegraded: (cb) => ipcRenderer.on('tracker:degraded', (_e, payload) => cb(payload))
});
