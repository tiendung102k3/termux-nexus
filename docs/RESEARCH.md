# Research notes and technology choices

Research checked 23 Nov 2026.

- **xterm.js:** official documentation describes it as a browser terminal UI that connects to a pseudoterminal/process; it is not itself a shell. NEXUS pairs xterm.js with a Python stdlib PTY bridge. https://xtermjs.org/ and https://github.com/xtermjs/xterm.js
- **xterm addons:** official addon guide documents `Terminal.loadAddon()` and the fit addon. https://xtermjs.org/docs/guides/using-addons/
- **Monaco Editor:** official repository identifies Monaco as the browser editor from VS Code. The AMD loader is deprecated upstream; this release pins the 0.52.2 AMD build for a direct CDN-loaded browser implementation. https://github.com/microsoft/monaco-editor
- **WebSocket server:** `ws` is a maintained Node.js WebSocket server/client library. NEXUS pins 8.23.0 rather than older 8.18.x versions; older 8.18.x releases were reported affected by advisories fixed in later releases. https://www.npmjs.com/package/ws and https://security.snyk.io/package/npm/ws
- **Termux packages:** official Termux package management guidance covers mirror selection and package upgrades. https://github.com/termux/termux-packages/wiki/Package-Management
- **Android storage:** Android scoped-storage documentation explains why an app cannot assume unrestricted access to every app's private data. NEXUS therefore works within Termux HOME and user-granted shared storage. https://developer.android.com/training/data-storage/index.html

Implementation consequences:

1. PTY uses Python's standard-library `pty.fork()` rather than a native Node PTY addon, avoiding a native addon build step on Android. Actual Android device testing is still required.
2. WebSocket compression is disabled; max message size and concurrent sessions are limited.
3. Server binds to loopback only. Do not expose the control plane to a LAN/public network.
4. Docker-like project profiles are process management, not containers or filesystem/UID isolation.
5. Plugin manifests are declarative and map only to server-allowlisted actions; arbitrary plugin JavaScript is not executed.
6. Archive extraction uses a separate Python helper that rejects traversal, links and special files and applies count/expanded-size limits.
