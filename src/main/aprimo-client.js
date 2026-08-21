const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { BrowserWindow } = require('electron');
const {
  createClient,
  AprimoAuthError,
  AprimoAuthCredentialsError,
  AprimoUnauthorizedError,
  AprimoUploadSetupError,
  AprimoUploadSegmentError,
  AprimoUploadCommitError,
  AprimoCancelledError,
  AprimoNetworkError
} = require('aprimo-js');

const SCOPES = 'openid profile offline_access api';

class AprimoClient {
  constructor(config, onEvent) {
    this._config = config;
    this._onEvent = onEvent || (() => {});
    this._sdk    = null;
    this._sdkKey = null;
  }

  // ─── URL helpers ──────────────────────────────────────────────────────────
  _tenantBase() {
    const tenant = this._config.get('aprimoTenant');
    return `https://${tenant}.aprimo.com`;
  }

  _redirectUri() {
    // Tenant-specific callback: registered once on the OAuth app by the
    // Aprimo admin. Aprimo redirects here after login with ?code=... on it.
    return `${this._tenantBase()}/callback`;
  }

  // ─── SDK singleton (custom token provider that reads from config) ────────
  _getSDK() {
    const tenant   = this._config.get('aprimoTenant');
    const clientId = this._config.get('clientId');
    const key = `${tenant}|${clientId}`;

    if (!this._sdk || this._sdkKey !== key) {
      this._sdk = createClient({
        type: 'custom',
        environment: tenant,
        // The SDK will call this every time it needs a token. We hand it a
        // fresh one from our stored state, refreshing if we're close to expiry.
        tokenProvider: async () => {
          await this._ensureFreshToken();
          const t = this._config.get('accessToken');
          if (!t) throw new AprimoAuthError('Not signed in to Aprimo — click "Sign In" in Settings.');
          return t;
        },
        maxRetries: 3,
        retryHandler: async (_err, attempt) => {
          await new Promise(r => setTimeout(r, 600 * attempt));
          return true;
        },
        timeout: 60_000
      });
      this._sdkKey = key;
    }
    return this._sdk;
  }

  // ─── Token refresh ────────────────────────────────────────────────────────
  async _ensureFreshToken() {
    const expiresAt = this._config.get('tokenExpiresAt') || 0;
    // Refresh if within 2 minutes of expiry
    if (Date.now() < expiresAt - 120_000) return;

    const refreshToken = this._config.get('refreshToken');
    if (!refreshToken) return; // no refresh possible — caller will get a signed-out error

    const clientId     = this._config.get('clientId');
    const clientSecret = this._config.get('clientSecret');
    if (!clientId)     throw new Error('Missing Client ID for token refresh');
    if (!clientSecret) throw new Error('Missing Client Secret for token refresh');

    const body = new URLSearchParams({
      grant_type:    'refresh_token',
      client_id:     clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      scope:         SCOPES
    });

    let res;
    try {
      res = await fetch(`${this._tenantBase()}/login/connect/token`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body:    body.toString()
      });
    } catch (e) {
      throw new Error(`Cannot reach Aprimo for token refresh: ${e.message}`);
    }

    if (!res.ok) {
      // Refresh failed — most likely refresh token expired. Clear tokens so
      // the user gets a clean "signed out" state and can click Sign In.
      const text = await res.text().catch(() => '');
      this._config.set('accessToken', '');
      this._config.set('refreshToken', '');
      this._config.set('tokenExpiresAt', 0);
      throw new Error(`Session expired — please sign in to Aprimo again. (${text.substring(0, 200)})`);
    }

