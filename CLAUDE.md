# Project context for Claude Code

This file is auto-loaded at the start of every Claude Code session. It captures institutional knowledge about this codebase — architecture, conventions, past decisions, and gotchas — so you can be productive immediately without needing to re-derive context each time.

---

## What this project is

**Aprimo DAM Folder Sync** — an Electron desktop app that watches a local folder (typically a Dropbox / Box / Google Drive / SharePoint sync folder) and automatically uploads new files to Aprimo DAM as records. Cross-platform (macOS, Windows, Linux). Built for average end-users, not developers — anyone in an Aprimo customer org should be able to install and run it.

**Target user:** a marketing / creative team member who drops files into their cloud sync folder and expects them to appear in Aprimo automatically. Zero manual credentials for the end user — an Aprimo admin sets things up once per tenant, and every user gets browser-based SSO sign-in.

**GitHub org:** `Aprimo-Connect` — repo is at `github.com/Aprimo-Connect/aprimo-dam-folder-sync`

---

## High-level architecture

```
src/
├── main/                    ← Node.js side (Electron main process)
│   ├── main.js              ← App lifecycle, tray, window management, IPC routing
│   ├── preload.js           ← Secure IPC bridge exposed to the renderer as window.api
│   ├── config-store.js      ← Persistent settings (userData/config.json)
│   ├── aprimo-client.js     ← Aprimo REST API wrapper + OAuth flow
│   └── folder-watcher.js    ← chokidar file watcher + upload queue + dedupe
└── renderer/                ← Browser side (Electron renderer process)
    ├── settings.html        ← Main settings window (all HTML + inline CSS + inline JS)
    └── log.html             ← Full log viewer window
```

**Data flow for a single upload:**

1. `folder-watcher.js` picks up an `add` event from chokidar
2. Check persistent `upload-state.json` — if file (by path + size + mtime hash) is already uploaded, skip
3. Queue the file; the queue is a `Set` for dedupe, processed serially with an `_inFlight` guard
4. `aprimo-client.js.processFile()` does: upload to Aprimo → create record → optionally add to collection
5. Persist the file hash in `upload-state.json` so restarts don't re-upload
6. Emit an event through `onSyncEvent` → gets shown in the in-app log AND appended to a rolling log file

---

## Authentication (Aprimo)

**Flow:** OAuth 2.0 Authorization Code + PKCE, delegated (user signs in as themselves via a BrowserWindow)

**Aprimo quirk to remember:** Aprimo's PKCE flow requires a **Client Secret** at token exchange time — it's a confidential-client PKCE, not fully public-client. `invalid_client` errors during token exchange almost always mean the secret is missing or wrong. We initially built without a secret and hit this exact error; the fix was adding the Client Secret back to config, auth code exchange, AND refresh token requests.

**Setup requirements per Aprimo tenant (admin does once):**
- OAuth Flow Type: **Authorization Code (PKCE)**
- Redirect URI: `https://<tenant>.aprimo.com/callback` (tenant-specific)
- Scopes: `api openid profile offline_access`
- Admin shares Client ID + Client Secret with users; users paste these in once (never again)

**Session isolation for account switching:** The OAuth BrowserWindow uses a dedicated `persist:aprimo-oauth` session partition that we wipe (`clearStorageData` for cookies/localStorage/etc.) before every sign-in. Also add `&prompt=login` to the authorize URL. Without both of these, Aprimo silently reuses the existing session and you can't switch users.

**Token lifecycle:** access tokens auto-refresh 2 minutes before expiry using the stored refresh token. If refresh fails (e.g. token revoked), tokens get cleared and the user sees a "Session expired — please sign in again" error.

**Where tokens live:** in `config.json` in userData directory. Never sent to the renderer — the renderer only sees a `signedIn: true|false` boolean and `userName`/`userEmail` for display.

---

## Sources

The app supports 4 sources: **Dropbox**, **Box**, **Google Drive**, **SharePoint** (via OneDrive sync). All treated identically from the sync engine's perspective — the source picker just controls:

1. **Ignore patterns** — source-specific junk files to skip (`.gdoc` shortcuts for Google Drive, `.box-sync-info` for Box, OneDrive lock files for SharePoint, etc.)
2. **Collection name prefix** — leading segment of auto-generated collection names

