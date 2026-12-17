# Security notes

1. Keep `HOST=127.0.0.1`. LAN/public exposure is unsupported.
2. The PTY is intentionally equivalent to a local Termux shell. A stolen token grants powerful access.
3. WebSocket auth is first-message bearer auth, with Origin validation, max three clients, payload caps and no compression.
4. API command execution uses `execFile`/spawn argument arrays, never shell interpolation for API inputs.
5. Git actions are constrained to `~/projects`; branch and file arguments are validated.
6. File paths are checked against HOME and `/storage/emulated/0`, resolving existing parent symlinks.
7. Archive extraction rejects absolute/traversal paths, links and special files and extracts into a staging directory.
8. Backup restore is non-destructive and extracts to a separate review folder.
9. Plugin capabilities are application-level gates for built-in actions only. Do not treat them as a sandbox for untrusted code.
10. Monaco/xterm use CDN assets in Online mode. A compromised CDN or browser extension is in the browser threat model.
