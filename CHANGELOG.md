# Changelog

All notable changes to this project will be documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

- (Add your changes here as you make them, then move them into a versioned section when you tag a release)

## [1.0.0] - 2026-08-21

### Added

- Initial release
- Multi-source watch folder support: Dropbox, Box, Google Drive, and SharePoint (via OneDrive sync)
- Browser-based Aprimo sign-in via OAuth 2.0 Authorization Code + PKCE — respects your tenant's SSO (Okta, Azure AD, SAML, etc.)
- Automatic token refresh in the background; stays signed in across restarts
- Sign Out button that fully clears session cookies for account switching
- Automatic upload of new files to Aprimo DAM as records
- DAM collection creation named `<Source>-<folder>-<subfolder>` from subfolder paths, supporting deep nesting
- Required classification per uploaded record with type-ahead search
- Persistent upload state to prevent duplicates across restarts and rescans
- Persistent collection cache — subfolders always resolve to the same DAM collection
- Live event log in-app plus rolling 5 MB log file on disk with rotation
- System tray with status indicator, quick start/stop, log viewer, and log-folder shortcut
- Auto-start on launch option
- Source-specific file-ignore patterns (Google Docs shortcuts, Box cache files, OneDrive artifacts, etc.)
- Configurable stability window (5 s default) to handle slow cloud-sync placeholders
- Cross-platform builds (macOS, Windows, Linux) via GitHub Actions on tag push
- CI workflow that verifies IPC channels balance between main and preload
