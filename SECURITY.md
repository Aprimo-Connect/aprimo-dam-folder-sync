# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in this project — for example a way to leak Aprimo credentials, bypass authentication, exfiltrate files being synced, or achieve remote code execution — please report it privately rather than opening a public issue.

**Preferred:** use GitHub's private [Security Advisories](https://github.com/Aprimo-Connect/aprimo-dam-folder-sync/security/advisories/new) to submit a report. This creates a private thread with the maintainers and — once fixed — publishes a CVE-style advisory.

**Alternative:** email the maintainers at `security@<YOUR-DOMAIN>` with:

- A description of the vulnerability
- Steps to reproduce
- The version of the connector affected
- Your assessment of the impact and any suggested mitigation

We'll acknowledge receipt within 3 business days and aim to have a fix or mitigation in place within 30 days for anything with meaningful impact.

## Scope

In scope:

- Anything in `src/` that could leak credentials, tokens, or file contents
- The OAuth flow implementation (PKCE handling, token storage, session isolation)
- The upload pipeline (any way to inject arbitrary data into Aprimo records or DAM collections)
- The IPC bridge between the renderer and main processes

Out of scope:

- Vulnerabilities in Aprimo itself (report those to Aprimo directly)
- Vulnerabilities in Dropbox / Box / Google Drive / OneDrive sync clients (report those to the respective vendors)
- Social-engineering attacks against admins (e.g. "an attacker who already has your Client Secret can upload files as your service account")
- The lack of code-signing on installer binaries (a known limitation; contributions to add signing are welcome)

## Handling of Sensitive Data

By design, this connector:

- Stores the Aprimo Client Secret and OAuth tokens **only** in the OS user-data directory (`%APPDATA%` on Windows, `~/Library/Application Support/` on macOS, `~/.config/` on Linux) in a JSON file readable only by the current user
- Never transmits credentials or tokens outside the connection to Aprimo's own OAuth endpoints
- Isolates the OAuth login BrowserWindow in a dedicated session partition so cookies don't leak to or from other parts of the app
- Never logs credentials, tokens, or file contents to the persistent log file

If you find a case where any of these guarantees is violated, that's a security issue and should be reported through the process above.
