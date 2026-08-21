const { contextBridge, ipcRenderer } = require('electron');

// Expose a safe, typed API to renderer processes
contextBridge.exposeInMainWorld('api', {
  // Config
  getConfig: () => ipcRenderer.invoke('get-config'),
  saveConfig: (config) => ipcRenderer.invoke('save-config', config),
  saveCredentialsOnly: (creds) => ipcRenderer.invoke('save-credentials-only', creds),
  resetUploadHistory: () => ipcRenderer.invoke('reset-upload-history'),

  // Sync control
  startSync: () => ipcRenderer.invoke('start-sync'),
  stopSync: () => ipcRenderer.invoke('stop-sync'),
  getSyncStatus: () => ipcRenderer.invoke('get-sync-status'),

  // Connection
  testConnection: () => ipcRenderer.invoke('test-connection'),
  aprimoSignIn:  () => ipcRenderer.invoke('aprimo-sign-in'),
  aprimoSignOut: () => ipcRenderer.invoke('aprimo-sign-out'),
  openAprimo: () => ipcRenderer.invoke('open-aprimo'),

  // File picker
  browseFolder: () => ipcRenderer.invoke('browse-folder'),

  // Classifications
  fetchClassifications: (search) => ipcRenderer.invoke('fetch-classifications', search),

  // Log
  getLog: () => ipcRenderer.invoke('get-log'),
  openLog: () => ipcRenderer.invoke('open-log'),
  openLogFolder: () => ipcRenderer.invoke('open-log-folder'),

  // Event subscriptions (renderer listens for main-process events)
  onSyncStatus: (cb) => ipcRenderer.on('sync-status', (_, data) => cb(data)),
  onLogEntry: (cb) => ipcRenderer.on('log-entry', (_, data) => cb(data)),
  onConfigError: (cb) => ipcRenderer.on('show-config-error', (_, msg) => cb(msg)),

  // Cleanup
  removeAllListeners: (channel) => ipcRenderer.removeAllListeners(channel)
});
