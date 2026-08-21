# Contributing to Aprimo DAM Folder Sync

Thanks for your interest in improving the connector. This document explains how to set up a dev environment, run the app locally, build installers, and submit changes.

## Development setup

You need:

- **Node.js 20 or newer** — [download](https://nodejs.org/) or install via a version manager
- **npm** (bundled with Node)
- Git

Clone and install:

```bash
git clone https://github.com/Aprimo-Connect/aprimo-dam-folder-sync.git
cd aprimo-dam-folder-sync
npm install
```

Run the app in development mode:

```bash
npm start
```

This launches the Electron app with hot-reloadable renderer files (any change to `src/renderer/*.html` shows up after a window reload — Ctrl/Cmd+R).

## Project structure

```
src/
├── main/                    # Node.js side (Electron main process)
│   ├── main.js              # App lifecycle, tray, window management, IPC routing
│   ├── preload.js           # Secure IPC bridge exposed to the renderer
│   ├── config-store.js      # Persistent settings (userData/config.json)
│   ├── aprimo-client.js     # Aprimo REST API wrapper (via aprimo-js SDK)
│   └── folder-watcher.js    # chokidar file watcher + upload queue + dedupe
└── renderer/                # Browser side (Electron renderer process)
    ├── settings.html        # Main settings window
    └── log.html             # Full log viewer window
```

Every message from renderer to main goes through `preload.js` → an `ipcMain.handle` in `main.js`. When you add a new IPC call, wire it in both places or it will fail silently. The verification script in the repo README shows how to check that IPC channels balance.

## Building installers locally

```bash
npm run build:mac     # macOS .dmg  (must run on macOS)
npm run build:win     # Windows .exe (works cross-platform)
npm run build:linux   # AppImage + .deb
npm run build:all     # all three (macOS host required for .dmg)
```

Output lands in `dist/`. Note that a macOS `.dmg` can only be built on a Mac — Apple's file format and signing tools are macOS-only. The GitHub Actions workflow (`.github/workflows/release.yml`) handles this by running the build on a matrix of macOS, Windows, and Linux runners.

## Making a release

Releases are automated via GitHub Actions. To cut a new version:

```bash
# Update version in package.json (semver)
npm version patch   # or 'minor', 'major'

# Push the version commit AND the tag it created
git push && git push --tags
```

The `release.yml` workflow triggers on any tag matching `v*`, builds installers on macOS/Windows/Linux runners in parallel, and publishes them to a GitHub Release named after the tag.

Rough manual alternative if you need to publish without CI:

```bash
git tag v1.2.3
git push --tags
# Build on your local machine, upload artifacts via github.com Release UI
```

## Coding conventions

Nothing enforced — this codebase is small enough not to need a linter. That said:

- Match the existing style: two-space indent, single quotes, trailing commas in multi-line objects
- Prefer `async`/`await` over promise chains
- Keep files under ~400 lines; split when they grow
- IPC channels use `kebab-case`; renderer-exposed API functions on `window.api` use `camelCase`
- User-visible strings live in `src/renderer/*.html` and in event messages emitted via `onSyncEvent` — feel free to change them
- Log every meaningful event via `onSyncEvent` so it appears in the persistent log file

## Testing changes

There's no automated test suite (yet — PRs welcome). Manual testing paths:

1. Point the watch folder at a temp directory and drop test files in
2. Watch the app's live log (Settings → Recent Activity, or the Full Log window)
3. Verify records + collections appear in your Aprimo DAM tenant
4. Verify restarts don't re-upload the same file — the persistent `upload-state.json` in the user-data directory keeps track
5. Verify the config file (`config.json` next to `upload-state.json`) never contains a plain-text Aprimo Client Secret when a secret was set via the UI (it should always be persisted, but check with debugger that it's not accidentally logged)

## Submitting a change

1. Fork the repo and create a feature branch: `git checkout -b my-feature`
2. Make your changes and test locally (`npm start`)
3. Update `CHANGELOG.md` under the "Unreleased" heading (or add one)
4. If the change is user-visible, update `README.md` too
5. Open a pull request with a clear description of what changed and why

## Things that would especially help

- **Code-signing setup** for macOS and Windows — the app currently ships unsigned, which shows SmartScreen/Gatekeeper warnings on first launch. A guide (or actual CI setup) for signing would be a big improvement to the end-user experience
- **Auto-updater** integration via `electron-updater` — pulls new versions from GitHub Releases automatically
- **Credential encryption** using Electron's `safeStorage` — the Aprimo Client Secret currently lives in plain JSON in the user-data directory
- **Automated test suite** — even a smoke test that boots the app headless and verifies IPC channels resolve would be valuable
- **Linux support hardening** — the code should work on Linux (chokidar supports it) but hasn't been extensively tested

## License

By contributing, you agree that your contributions will be licensed under the same MIT license that covers the project (see `LICENSE`).