    const tokens = await res.json();
    this._persistTokens(tokens);
  }

  _persistTokens(tokens) {
    this._config.set('accessToken', tokens.access_token);
    if (tokens.refresh_token) this._config.set('refreshToken', tokens.refresh_token);
    this._config.set('tokenExpiresAt', Date.now() + (tokens.expires_in || 3600) * 1000);
    // Force SDK to pick up the new token on next call
    this._sdk = null;
  }

  // ─── OAuth flow (Authorization Code + PKCE via embedded BrowserWindow) ───
  /**
   * Opens a browser window pointed at Aprimo's login page. Aprimo's login
   * respects whatever SSO the tenant has configured (SAML/Azure AD/Okta/etc).
   * When the user finishes, Aprimo redirects to our tenant-specific
   * `/callback` URL with `?code=...` — we intercept that redirect inside the
   * BrowserWindow (never actually loading the callback page) and exchange
   * the code for tokens via PKCE.
   */
  async startOAuth() {
    const tenant       = this._config.get('aprimoTenant');
    const clientId     = this._config.get('clientId');
    const clientSecret = this._config.get('clientSecret');
    if (!tenant)       return { success: false, error: 'Enter your Aprimo tenant name first.' };
    if (!clientId)     return { success: false, error: 'Enter your Aprimo OAuth Client ID first.' };
    if (!clientSecret) return { success: false, error: 'Enter your Aprimo OAuth Client Secret first.' };

    // PKCE: generate verifier + challenge (RFC 7636)
    const verifier  = crypto.randomBytes(48).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const state     = crypto.randomBytes(16).toString('hex');
    const redirect  = this._redirectUri();

    const authUrl = `${this._tenantBase()}/login/connect/authorize` +
      `?client_id=${encodeURIComponent(clientId)}` +
      `&response_type=code` +
      `&redirect_uri=${encodeURIComponent(redirect)}` +
      `&scope=${encodeURIComponent(SCOPES)}` +
      `&state=${state}` +
      `&code_challenge=${challenge}` +
      `&code_challenge_method=S256` +
      // Force Aprimo to show the login screen even if a session cookie
      // exists — this is how users switch accounts. Aprimo's OIDC server
      // recognises the standard `prompt=login` parameter.
      `&prompt=login`;

    // Use a dedicated ephemeral session partition so the login window
    // doesn't inherit the main app's cookies, AND so we can wipe any
    // cookies left over from a previous sign-in attempt. This is what
    // makes "sign in as a different user" actually work.
    const { session } = require('electron');
    const partition = 'persist:aprimo-oauth';
    const oauthSession = session.fromPartition(partition);
    try {
      await oauthSession.clearStorageData({
        storages: ['cookies', 'localstorage', 'indexdb', 'websql', 'serviceworkers', 'cachestorage']
      });
    } catch (e) {
      // Non-fatal — proceed even if the clear fails
    }

    return new Promise((resolve) => {
      let resolved = false;
      const done = (v) => { if (!resolved) { resolved = true; resolve(v); } };

      const authWindow = new BrowserWindow({
        width: 620, height: 780,
        title: 'Sign in to Aprimo',
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          partition          // ← use the ephemeral session
        }
      });
      authWindow.loadURL(authUrl);

      const handleRedirect = async (url) => {
        if (!url.startsWith(redirect)) return;
        try {
          const parsed = new URL(url);
          const returnedState = parsed.searchParams.get('state');
          const code          = parsed.searchParams.get('code');
          const err           = parsed.searchParams.get('error');
          const errDesc       = parsed.searchParams.get('error_description');

          if (err) { done({ success: false, error: `${err}: ${errDesc || ''}` }); authWindow.close(); return; }
          if (returnedState !== state) { done({ success: false, error: 'OAuth state mismatch' }); authWindow.close(); return; }
          if (!code) { done({ success: false, error: 'No auth code returned' }); authWindow.close(); return; }

          // Exchange code + PKCE verifier for tokens.
          // Aprimo's PKCE flow requires the client_secret at token exchange
          // (their PKCE is confidential-client PKCE, not fully public-client).
          const body = new URLSearchParams({
            grant_type:    'authorization_code',
            client_id:     clientId,
            client_secret: clientSecret,
            code,
            redirect_uri:  redirect,
            code_verifier: verifier
          });
          const tokRes = await fetch(`${this._tenantBase()}/login/connect/token`, {
            method:  'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body:    body.toString()
          });
          if (!tokRes.ok) {
            const text = await tokRes.text();
            done({ success: false, error: `Token exchange failed: HTTP ${tokRes.status} — ${text.substring(0, 200)}` });
            authWindow.close(); return;
          }
          const tokens = await tokRes.json();
          this._persistTokens(tokens);

          // Fetch user info from the ID token (openid scope) or userinfo endpoint
          try {
            const infoRes = await fetch(`${this._tenantBase()}/login/connect/userinfo`, {
              headers: { Authorization: `Bearer ${tokens.access_token}` }
            });
            if (infoRes.ok) {
              const info = await infoRes.json();
              this._config.set('userName',  info.name || info.preferred_username || info.email || '');
              this._config.set('userEmail', info.email || '');
            }
          } catch { /* non-fatal */ }

          done({
            success: true,
            userName:  this._config.get('userName'),
            userEmail: this._config.get('userEmail')
          });
          authWindow.close();
        } catch (e) {
          done({ success: false, error: e.message });
          authWindow.close();
        }
      };

      authWindow.webContents.on('will-redirect', (e, url) => {
        if (url.startsWith(redirect)) { e.preventDefault(); handleRedirect(url); }
      });
      authWindow.webContents.on('will-navigate', (e, url) => {
        if (url.startsWith(redirect)) { e.preventDefault(); handleRedirect(url); }
      });
      authWindow.on('closed', () => done({ success: false, error: 'Sign-in window was closed' }));
    });
  }

  async signOut() {
    this._config.set('accessToken', '');
    this._config.set('refreshToken', '');
    this._config.set('tokenExpiresAt', 0);
    this._config.set('userName', '');
    this._config.set('userEmail', '');
    this._sdk = null;

    // Also wipe the OAuth session cookies so the next Sign In doesn't
    // silently reuse the previous user's Aprimo session
    try {
      const { session } = require('electron');
      await session.fromPartition('persist:aprimo-oauth').clearStorageData({
        storages: ['cookies', 'localstorage', 'indexdb', 'websql', 'serviceworkers', 'cachestorage']
      });
    } catch (e) {
      // Non-fatal
    }
  }

  // ─── Human-readable error from SDK ApiResult ─────────────────────────────
  _describeError(result, context) {
    const e = result.error;
    if (!e) return `${context}: unexpected error (HTTP ${result.status})`;
    const apiMsg = e.raw?.exceptionMessage || e.raw?.message || e.message;

    if (e instanceof AprimoAuthError || e instanceof AprimoAuthCredentialsError || e instanceof AprimoUnauthorizedError) {
      return `${context}: authentication failed (${result.status}) — try signing in again${apiMsg ? `: ${apiMsg}` : ''}`;
    }
    if (result.status === 400) return `${context}: bad request (400) — ${apiMsg || 'check request payload'}`;
    if (result.status === 403) return `${context}: access denied (403)${apiMsg ? ` — ${apiMsg}` : ''}`;
    if (result.status === 404) return `${context}: not found (404)`;
    if (result.status === 422) return `${context}: validation error (422) — ${apiMsg || e.message}`;
    if (result.status >= 500)  return `${context}: Aprimo server error (${result.status}) — try again shortly`;
    if (e instanceof AprimoNetworkError) return `${context}: network error — ${e.message}`;
    return `${context}: ${apiMsg || e.message || `HTTP ${result.status}`}`;
  }

  // ─── Connection test ──────────────────────────────────────────────────────
  async testConnection() {
    try {
      if (!this._config.isSignedIn()) {
        return { success: false, error: 'Not signed in — click "Sign in with Aprimo" first.' };
      }
      const result = await this._getSDK().classifications.get({ take: 1 });
      if (result.ok) return { success: true, message: 'Connected to Aprimo successfully.' };
      return { success: false, error: this._describeError(result, 'Connection test') };
    } catch (err) {
      return { success: false, error: `Cannot reach Aprimo: ${err.message}` };
    }
  }

  // ─── Search classifications by name ──────────────────────────────────────
  async searchClassifications(query, { pageSize = 50 } = {}) {
    if (!query || query.trim() === '') {
      return { success: false, error: 'Please provide a search term.' };
    }
    const trimmed = query.trim();
    let expression;
    if (trimmed === '*') {
      expression = "Name CONTAINS ''";
    } else {
      const starts = trimmed.endsWith('*') && !trimmed.startsWith('*');
      const ends   = trimmed.startsWith('*') && !trimmed.endsWith('*');
      const bare   = trimmed.replace(/\*/g, '');
      const escaped = bare.replace(/'/g, "\\'");
      if (starts)      expression = `Name STARTSWITH '${escaped}'`;
      else if (ends)   expression = `Name ENDSWITH '${escaped}'`;
      else             expression = `Name CONTAINS '${escaped}'`;
    }
    try {
      const result = await this._getSDK().search.classifications({
        searchExpression: { expression },
        pageSize
      });
      if (!result.ok) return { success: false, error: this._describeError(result, `Search classifications for "${query}"`) };
      const items = result.data?.items ?? [];
      return {
        success: true,
        items: items.map(c => ({ id: c.id, name: this._classificationName(c) }))
      };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  async fetchClassifications({ search = '', take = 100 } = {}) {
    if (search) return this.searchClassifications(search, { pageSize: take });
    return { success: false, error: 'Please provide a search term.' };
  }

  _classificationName(c) {
    if (!c) return '';
    if (Array.isArray(c.labels) && c.labels.length > 0) {
      const en = c.labels.find(l => l.languageId && String(l.languageId).toLowerCase().startsWith('en'));
      const label = en || c.labels[0];
      if (label && label.value) return label.value;
    }
    return c.name || c.title || c.namePath || c.labelPath || c.id || '';
  }

  // ─── Collections ─────────────────────────────────────────────────────────
  async createCollection(name) {
    const result = await this._getSDK().collections.createStatic({
      name,
      description: `Auto-created by Aprimo DAM Folder Sync on ${new Date().toISOString().split('T')[0]}`
    });
    if (!result.ok) throw new Error(this._describeError(result, `Create collection "${name}"`));
    return result.data.id;
  }

  async addRecordToCollection(collectionId, recordId) {
    const result = await this._getSDK().collections.updateRecords(collectionId, {
      records: { addOrUpdate: [recordId] }
    });
    if (!result.ok) throw new Error(this._describeError(result, `Add record to collection`));
  }

  // ─── Full upload pipeline ─────────────────────────────────────────────────
  async processFile(filePath, { collectionId, classificationId } = {}, onProgress) {
    const fileName = path.basename(filePath);

    if (!classificationId) {
      throw new Error(`Cannot upload "${fileName}": Aprimo requires a classification on every record. Please select one in Settings.`);
    }

    const buffer  = fs.readFileSync(filePath);
    const fileObj = new File([new Blob([buffer])], fileName);

    const uploadResult = await this._getSDK().uploader.uploadFile(fileObj, {
      segmentSize:   10,
      parallelLimit: 2,
      onProgress:    onProgress ? (up, tot) => onProgress(up, tot) : undefined
    });

    if (!uploadResult.ok) {
      const e = uploadResult.error;
      if (e instanceof AprimoCancelledError)     throw new Error(`Upload cancelled for "${fileName}"`);
      if (e instanceof AprimoUploadSetupError)   throw new Error(`Upload setup failed for "${fileName}": ${e.message}`);
      if (e instanceof AprimoUploadSegmentError) throw new Error(`Segment ${e.segmentIndex} failed for "${fileName}": ${e.message}`);
      if (e instanceof AprimoUploadCommitError)  throw new Error(`Upload commit failed for "${fileName}": ${e.message}`);
      if (e instanceof AprimoAuthError || e instanceof AprimoUnauthorizedError) {
        throw new Error(`Upload auth failed for "${fileName}" (${uploadResult.status}) — try signing in again`);
      }
      throw new Error(`Upload failed for "${fileName}" (HTTP ${uploadResult.status}): ${e?.message || 'unknown error'}`);
    }

    const uploadToken = uploadResult.data?.token;
    if (!uploadToken) throw new Error(`Upload returned no token for "${fileName}"`);

    const recordPayload = {
      status:      'draft',
      contentType: 'Asset',
      files: {
        master: uploadToken,
        addOrUpdate: [
          { versions: { addOrUpdate: [{ id: uploadToken, fileName: null }] } }
        ]
      },
      classifications: { addOrUpdate: [{ id: classificationId }] }
    };

    const recordResult = await this._getSDK().records.create(recordPayload);
    if (!recordResult.ok) throw new Error(this._describeError(recordResult, `Create record for "${fileName}"`));

    const recordId = recordResult.data?.id;
    if (collectionId) await this.addRecordToCollection(collectionId, recordId);
    return { recordId };
  }
}

module.exports = AprimoClient;