**We do NOT authenticate to Dropbox/Box/Google Drive/SharePoint.** The connector reads files off the local sync folder that those apps already maintain. This was a deliberate simplification: earlier versions had Box OAuth + SharePoint Graph API + metadata mapping UIs, all of which we removed because it required an average user to register OAuth apps in third-party systems — too much friction for the target audience.

---

## DAM Collection naming

**Format:** `<Source>-<segment1>-<segment2>-…` where segments are the folder path from the watch folder down to (but not including) the file itself.

**Examples** (with source = Dropbox):
- `watchFolder/file.jpg` → **no collection** (file is at root)
- `watchFolder/Images/logo.png` → `Dropbox-Images`
- `watchFolder/Images/Nature/mountain.jpg` → `Dropbox-Images-Nature`

**Implementation details:**
- chokidar `depth: 10` so nested folders are watched (originally was 1, changed when we added the multi-level naming)
- Collection names sanitized (control chars stripped, path separators become hyphens, whitespace collapsed, capped at 255 chars)
- Collection cache is **persistent** — keyed by absolute folder path lowercased in `upload-state.json`. Same subfolder always resolves back to the same DAM collection across restarts.
- Per-folder promise lock (`_collectionLocks` Map) prevents race condition where multiple files in the same subfolder simultaneously try to create the same collection.

---

## Deduplication design

**Critical:** duplicate uploads are the worst possible failure mode of this app. We hit them multiple times during development. Five layers of protection now:

1. **Queue is a `Set`** — same path can never be queued twice
2. **`_inFlight` set** — file being processed can't be re-queued mid-upload
3. **Atomic `_processing` guard** — only one queue drain at a time (Node's single-threaded event loop makes the check-then-set safe)
4. **Persistent `upload-state.json`** — every uploaded file is hashed by `path + size + mtime` and remembered. Skipped on next scan or restart.
5. **`save-config` only restarts watcher when watch folder actually changes** — Test Connection, classification search, and other setting changes use a separate `save-credentials-only` IPC that doesn't restart chokidar. Restarting chokidar re-emits `add` events for every existing file, so unnecessary restarts caused duplicates before we gated this.

**Clear Upload History button** exists in Sync Behavior card for the rare case someone genuinely wants to force a full re-upload.

---

## Classification requirement

Aprimo requires every record to have at least one classification. Not optional. The connector:

- Blocks sync from starting if no classification is selected (config validation in `config-store.js`)
- Throws in `processFile()` before upload if classificationId is missing
- Uses `aprimo.search.classifications` with search expressions like `Name CONTAINS 'foo'` — NOT `classifications.get({ search })`, which doesn't filter properly
- Displays classification names from `labels[].value` (an array of localized labels, preferring English) — NOT `title`, which doesn't exist on classification objects. Getting this wrong shows GUIDs instead of names.

---

## Coding conventions

- Two-space indent, single quotes, trailing commas in multi-line objects
- Prefer `async`/`await` over promise chains
- Keep files under ~400 lines; split when they grow
- **IPC channels use kebab-case** (e.g. `aprimo-sign-in`); renderer-exposed API functions on `window.api` use camelCase (e.g. `aprimoSignIn`)
- User-visible strings live in `src/renderer/*.html` and in event messages emitted via `onSyncEvent`
- Log every meaningful event via `onSyncEvent` so it appears in both the in-app log and the persistent log file
- Never log credentials, tokens, or file contents to the persistent log file
- Renderer never receives tokens or the real Client Secret — main process masks the secret and hides tokens in `config.getAll()`

---

## Testing changes (there's no automated suite yet)

Manual paths:

1. Point the watch folder at a temp directory and drop test files in
2. Watch the app's live log (Settings → Recent Activity, or the Full Log window)
3. Verify records + collections appear in your Aprimo DAM tenant
4. Verify restarts don't re-upload the same file (check `upload-state.json` in userData)
5. Verify `config.json` doesn't contain a plain-text Client Secret when a secret was set via the UI — should be persisted encrypted or at least the renderer should never see it

**Before every commit that touches main-process JS:** run `node --check` on each file in `src/main/` and verify IPC channels balance between `main.js` and `preload.js`. The CI workflow does both automatically — mirror it locally:

```bash
for f in src/main/*.js; do node --check "$f"; done
node -e "
const fs = require('fs');
const main = fs.readFileSync('src/main/main.js', 'utf8');
const preload = fs.readFileSync('src/main/preload.js', 'utf8');
const mainHandles = [...main.matchAll(/ipcMain\.handle\('([^']+)'/g)].map(m => m[1]);
const preloadInvokes = [...preload.matchAll(/ipcRenderer\.invoke\('([^']+)'/g)].map(m => m[1]);
const unmatched = preloadInvokes.filter(c => !mainHandles.includes(c));
console.log(unmatched.length === 0 ? 'IPC ✓' : 'UNMATCHED: ' + unmatched.join(', '));
"
```

---

## Build & release

**Local builds:**
```bash
npm start                # dev mode
npm run build:mac        # macOS .dmg (requires macOS)
npm run build:win        # Windows .exe
npm run build:linux      # AppImage + .deb
```

**Releases** are automated via `.github/workflows/release.yml`:
- Triggers on any git tag matching `v*`
- Matrix build across macOS, Windows, and Linux runners
- Uploads installers to a GitHub Release named after the tag
- Uses `iconutil` on the macOS runner to generate `.icns` from `assets/icon.iconset/` at build time

**Cutting a release:**
```bash
# 1. Update CHANGELOG.md — move [Unreleased] items into a new versioned section
# 2. Bump version and create tag
npm version patch          # or minor / major
# 3. Push commits AND tags
git push && git push --tags
```

**Node version:** 22. Both workflows and package.json's `engines` field pin this. GitHub Actions deprecated Node 20 in Sept 2025.

**`package-lock.json` MUST be committed.** CI uses `npm ci` which requires it. We initially excluded it and every build failed until we added it back.

---

## Things that would especially help (contribution wishlist)

- **Code signing** for macOS (Apple Developer Program, $99/yr) and Windows (~$100-400/yr) — removes SmartScreen/Gatekeeper warnings on first launch. Currently the biggest end-user friction.
- **Auto-updater** via `electron-updater` — pull new versions from GitHub Releases automatically. Nice-to-have for keeping users on the latest version without asking them to reinstall.
- **Credential encryption** using Electron's `safeStorage` API — Client Secret currently lives in plain JSON in userData. Bounded risk (per-tenant, not per-user) but still worth improving.
- **Automated test suite** — even a smoke test that boots the app headless and verifies IPC channels resolve would help.
- **Multi-folder / multi-source watching** — currently one folder at a time. Enterprise users with multiple teams sharing one install would benefit. Sketch: settings becomes a list of watch folder configs, sync engine instantiates N `FolderWatcher`s in parallel sharing the upload queue and dedupe state.

---

## Things that were tried and removed (don't reintroduce without discussing)

- **Box OAuth + Box metadata sync** — required end users to register Box Custom Apps. Too much friction. Removed to keep the "average user, zero setup" experience.
- **SharePoint Graph API + SharePoint metadata sync** — same reason. Required Azure AD app registration per tenant. The connector still supports SharePoint as a **source** (watching the OneDrive-synced folder), just without the metadata sync.
- **"Other" source option** — replaced with the 4 named sources only. The source picker now drives ignore patterns AND collection name prefix, so having an unlabeled "Other" doesn't fit the naming convention.
- **After-upload file movement (move to "processed" folder, delete)** — over-engineered for the actual use case. Files now always stay in place; persistent dedupe prevents re-upload.
- **"Failed uploads" folder** — same reasoning. Failed files stay in place and get retried on next scan.
- **Metadata mapping UI** — no longer relevant without third-party source authentication.

---

## Working style preferences

- **Deliver GitHub-ready state on every change.** This means: `package-lock.json` committed, workflows valid, no `<YOUR-...>` placeholders remaining, CHANGELOG updated, README kept in sync with actual features.
- **When multiple changes stack up, prefer feature branches + PRs over direct-to-main.** Small commits, clear messages.
- **When adding IPC channels, add them in this order:** register handler in `main.js` → expose in `preload.js` → call from `settings.html`. Miss the middle step and it fails silently.
- **When Aprimo's SDK behavior seems wrong, verify against the actual SDK source in `node_modules/aprimo-js/dist/`.** The docs occasionally lag the SDK. This is how we discovered the correct classification payload shape (`{addOrUpdate: [{id}]}` not a plain array) and the fact that classifications use `labels` not `title`.
