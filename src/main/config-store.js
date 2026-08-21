const fs = require('fs');
const path = require('path');
const { app } = require('electron');

// tenant, clientId, clientSecret, watchFolder, classification are required;
// signed-in state (tokens) is enforced separately
const REQUIRED_FIELDS = ['aprimoTenant', 'clientId', 'clientSecret', 'watchFolder', 'classificationId'];

const DEFAULTS = {
  // Source label (informational — drives ignore patterns + collection prefix)
  source: 'dropbox',              // 'dropbox' | 'box' | 'googledrive' | 'sharepoint'

  // Aprimo connection
  aprimoTenant: '',
  clientId: '',                   // OAuth Client ID
  clientSecret: '',               // OAuth Client Secret (Aprimo requires this even with PKCE)
  accessToken: '',                // captured via browser sign-in
  refreshToken: '',
  tokenExpiresAt: 0,
  userName: '',                   // display: signed-in user's name (for UI badge)
  userEmail: '',

  // Watch folder
  watchFolder: '',
  createCollections: true,

  // Classification (required by Aprimo on every record)
  classificationId: '',
  classificationName: '',

  // Misc
  autoStart: false,
  syncIntervalMs: 5000,
};

class ConfigStore {
  constructor() {
    this._path = path.join(app.getPath('userData'), 'config.json');
    this._data = this._load();
  }

  _load() {
    try {
      if (fs.existsSync(this._path)) {
        const raw = fs.readFileSync(this._path, 'utf8');
        return { ...DEFAULTS, ...JSON.parse(raw) };
      }
    } catch (e) {
      console.error('Config load error:', e.message);
    }
    return { ...DEFAULTS };
  }

  _save() {
    try {
      fs.writeFileSync(this._path, JSON.stringify(this._data, null, 2), 'utf8');
    } catch (e) {
      console.error('Config save error:', e.message);
      throw new Error('Could not save settings: ' + e.message);
    }
  }

  get(key) { return this._data[key]; }

  set(key, value) {
    this._data[key] = value;
    this._save();
  }

  getAll() {
    const safe = { ...this._data };
    // Never send tokens to the renderer — they don't need them and it's
    // one fewer place they can leak
    delete safe.accessToken;
    delete safe.refreshToken;
    safe.signedIn = !!(this._data.accessToken && this._data.refreshToken);
    // Mask the Client Secret for display (renderer only sees the masked form)
    if (safe.clientSecret && safe.clientSecret.length > 4) {
      safe.clientSecretMasked = '••••••••' + safe.clientSecret.slice(-4);
    } else {
      safe.clientSecretMasked = safe.clientSecret ? '••••' : '';
    }
    delete safe.clientSecret;
    return safe;
  }

  setAll(incoming) {
    const friendlyNames = {
      aprimoTenant:      'Tenant name',
      clientId:          'Aprimo OAuth Client ID',
      clientSecret:      'Aprimo OAuth Client Secret',
      watchFolder:       'Watch folder',
      classificationId:  'Classification (search and select one)'
    };
    for (const field of REQUIRED_FIELDS) {
      if (!incoming[field] || String(incoming[field]).trim() === '') {
        throw new Error(`${friendlyNames[field] || field} is required.`);
      }
    }

    if (!fs.existsSync(incoming.watchFolder)) {
      throw new Error(`Watch folder does not exist: ${incoming.watchFolder}`);
    }

    const current = this._data;
    this._data = {
      ...current,
      ...incoming,
      // Preserve the real client secret when incoming value is masked (unchanged)
      clientSecret: incoming.clientSecret && incoming.clientSecret.startsWith('••••')
        ? current.clientSecret
        : (incoming.clientSecret ?? current.clientSecret),
      // Renderer never sends tokens — always preserve stored values
      accessToken:    current.accessToken,
      refreshToken:   current.refreshToken,
      tokenExpiresAt: current.tokenExpiresAt,
      userName:       current.userName,
      userEmail:      current.userEmail,
    };
    this._save();
  }

  isConfigured() {
    return REQUIRED_FIELDS.every(f => this._data[f] && String(this._data[f]).trim() !== '')
        && !!this._data.accessToken
        && !!this._data.refreshToken;
  }

  isSignedIn() {
    return !!(this._data.accessToken && this._data.refreshToken);
  }
}

module.exports = ConfigStore;
