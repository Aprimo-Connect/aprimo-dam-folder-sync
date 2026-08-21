const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const chokidar = require('chokidar');
const { app } = require('electron');

// Files to always ignore — base list, extended per-source below
const IGNORE_BASE = [
  /\.DS_Store$/,
  /Thumbs\.db$/,
  /desktop\.ini$/,
  /~\$/,             // Office temp files
  /\.tmp$/i,
  /\.crdownload$/i,  // Chrome partial downloads
  /\.part$/i,
  /\._/,             // macOS resource forks
];

// Source-specific ignore patterns
const IGNORE_PER_SOURCE = {
  dropbox: [
    /\.dropbox$/,
    /\.dropbox\.attr$/,
    /\.dropbox\.cache/i
  ],
  box: [
    /\.boxsync$/i,
    /\.box-sync-info/i,
    /^\.box_cache/i
  ],
  googledrive: [
    /\.tmp\.driveupload$/i,
    /\.tmp\.drivedownload$/i,
    /\.gdoc$/i,           // Google Docs shortcut — cloud-only, not a real file
    /\.gsheet$/i,
    /\.gslides$/i,
    /\.gform$/i,
    /\.gdraw$/i,
    /\.gmap$/i
  ],
  sharepoint: [
    /\.url$/i,            // SharePoint web-only shortcut
    /\.tmp$/i,            // OneDrive temp files (extra to base)
    /~tmp$/i,
    /^\.849C9593-D756-4E56-8D6E-42412F2A707B/i  // OneDrive lock file prefix
  ]
};

function ignorePatternsFor(source) {
  return [...IGNORE_BASE, ...(IGNORE_PER_SOURCE[source] || [])];
}

// Display labels used as the leading segment of collection names
const SOURCE_LABELS = {
  dropbox:     'Dropbox',
  box:         'Box',
  googledrive: 'GoogleDrive',
  sharepoint:  'SharePoint'
};

/**
 * Turn a raw name like "Dropbox-Product / Launch-Q3 2025" into something
 * safe for a DAM collection title. Aprimo accepts most characters but we
 * still trim, collapse whitespace, and strip characters that commonly
 * cause trouble (path separators, control chars).
 */
function sanitiseCollectionName(name) {
  return String(name)
    .replace(/[\x00-\x1f\x7f]/g, '')  // control chars
    .replace(/[\\/]/g, '-')            // path separators become hyphens
    .replace(/\s+/g, ' ')              // collapse whitespace
    .trim()
    .slice(0, 255);                    // Aprimo title length safety
}

/**
 * Persistent state — records which files we've already uploaded and which
 * collections we've created for which subfolders. Both survive app restarts
 * so we don't create duplicates when the app is reopened.
 *
 * Files are keyed by a hash of `absolute-path + size + mtime` so that if a
 * file gets modified, we treat it as new. Same-content re-adds don't repeat.
 */
class UploadState {
  constructor() {
    this._path = path.join(app.getPath('userData'), 'upload-state.json');
    this._data = this._load();
  }
  _load() {
    try {
      if (fs.existsSync(this._path)) {
        return JSON.parse(fs.readFileSync(this._path, 'utf8'));
      }
    } catch {}
    return { uploaded: {}, collections: {} };
  }
  _saveDebounced() {
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      try { fs.writeFileSync(this._path, JSON.stringify(this._data, null, 2), 'utf8'); }
      catch {}
    }, 500);
  }

  // File dedupe helpers
  static fileKey(absPath, size, mtimeMs) {
    return crypto.createHash('sha1')
      .update(`${absPath.toLowerCase()}|${size}|${Math.floor(mtimeMs)}`)
      .digest('hex');
  }
  hasUploaded(key) { return !!this._data.uploaded[key]; }
  markUploaded(key, meta) {
    this._data.uploaded[key] = { ts: new Date().toISOString(), ...meta };
    this._saveDebounced();
  }

  // Collection cache (keyed by absolute folder path, lowercased)
  static folderKey(absPath) { return absPath.toLowerCase(); }
  getCollection(folderPath) {
    return this._data.collections[UploadState.folderKey(folderPath)] || null;
  }
  setCollection(folderPath, id, name) {
    this._data.collections[UploadState.folderKey(folderPath)] = { id, name, ts: new Date().toISOString() };
    this._saveDebounced();
  }
}

