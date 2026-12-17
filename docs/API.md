# API Overview (v4.1.0)

All `/api/*` routes except `/api/health`, `/api/auth/login`, `/api/auth/logout`, and `/api/media/stream?ticket=` require either an `HttpOnly` `nexus_sid` session cookie or `Authorization: Bearer <token>`.

| Method | Route | Purpose |
|---|---|---|
| GET | `/api/health` | Version, health, uptime, remote/TLS flags |
| POST | `/api/auth/login` | Exchange Access Token for `HttpOnly` session cookie (with brute-force lockout) |
| POST | `/api/auth/logout` | Clear session cookie and revoke session |
| GET | `/api/auth/sessions` | List active sessions & server bind/TLS mode |
| POST | `/api/auth/revoke` | Revoke one session (`id`) or all sessions (`all: true`) |
| POST | `/api/auth/rotate-token` | Generate a new Access Token on disk and optionally revoke all sessions |
| GET | `/api/pty/sessions` | List active persistent PTY shells |
| POST | `/api/pty/kill` | Terminate a persistent PTY shell by `id` |
| GET | `/api/metrics` | Device CPU, memory, disk, network, battery metrics |
| GET | `/api/processes` | Process list (`lines` and parsed `items`) |
| POST | `/api/process/kill` | Send `SIGTERM`/`SIGKILL`/`SIGHUP` to non-system PID |
| GET | `/api/ports` | Listening & active TCP sockets (`/proc/net/tcp{,6}`) |
| GET/POST | `/api/package*` | Search, list, install, uninstall, show Termux packages |
| GET/POST | `/api/service*` | Manage `~/.termux/service` runit services & logs |
| GET | `/api/files?path=` | Browse directory |
| GET | `/api/files/tail?path=` | Realtime SSE `tail -f` file stream |
| GET | `/api/read?path=` | Read UTF-8 text file (< 2 MB) |
| GET | `/api/search?path=&q=&mode=` | Search filenames or file contents |
| GET | `/api/download?path=` | Stream file attachment (≤ 512 MB) |
| POST | `/api/write`, `/api/mkdir`, `/api/delete`, `/api/rename`, `/api/copy` | File & directory mutations |
| POST | `/api/upload/raw?dir=&name=&overwrite=` | Raw binary stream upload directly to disk (≤ 512 MB) |
| POST | `/api/files/batch` | Batch `delete`, `move`, `copy`, or `archive` |
| POST | `/api/sqlite/inspect` | Read-only SQLite table & row-count inspection |
| POST | `/api/sqlite/query` | Read-only SQLite `SELECT`/`WITH`/`PRAGMA`/`EXPLAIN` query (capped 200 rows) |
| GET | `/api/projects` | List workspaces with `scripts`, `.env`, and `requirements.txt` metadata |
| POST | `/api/project/create`, `/api/project/delete` | Create template workspace or delete stopped project |
| POST | `/api/project/clone-stream` | Start streamed `git clone --progress` task |
| GET/POST | `/api/project/env` | Read or save `~/projects/<repo>/.env` key-value pairs |
| POST | `/api/project/task` | Stream `npm install`, `pip install`, or `npm run <script>` task |
| POST | `/api/project/run`, `/api/project/stop` | Start/stop project runtime profile |
| GET | `/api/runtimes`, `/api/runtimes/stream?id=` | List running processes & stream SSE stdout/stderr |
| GET | `/api/tasks/stream?id=` | Realtime SSE output stream for DevOps/Git tasks |
| POST | `/api/git`, `/api/git/stream` | Git actions, `file-head` diff, and streamed `fetch`/`pull`/`push` |
| GET/POST | `/api/git/ssh-key` | View or generate `~/.ssh/id_ed25519.pub` |
| GET/POST | `/api/snippets`, `/api/snippets/delete` | Terminal 1-tap command snippets |
| GET/POST | `/api/termux/*` | Optional Termux:API status, wake-lock, clipboard, notification prefs |
| GET/POST | `/api/archive/*`, `/api/backup/*`, `/api/job/*`, `/api/plugin/*`, `/api/logs*`, `/api/media/*` | Archives, backups, scheduler, plugins, logs, and Range media streaming |

WebSocket `/ws/terminal`: send `{type:"auth",token:"...",sessionId:"...",cwd:"..."}` first; supports `input`, `resize`, `detach` (keeps shell alive), and `kill` (terminates shell).
