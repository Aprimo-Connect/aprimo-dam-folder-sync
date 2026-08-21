const { app, BrowserWindow, Tray, Menu, ipcMain, shell, dialog, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const ConfigStore = require('./config-store');
const AprimoClient = require('./aprimo-client');
const FolderWatcher = require('./folder-watcher');

// ─── Globals ────────────────────────────────────────────────────────────────
let tray = null;
let mainWindow = null;
let logWindow = null;
let config = null;
let aprimoClient = null;
let folderWatcher = null;
let syncActive = false;
let logFilePath = null;

// ─── App Init ───────────────────────────────────────────────────────────────
app.whenReady().then(() => {
  config = new ConfigStore();
  aprimoClient = new AprimoClient(config, onSyncEvent);
  folderWatcher = new FolderWatcher(config, aprimoClient, onSyncEvent);

  // Set up log file — a rolling text file in userData
  const logDir = path.join(app.getPath('userData'), 'logs');
  try { fs.mkdirSync(logDir, { recursive: true }); } catch {}
  logFilePath = path.join(logDir, 'sync.log');

  // Rotate log if it's grown past ~5 MB
  try {
    if (fs.existsSync(logFilePath) && fs.statSync(logFilePath).size > 5 * 1024 * 1024) {
      const backup = path.join(logDir, 'sync.log.old');
      try { fs.unlinkSync(backup); } catch {}
      fs.renameSync(logFilePath, backup);
    }
  } catch {}

  // Session marker so users can easily see when the app started
  try {
    fs.appendFileSync(
      logFilePath,
      `\n=== App started ${new Date().toISOString()} — Aprimo DAM Folder Sync ===\n`,
      'utf8'
    );
  } catch {}

  createTray();
  createMainWindow();

  // Auto-start sync if previously running and configured
  if (config.get('autoStart') && config.isConfigured()) {
    startSync();
  }
});

app.on('window-all-closed', (e) => {
  // Keep app alive in tray even when all windows closed
  e.preventDefault();
});

app.on('before-quit', () => {
  folderWatcher.stop();
});

// ─── Tray ────────────────────────────────────────────────────────────────────
function createTray() {
  // Use a simple colored square as placeholder icon (real app would have .ico/.icns)
  const icon = nativeImage.createFromDataURL(getTrayIconDataUrl('idle'));
  tray = new Tray(icon);
  tray.setToolTip('Aprimo DAM Folder Sync');
  updateTrayMenu();

  tray.on('click', () => {
    if (mainWindow) {
      mainWindow.isVisible() ? mainWindow.hide() : mainWindow.show();
    }
  });
}

function updateTrayMenu() {
  const contextMenu = Menu.buildFromTemplate([
    {
      label: syncActive ? '● Sync Running' : '○ Sync Stopped',
      enabled: false
    },
    { type: 'separator' },
    {
      label: syncActive ? 'Stop Sync' : 'Start Sync',
      click: () => syncActive ? stopSync() : startSync()
    },
    {
      label: 'Settings',
      click: () => { mainWindow.show(); mainWindow.focus(); }
    },
    {
      label: 'View Log',
      click: () => createLogWindow()
    },
    {
      label: 'Show Log Folder',
      click: () => {
        if (logFilePath && fs.existsSync(logFilePath)) {
          shell.showItemInFolder(logFilePath);
        } else if (logFilePath) {
          shell.openPath(path.dirname(logFilePath));
        }
      }
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => { app.exit(0); }
    }
  ]);
  tray.setContextMenu(contextMenu);
}

function setTrayIcon(state) {
  if (!tray) return;
  tray.setImage(nativeImage.createFromDataURL(getTrayIconDataUrl(state)));
}

// ─── Main Settings Window ────────────────────────────────────────────────────
function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 620,
    height: 540,
    minWidth: 480,
    minHeight: 400,
    resizable: true,
    title: 'Aprimo DAM Folder Sync',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    },
    show: true,
    skipTaskbar: false
  });

  mainWindow.loadFile(path.join(__dirname, '../renderer/settings.html'));

  mainWindow.on('close', (e) => {
    e.preventDefault();
    mainWindow.hide();
  });
}

