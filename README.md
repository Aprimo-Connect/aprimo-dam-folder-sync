# Aprimo DAM Folder Sync

A lightweight desktop app that watches a local folder — from **Dropbox**, **Box**, **Google Drive**, or **SharePoint** (via OneDrive sync) — and automatically uploads new files as records to [Aprimo DAM](https://www.aprimo.com/platform/digital-asset-management). Built with Electron for a plug-and-play experience on macOS and Windows.

[![Latest Release](https://img.shields.io/github/v/release/Aprimo-Connect/aprimo-dam-folder-sync?label=latest%20release)](https://github.com/Aprimo-Connect/aprimo-dam-folder-sync/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/Aprimo-Connect/aprimo-dam-folder-sync/total)](https://github.com/Aprimo-Connect/aprimo-dam-folder-sync/releases)
![Platform: macOS / Windows / Linux](https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-blue)
![License: MIT](https://img.shields.io/badge/license-MIT-green)

<!--
  Repo owner notes:
    - Assets in `assets/` are placeholder icons — swap in your own art anytime
    - Update the version + entries in `CHANGELOG.md` before each release
    - When ready to publish: `git tag v1.0.0 && git push --tags`
      — this triggers the release workflow which builds installers for all 3 OSes
-->

---

## Download

Grab the installer for your operating system from the [latest release](https://github.com/Aprimo-Connect/aprimo-dam-folder-sync/releases/latest):

| Platform | File |
|---|---|
| Windows 10 / 11 | `Aprimo-DAM-Folder-Sync-Setup-x.y.z.exe` |
| macOS (Apple Silicon or Intel) | `Aprimo-DAM-Folder-Sync-x.y.z.dmg` |
| Linux | `Aprimo-DAM-Folder-Sync-x.y.z.AppImage` |

Run the installer once and the app becomes available like any other desktop program. See [Setup](#setup) below for what to configure on first launch.

> **Note:** the app is not yet code-signed, so Windows SmartScreen and macOS Gatekeeper will warn "unknown publisher" on first run. Click **More info → Run anyway** (Windows) or right-click → **Open** (macOS) to launch it the first time.

---

## Features

- **Multi-source** — works with Dropbox, Box, Google Drive, SharePoint, or any local folder
- **No third-party setup required** — no OAuth apps, no Client IDs, no Azure AD registrations. The connector simply watches the local folder your sync client already maintains
- **Folder watching** — drop files into your sync folder and they upload automatically
- **DAM Collections** — files inside a subfolder are grouped into a DAM collection named after that folder
- **Classification** — every uploaded asset is classified into a DAM classification you select (required by Aprimo)
- **Duplicate protection** — the app remembers every upload so restarts and re-scans never create duplicates
- **Source-specific handling** — Google Docs shortcuts, Box cache files, and other non-file artifacts are auto-skipped per source
- **Error handling** — failed uploads are logged with the exact API error message; files stay in the source folder
- **System tray** — runs quietly in the background with a status indicator
- **Live log + persistent log file** — see every upload event in real time and browse the log file on disk

---

## How It Works

```
~/Dropbox/Aprimo-Sync/                ← Point the connector here
├── Images/
│   ├── Nature/
│   │   └── mountains.jpg             → Aprimo record in collection "Dropbox-Images-Nature"
│   └── logo.png                      → Aprimo record in collection "Dropbox-Images"
└── standalone.pdf                    → Aprimo record (no collection — file is at root)
```

Collections are named `<Source>-<folder>-<subfolder>-…` using every path segment between the watch folder and the file's parent. Files sitting directly at the root of the watch folder don't get grouped into a collection. Nested folders are supported to any reasonable depth.

---

## Requirements

- macOS 11+ or Windows 10+
- The desktop sync app for your source installed and syncing to a local folder
- An Aprimo DAM account with API credentials (Client ID + Client Secret)

That's it. No Box or SharePoint OAuth app registration, no Azure AD setup. If your sync client works, the connector works.

---

## Setup

### 1. One-time Aprimo admin setup

An Aprimo admin needs to register an OAuth application in your tenant. This happens once per Aprimo tenant, and everyone in your org shares the resulting Client ID and Client Secret.

In Aprimo → **Administration → Integration → Registration** → **New Registration**:

- **OAuth Flow Type:** Authorization Code (PKCE)
- **Redirect URI:** `https://<your-tenant>.aprimo.com/callback` (replace `<your-tenant>` with your actual subdomain)
- **Scopes:** at minimum `api`, `openid`, `profile`, `offline_access`

Save the registration and note both the **Client ID** and **Client Secret**. Share both with your team.

> **Why a Client Secret with PKCE?** Aprimo's PKCE implementation still requires a Client Secret at token exchange time — this is a quirk of their OAuth stack. The Client Secret is per-tenant (shared across everyone in your org), not per-user, so the risk is bounded.

### 2. Configure the app (end user)

1. **Source** — pick Dropbox, Box, Google Drive, or SharePoint
2. **Aprimo Connection**
   - **Tenant name** — your tenant subdomain
   - **Client ID** and **Client Secret** — paste the values your admin shared
   - Click **Sign in with Aprimo** — a browser window opens with your Aprimo login page (which respects your org's normal SSO). Sign in and the window closes automatically.
3. **Watch Folder** — browse to your local sync folder
4. **Classification** — search and select the required Aprimo classification
5. Save Settings, then Start Sync

The app stays signed in across restarts. When your session eventually expires (typically 30–90 days depending on Aprimo tenant settings), the connector will prompt you to sign in again. Click **Sign Out** anytime to switch accounts.

---

## Source-specific notes

**Dropbox** — files sync to disk immediately; the base 5-second stability window is plenty.

**Box Drive** — uses on-demand virtual files. First access can be slower. Files with `.boxsync`, `.box-sync-info`, and `.box_cache*` extensions are auto-ignored.

**Google Drive** — Google Docs, Sheets, Slides, and Forms sync as shortcut files (`.gdoc`, `.gsheet`, `.gslides`, etc.) that are cloud-only. The connector auto-skips them. Real files (PDFs, images, videos) sync normally.

**SharePoint** — Use the built-in OneDrive sync client to sync a document library to your local machine. The synced folder is typically named `<Org> - <Site> - <Library>`. Just point the connector at that folder and it treats it like any other local folder.

---

## Duplicate Protection

The connector maintains a persistent `upload-state.json` recording every uploaded file (keyed by path + size + mtime) and every DAM collection created per subfolder. This means restarts don't re-upload, rescans don't duplicate, and multiple files in the same subfolder converge on one collection.

Use **Clear Upload History** in Sync Behavior to force a full re-upload.

---

## For developers

Want to build from source, contribute, or fork? See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, project structure, and release instructions. Quick start:

```bash
git clone https://github.com/Aprimo-Connect/aprimo-dam-folder-sync.git
cd aprimo-dam-folder-sync
npm install
npm start                # run in dev mode
npm run build:win        # build a Windows installer
```

---

## Aprimo's Open Source Policy

This code is provided by Aprimo as-is as an example of how you might solve a specific business problem. It is not intended for direct use in Production without modification.

You are welcome to submit issues or feedback to help us improve visibility into potential bugs or enhancements. Aprimo may, at its discretion, address minor bugs, but does not guarantee fixes, vulnerability remediation or ongoing support.

It is expected that developers who clone or use this code take full responsibility for supporting, maintaining, securing, and vulnerability management of any deployments derived from it.

If you are interested in a production-ready and supported version of this solution, please contact your Aprimo account representative. They can connect you with our technical services team or a partner who may be able to build and support a packaged implementation for you.

Please note: This code may include references to non-Aprimo services or APIs. You are responsible for acquiring any required credentials or API keys to use those services—Aprimo does not provide them.

---

## License

MIT — see [LICENSE](LICENSE)
