# Architecture (v4.1.0)

- `src/lib/env.js`, `src/lib/auth.js`, `src/lib/store.js`: configuration, `HttpOnly` session auth + IP brute-force lockout, atomic JSON store.
- `src/security.js`: active token management + rotation (`rotateToken`), canonical path validation (`safePath`), `isWithinDirectory`, `safeName`, `constantTimeToken`.
- `src/server.js`: HTTP/HTTPS server factory (`createNexusServer`), SSE endpoints (runtime logs, task output, live `tail -f`), raw binary upload streaming, persistent WebSocket PTY attach/detach, CSP, static/vendor serving.
- `src/modules/pty.js` + `pty/bridge.py`: persistent PTY session manager with 64 KB scrollback buffer and detach/reattach support.
- `src/modules/tasks.js`: SSE-backed async runner for `npm install`, `npm run`, `pip install`, `git clone/fetch/pull/push`.
- `src/modules/sqlite.js` + `scripts/sqlite_inspect.py`: read-only SQLite inspection via Python stdlib `sqlite3`.
- `src/modules/projects.js`, `git.js`, `runtimes.js`, `files.js`, `snippets.js`, `termuxApi.js`, `scheduler.js`, `archives.js`, `backups.js`, `media.js`, `plugins.js`, `terminal.js`.
- `public/`: installable offline-first PWA (`manifest.webmanifest`, `sw.js`, `icon.svg`, `vendor/xterm`, `vendor/monaco`, `index.html`, `style.css`, `app.js`).