// ─── Log Window ──────────────────────────────────────────────────────────────
function createLogWindow() {
  if (logWindow && !logWindow.isDestroyed()) {
    logWindow.focus();
    return;
  }

  logWindow = new BrowserWindow({
    width: 720,
    height: 500,
    title: 'Sync Log',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  logWindow.loadFile(path.join(__dirname, '../renderer/log.html'));

  logWindow.on('closed', () => { logWindow = null; });
}

// ─── Sync Control ────────────────────────────────────────────────────────────
function startSync() {
  if (!config.isConfigured()) {
    mainWindow.show();
    mainWindow.webContents.send('show-config-error', 'Please complete all required settings before starting sync.');
    return;
  }

  const result = folderWatcher.start();
  if (result.success) {
    syncActive = true;
    setTrayIcon('syncing');
    updateTrayMenu();
    broadcastToWindows('sync-status', { active: true });
    onSyncEvent({ type: 'info', message: 'Sync started. Watching folder: ' + config.get('watchFolder') });
  } else {
    onSyncEvent({ type: 'error', message: 'Failed to start sync: ' + result.error });
    mainWindow.show();
  }
}

function stopSync() {
  folderWatcher.stop();
  syncActive = false;
  setTrayIcon('idle');
  updateTrayMenu();
  broadcastToWindows('sync-status', { active: false });
  onSyncEvent({ type: 'info', message: 'Sync stopped.' });
}

// ─── Sync Events → Renderer ──────────────────────────────────────────────────
const eventLog = [];

function onSyncEvent(event) {
  const entry = {
    ...event,
    timestamp: new Date().toISOString()
  };
  eventLog.push(entry);

  // Keep in-memory log to last 500 entries (UI display cap)
  if (eventLog.length > 500) eventLog.shift();

  // Append to on-disk log file — keeps a permanent record beyond the UI cap
  if (logFilePath) {
    const line = `[${entry.timestamp}] [${(entry.type || 'info').toUpperCase()}] ${entry.message}\n`;
    fs.appendFile(logFilePath, line, 'utf8', () => { /* swallow errors, don't crash */ });
  }

  // Flash tray on error
  if (event.type === 'error') {
    setTrayIcon('error');
    setTimeout(() => setTrayIcon(syncActive ? 'syncing' : 'idle'), 3000);
  }

  broadcastToWindows('log-entry', entry);
}

function broadcastToWindows(channel, data) {
  [mainWindow, logWindow].forEach(win => {
    if (win && !win.isDestroyed() && win.webContents) {
      win.webContents.send(channel, data);
    }
  });
}

// ─── IPC Handlers ────────────────────────────────────────────────────────────
ipcMain.handle('reset-upload-history', () => {
  try {
    const statePath = path.join(app.getPath('userData'), 'upload-state.json');
    if (fs.existsSync(statePath)) fs.unlinkSync(statePath);
    // Recreate the watcher's state instance so it picks up the empty file
    folderWatcher = new FolderWatcher(config, aprimoClient, onSyncEvent);
    if (syncActive) {
      // Re-arm the watcher without restarting chokidar for the still-running case:
      // simplest reliable path is a full stop + start
      stopSync();
      startSync();
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('get-config', () => config.getAll());
ipcMain.handle('get-log', () => eventLog);
ipcMain.handle('open-log', () => {
  createLogWindow();
  return true;
});
ipcMain.handle('open-log-folder', () => {
  if (logFilePath && fs.existsSync(logFilePath)) {
    shell.showItemInFolder(logFilePath);
  } else if (logFilePath) {
    shell.openPath(path.dirname(logFilePath));
  }
  return true;
});
ipcMain.handle('get-sync-status', () => ({ active: syncActive }));

ipcMain.handle('save-config', async (_, newConfig) => {
  try {
    const oldWatchFolder = config.get('watchFolder');
    config.setAll(newConfig);
    // Only restart the watcher if the watch folder actually changed —
    // otherwise chokidar re-emits `add` for every existing file and we get
    // duplicate uploads. Other setting changes (creds, classification,
    // after-upload behavior) don't require a restart to take effect.
    if (syncActive && newConfig.watchFolder && newConfig.watchFolder !== oldWatchFolder) {
      stopSync();
      startSync();
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Lightweight credentials-only save — used by Test Connection and the
// classification search so they can capture the latest credentials without
// running full validation (which requires watch folder + classification too)
// or restarting the sync.
// Save just tenant + client ID + client secret so the sign-in button has
// what it needs before the user has completed the whole form.
// Preserves stored secret if incoming is masked.
ipcMain.handle('save-credentials-only', async (_, { aprimoTenant, clientId, clientSecret }) => {
  try {
    if (aprimoTenant) config.set('aprimoTenant', aprimoTenant.trim());
    if (clientId)     config.set('clientId', clientId.trim());
    if (clientSecret && !clientSecret.startsWith('••••')) {
      config.set('clientSecret', clientSecret.trim());
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// Browser-based Aprimo sign-in (OAuth Authorization Code + PKCE)
ipcMain.handle('aprimo-sign-in', async () => {
  try {
    return await aprimoClient.startOAuth();
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('aprimo-sign-out', async () => {
  await aprimoClient.signOut();
  return { success: true };
});

ipcMain.handle('test-connection', async () => {
  try {
    const result = await aprimoClient.testConnection();
    return result;
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('browse-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
    title: 'Select the local folder to watch'
  });
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle('start-sync', () => startSync());
ipcMain.handle('stop-sync', () => stopSync());

ipcMain.handle('open-aprimo', () => {
  const tenant = config.get('aprimoTenant');
  if (tenant) shell.openExternal(`https://${tenant}.dam.aprimo.com`);
});

ipcMain.handle('fetch-classifications', async (_, search) => {
  try {
    return await aprimoClient.fetchClassifications({ search: search || '', take: 200 });
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ─── Tray Icon SVG → DataURL ─────────────────────────────────────────────────
function getTrayIconDataUrl(state) {
  const colors = { idle: '#94a3b8', syncing: '#22c55e', error: '#ef4444' };
  const color = colors[state] || colors.idle;
  // 16x16 circle icon encoded as PNG-like data URL via canvas would be ideal;
  // here we encode a minimal 1x1 px placeholder — real build uses .ico/.icns files
  return `data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAABHNCSVQICAgIfAhkiAAAAAlwSFlzAAAAdgAAAHYBTnsmCAAAABl0RVh0U29mdHdhcmUAd3d3Lmlua3NjYXBlLm9yZ5vuPBoAAABASURBVDiNY/z//z8DJYCJgULw////fxQNKDYwMDDYoItTbAAjuoRSDGBE16DEAEYGKgMjAwMDNv8TbQAA//8DACT7Hxv5mwAAAABJRU5ErkJggg==`;
}
