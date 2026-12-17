# NEXUS ULTIMATE 4.1

A modular, local-first development and system control center for Android + Termux (no root). Node.js backend, offline-ready PWA dashboard with bundled Monaco Editor & xterm.js, persistent WebSocket PTY shells, custom non-blocking dialogs, DevOps project runner, SQLite viewer, live log tailing, and capability-gated plugins.

## Highlights

- **100% Offline PWA + Monaco Editor & xterm.js:** Bundled under `public/vendor/` via `scripts/fetch-vendor.mjs` and cached by `public/sw.js` (with automatic jsDelivr CDN fallback when vendor is absent).
- **Persistent PTY Terminal + Snippets:** Up to 3 detachable interactive shells via Python stdlib `pty.fork` with 64 KB scrollback replay on reconnect/refresh, Android touch Extra Keys, and 1-tap Command Snippets.
- **Monaco Mini-IDE:** File Explorer tree, multi-tab editor, `Ctrl+P` Quick Open, `Ctrl+S` save, formatter, word-wrap toggle, and 2-column Monaco Git Diff (`HEAD` vs working tree).
- **Daemon CLI (`nexus`) & Token Rotation:** `nexus start | stop | restart | status | logs | token` plus live Access Token rotation and `HttpOnly` cookie sessions with brute-force IP lockout.
- **Project DevOps & Git Helper:** Starter templates, clickable `package.json` scripts, streamed `npm install` / `pip install` / `git clone/fetch/pull/push` via SSE, `.env` key-value editor, and Ed25519 SSH key generator.
- **SQLite Inspector & Live Log Tailer:** Read-only SQLite table browser & `SELECT` query runner (`scripts/sqlite_inspect.py`), plus realtime `tail -f` SSE streaming on `.log`/text files.
- **Optional Termux:API:** Wake Lock toggle, Android clipboard bridge, and optional notifications — degrades cleanly if Termux:API is not installed.

## Development & Verification

```bash
npm install
npm run vendor
npm run check
npm test
npm start
```