class FolderWatcher {
  constructor(config, aprimoClient, onEvent) {
    this._config     = config;
    this._client     = aprimoClient;
    this._onEvent    = onEvent;
    this._watcher    = null;
    this._queue      = [];
    this._queuedSet  = new Set();
    this._inFlight   = new Set();
    this._processing = false;
    this._state = new UploadState();
    this._collectionLocks = new Map();
  }

  start() {
    const watchFolder = this._config.get('watchFolder');
    const source      = this._config.get('source') || 'other';

    if (!watchFolder || !fs.existsSync(watchFolder)) {
      return { success: false, error: `Watch folder does not exist: ${watchFolder}` };
    }

    if (this._watcher) {
      return { success: true, alreadyRunning: true };
    }

    // Stability window: 5s default, but Box/Google Drive placeholders often
    // take longer to hydrate on first access, so we honour the configured value.
    const stabilityMs = Number(this._config.get('syncIntervalMs')) || 5000;
    const patterns    = ignorePatternsFor(source);

    this._watcher = chokidar.watch(watchFolder, {
      persistent: true,
      ignoreInitial: false,
      awaitWriteFinish: {
        stabilityThreshold: stabilityMs,
        pollInterval: 500
      },
      // Watch nested subfolders too — collection names reflect the full
      // path (e.g. Dropbox-Images-Nature for a file in Images/Nature/).
      // 10 levels is more than any real DAM use case needs.
      depth: 10,
      ignored: (filePath) => {
        const base = path.basename(filePath);
        return patterns.some(pat => pat.test(base));
      }
    });

    this._watcher.on('add', (filePath) => this._enqueue(filePath));
    this._watcher.on('error', (err) => {
      this._onEvent({ type: 'error', message: `Watcher error: ${err.message}` });
    });

    return { success: true };
  }

  stop() {
    if (this._watcher) {
      this._watcher.close();
      this._watcher = null;
    }
    this._queue = [];
    this._queuedSet.clear();
    this._inFlight.clear();
    this._processing = false;
    this._collectionLocks.clear();
    // NOTE: we do NOT clear this._state — persistent dedupe survives across sessions
  }

  _enqueue(filePath) {
    const abs = path.resolve(filePath);

    // Skip directories
    try {
      if (fs.statSync(abs).isDirectory()) return;
    } catch { return; }

    // Dedupe: already queued or currently being processed
    if (this._queuedSet.has(abs) || this._inFlight.has(abs)) {
      return;
    }

    // Persistent dedupe: already uploaded this exact file (same path + size + mtime)
    try {
      const s = fs.statSync(abs);
      const key = UploadState.fileKey(abs, s.size, s.mtimeMs);
      if (this._state.hasUploaded(key)) {
        this._onEvent({
          type: 'info',
          message: `Already uploaded, skipping: ${path.basename(abs)}`
        });
        return;
      }
    } catch { /* fall through — validation happens again in _processFile */ }

    this._queuedSet.add(abs);
    this._queue.push(abs);
    this._onEvent({ type: 'queued', message: `Queued: ${path.basename(abs)}`, filePath: abs });

    this._processQueue();
  }

  async _processQueue() {
    if (this._processing) return;       // atomic check (single-threaded event loop)
    this._processing = true;

    try {
      while (this._queue.length > 0) {
        const filePath = this._queue.shift();
        this._queuedSet.delete(filePath);
        this._inFlight.add(filePath);
        try {
          await this._processFile(filePath);
        } finally {
          this._inFlight.delete(filePath);
        }
      }
    } finally {
      this._processing = false;
    }
  }

