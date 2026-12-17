# Plugin Center

NEXUS 3.2 ships six built-in capability-gated plugin manifests:

- `disk-inspector`: `system.read` → read-only `df -h` report (`disk-report`).
- `project-overview`: `projects.read` → list project directory names (`project-list`).
- `git-quick-status`: `git.read` → read-only status for repositories under `~/projects` (`git-status`).
- `network-inspector`: `network.read` → read-only interface RX/TX counters (`network-report`).
- `ports-inspector`: `ports.read` → read-only listening & active TCP sockets (`ports-report`).
- `process-inspector`: `processes.read` → top 15 CPU/memory processes (`top-processes`).

Each plugin declares an ID, version, description, capabilities and action list. The server only executes actions in the allowlisted registry in `src/modules/plugins.js`.

This is **not** an OS sandbox. Do not load arbitrary untrusted plugin code into the server process.

## Add a declarative plugin

Place a JSON manifest in `~/.config/termux-nexus/plugins/<id>.json`, then reopen Plugin Center:

```json
{
  "id": "my-plugin",
  "name": "My Plugin",
  "version": "1.0.0",
  "description": "Short description",
  "capabilities": ["system.read"],
  "actions": ["disk-report"]
}
```

Allowlisted actions: `disk-report`, `project-list`, `git-status`, `network-report`, `ports-report`, `top-processes`.
