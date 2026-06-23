'use strict';

const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { Store } = require('./lib/store');
const { ActivityTracker } = require('./lib/tracker');

let mainWindow = null;
let tray = null;
let isQuitting = false;

const userDataDir = app.getPath('userData');
const dataFilePath = path.join(userDataDir, 'data.json');

const store = new Store(dataFilePath);
const tracker = new ActivityTracker(store);

// Pending idle decision waiting on the renderer's keep/discard answer.
let pendingIdle = null; // { sessionId, start, end, timeoutHandle }

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 980,
    height: 720,
    minWidth: 760,
    minHeight: 560,
    backgroundColor: '#14151A',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    },
    show: false
  });

  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  // Minimize to tray instead of quitting, unless the user explicitly
  // chose "Ukoncit" from the tray menu.
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

function createTray() {
  const iconPath = path.join(__dirname, 'assets', 'icon.png');
  const trayIcon = nativeImage.createFromPath(iconPath);
  tray = new Tray(trayIcon.resize({ width: 16, height: 16 }));
  tray.setToolTip('TimeTrack');

  const menu = Menu.buildFromTemplate([
    {
      label: 'Otevrit TimeTrack',
      click: () => {
        mainWindow.show();
      }
    },
    { type: 'separator' },
    {
      label: 'Ukoncit',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(menu);
  tray.on('click', () => {
    mainWindow.isVisible() ? mainWindow.hide() : mainWindow.show();
  });
}

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function clearPendingIdle() {
  if (pendingIdle && pendingIdle.timeoutHandle) {
    clearTimeout(pendingIdle.timeoutHandle);
  }
  pendingIdle = null;
}

// ---------- Tracker event wiring ----------

tracker.on('tick', (payload) => {
  const current = store.getCurrentSession();
  send('tracker:tick', {
    ...payload,
    currentSession: current
  });
});

tracker.on('idle-started', () => {
  send('tracker:idle-status', { isIdle: true });
});

tracker.on('idle-ended', ({ start, end, durationMs }) => {
  const current = store.getCurrentSession();
  send('tracker:idle-status', { isIdle: false });

  // Ignore trivially short idle blips (under the configured timeout
  // this never fires anyway, but guard against zero-length edge cases).
  if (!current || durationMs < 1000) return;

  store.addIdleBlock(current.id, start, end);
  clearPendingIdle();

  const promptSeconds = store.getSettings().idlePromptSeconds || 20;
  pendingIdle = {
    sessionId: current.id,
    start,
    end,
    timeoutHandle: setTimeout(() => {
      // No response in time: default to the safe choice (discard,
      // i.e. do not count it as active work).
      store.resolveIdleBlock(current.id, start, false);
      send('tracker:idle-resolved', { auto: true, kept: false });
      pendingIdle = null;
    }, promptSeconds * 1000)
  };

  send('tracker:idle-prompt', { durationMs, promptSeconds });
});

tracker.on('degraded', (message) => {
  send('tracker:degraded', { message });
});

// ---------- IPC handlers ----------

ipcMain.handle('activities:list', () => store.listActivities());

ipcMain.handle('activities:add', (_e, name) => store.addActivity(name));

ipcMain.handle('activities:rename', (_e, { id, name }) => store.renameActivity(id, name));

ipcMain.handle('activities:remove', (_e, id) => {
  store.removeActivity(id);
  return true;
});

ipcMain.handle('timer:state', () => {
  const current = store.getCurrentSession();
  return {
    currentSession: current,
    isIdle: tracker.isIdle,
    degraded: !!tracker.degraded
  };
});

ipcMain.handle('timer:start', (_e, activityId) => store.startSession(activityId));

ipcMain.handle('timer:switch', (_e, activityId) => store.switchSession(activityId));

ipcMain.handle('timer:stop', () => store.endSession());

ipcMain.handle('idle:resolve', (_e, kept) => {
  if (!pendingIdle) return false;
  store.resolveIdleBlock(pendingIdle.sessionId, pendingIdle.start, kept);
  clearTimeout(pendingIdle.timeoutHandle);
  pendingIdle = null;
  return true;
});

ipcMain.handle('history:summary', (_e, { rangeStart, rangeEnd }) => store.summarize(rangeStart, rangeEnd));

ipcMain.handle('history:daily', (_e, days) => store.dailyTotals(days));

ipcMain.handle('settings:get', () => store.getSettings());

ipcMain.handle('settings:update', (_e, patch) => {
  const settings = store.updateSettings(patch);
  if (patch.idleTimeoutMinutes) tracker.setIdleTimeoutMinutes(patch.idleTimeoutMinutes);
  return settings;
});

ipcMain.handle('export:csv', async () => {
  const rows = store.exportRows();
  const header = ['Aktivita', 'Zacatek', 'Konec', 'Aktivni minuty', 'Necinnost minuty'];
  const lines = [header.join(';')];
  for (const r of rows) {
    lines.push([r.aktivita, r.zacatek, r.konec, r.aktivniMinuty, r.nečinnostMinuty]
      .map((v) => String(v).replace(/;/g, ',')).join(';'));
  }
  // UTF-8 BOM so Excel on Windows recognises the encoding and renders
  // diacritics correctly instead of garbling them.
  const csv = '\uFEFF' + lines.join('\r\n');

  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
    title: 'Export do Excelu',
    defaultPath: path.join(app.getPath('documents'), `timetrack-export-${Date.now()}.csv`),
    filters: [{ name: 'CSV (Excel)', extensions: ['csv'] }]
  });
  if (canceled || !filePath) return { canceled: true };

  fs.writeFileSync(filePath, csv, 'utf-8');
  shell.showItemInFolder(filePath);
  return { canceled: false, filePath };
});

// ---------- App lifecycle ----------

app.whenReady().then(() => {
  createWindow();
  createTray();
  tracker.start();
});

app.on('window-all-closed', () => {
  // No-op: window hides to tray instead of closing the app. The app
  // only fully quits via the tray menu's "Ukoncit".
});

app.on('before-quit', () => {
  isQuitting = true;
  tracker.stop();
  store.endSession();
});