  async _processFile(filePath) {
    const fileName     = path.basename(filePath);
    const parentFolder = path.dirname(filePath);
    const watchFolder  = this._config.get('watchFolder');

    this._onEvent({ type: 'uploading', message: `Uploading: ${fileName}`, filePath });

    try {
      // ── Validate file is still accessible ──────────────────────────────
      if (!fs.existsSync(filePath)) {
        this._onEvent({ type: 'warn', message: `Skipped (file disappeared): ${fileName}` });
        return;
      }

      const stat = fs.statSync(filePath);
      if (stat.size === 0) {
        this._onEvent({ type: 'warn', message: `Skipped (empty file): ${fileName}` });
        return;
      }

      // Re-check persistent dedupe RIGHT before uploading (file may have been
      // uploaded via another queue entry, or from a prior session)
      const fileKey = UploadState.fileKey(filePath, stat.size, stat.mtimeMs);
      if (this._state.hasUploaded(fileKey)) {
        this._onEvent({ type: 'info', message: `Already uploaded, skipping: ${fileName}` });
        return;
      }

      // ── Resolve collection (with lock to prevent race) ─────────────────
      // Naming convention: <Source>-<segment1>-<segment2>-... using the
      // path segments from the watch folder root down to the file's parent.
      // Files sitting directly in the watch folder root get no collection.
      // Examples (with Source = Dropbox):
      //   watchFolder/file.jpg               → no collection
      //   watchFolder/Images/file.jpg        → "Dropbox-Images"
      //   watchFolder/Images/Nature/file.jpg → "Dropbox-Images-Nature"
      let collectionId = null;
      let collectionName = null;
      if (this._config.get('createCollections')) {
        const relPath = path.relative(path.resolve(watchFolder), path.resolve(parentFolder));
        // relPath is '' when the file is at the watch root — no collection then
        if (relPath && relPath !== '.') {
          const source = this._config.get('source') || 'dropbox';
          const sourceLabel = SOURCE_LABELS[source] || source;
          const segments = relPath.split(path.sep).filter(Boolean);
          const rawName = [sourceLabel, ...segments].join('-');
          const sanitised = sanitiseCollectionName(rawName);
          const info = await this._getOrCreateCollection(sanitised, parentFolder);
          collectionId   = info.id;
          collectionName = info.name;
        }
      }

      // ── Resolve classification (required) ───────────────────────────────
      const classificationId = this._config.get('classificationId') || null;

      // ── Upload to Aprimo ────────────────────────────────────────────────
      const { recordId } = await this._client.processFile(filePath, {
        collectionId,
        classificationId
      });

      // Mark as uploaded BEFORE moving/deleting the file
      this._state.markUploaded(fileKey, {
        fileName, recordId, collectionId, collectionName
      });

      this._onEvent({
        type: 'success',
        message: `Uploaded: ${fileName} → Record ${recordId}${collectionId ? ` (collection: ${collectionName})` : ''}`,
        filePath, recordId, collectionId
      });

      // File stays in place — persistent dedupe prevents re-upload

    } catch (err) {
      this._onEvent({
        type: 'error',
        message: `Failed: ${fileName} — ${err.message}`,
        filePath, error: err.message
      });
    }
  }

  /**
   * Resolve — or create — the DAM collection that corresponds to a local
   * subfolder. Multiple files landing in the same subfolder converge onto a
   * single collection creation via a per-folder promise lock. Result is
   * persisted so restarts reuse the existing collection instead of making a
   * new one.
   */
  async _getOrCreateCollection(folderName, folderPath) {
    // Persistent cache first
    const cached = this._state.getCollection(folderPath);
    if (cached) return cached;

    // In-flight lock: if another file in the same folder is already creating
    // this collection, wait on its promise instead of racing
    if (this._collectionLocks.has(folderPath)) {
      return this._collectionLocks.get(folderPath);
    }

    const creation = (async () => {
      this._onEvent({ type: 'info', message: `Creating DAM collection: "${folderName}"` });
      const id = await this._client.createCollection(folderName);
      this._state.setCollection(folderPath, id, folderName);
      this._onEvent({ type: 'info', message: `Collection created: "${folderName}" (${id})` });
      return { id, name: folderName };
    })();

    this._collectionLocks.set(folderPath, creation);
    try {
      return await creation;
    } finally {
      this._collectionLocks.delete(folderPath);
    }
  }
}

module.exports = FolderWatcher;
