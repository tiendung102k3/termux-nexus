import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolvePythonBin } from '../lib/env.js';
import { HOME, safePath } from '../security.js';

const BRIDGE = fileURLToPath(new URL('../../pty/bridge.py', import.meta.url));
const MAX_SESSIONS = 3;
const MAX_SCROLLBACK_BYTES = 64 * 1024;

const sessions = new Map();

function spawnBridgeSession(cwdInput) {
  const python = resolvePythonBin();
  let cwd = HOME;
  if (cwdInput) {
    try {
      cwd = safePath(cwdInput);
    } catch {
      cwd = HOME;
    }
  }

  const id = crypto.randomUUID();
  const child = spawn(python, [BRIDGE], {
    cwd,
    env: { ...process.env, TERM: 'xterm-256color', NEXUS_PTY_CWD: cwd },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const session = {
    id,
    cwd,
    createdAt: Date.now(),
    lastActivity: Date.now(),
    child,
    stderr: '',
    finished: false,
    scrollback: Buffer.alloc(0),
    listeners: new Set(),
  };

  const appendScrollback = (buf) => {
    const combined = Buffer.concat([session.scrollback, buf]);
    session.scrollback =
      combined.length > MAX_SCROLLBACK_BYTES
        ? combined.subarray(combined.length - MAX_SCROLLBACK_BYTES)
        : combined;
  };

  const notifyExit = (code, errMsg) => {
    if (session.finished) return;
    session.finished = true;
    sessions.delete(id);
    for (const listener of [...session.listeners]) {
      try {
        listener.onExit(code, errMsg);
      } catch {}
    }
    session.listeners.clear();
  };

  child.stderr.on('data', (chunk) => {
    session.stderr = (session.stderr + chunk.toString()).slice(-2000);
  });
  child.stdin.on('error', () => {});

  let lineBuf = '';
  child.stdout.on('data', (chunk) => {
    lineBuf += chunk.toString();
    let idx;
    while ((idx = lineBuf.indexOf('\n')) >= 0) {
      const line = lineBuf.slice(0, idx);
      lineBuf = lineBuf.slice(idx + 1);
      try {
        const msg = JSON.parse(line);
        if (msg.type === 'data') {
          const dataBuf = Buffer.from(msg.data, 'base64');
          session.lastActivity = Date.now();
          appendScrollback(dataBuf);
          for (const listener of session.listeners) {
            try {
              listener.onData(dataBuf);
            } catch {}
          }
        } else if (msg.type === 'exit') {
          notifyExit(msg.code ?? 0, session.stderr);
        }
      } catch {}
    }
  });

  child.on('error', (err) => notifyExit(1, err.message));
  child.on('close', (code) => notifyExit(code ?? 0, session.stderr));

  sessions.set(id, session);
  return session;
}

/**
 * Attach to an existing persistent PTY session by ID, or create a new one.
 * Detaching a WebSocket keeps the shell running in the background.
 */
export function attachPty({ sessionId, cwd, onData, onExit }) {
  let session = sessionId ? sessions.get(sessionId) : null;
  const reattached = Boolean(session && !session.finished);

  if (!reattached) {
    if (sessions.size >= MAX_SESSIONS) {
      throw new Error(`Maximum ${MAX_SESSIONS} active PTY sessions reached`);
    }
    session = spawnBridgeSession(cwd);
  }

  const listener = { onData, onExit };
  session.listeners.add(listener);

  return {
    sessionId: session.id,
    cwd: session.cwd,
    reattached,
    scrollback: reattached ? session.scrollback : Buffer.alloc(0),
    write(data) {
      if (session.child.exitCode === null && !session.child.stdin.destroyed) {
        session.lastActivity = Date.now();
        session.child.stdin.write(
          JSON.stringify({ type: 'input', data: Buffer.from(data).toString('base64') }) + '\n'
        );
      }
    },
    resize(cols, rows) {
      if (session.child.exitCode === null && !session.child.stdin.destroyed) {
        session.child.stdin.write(JSON.stringify({ type: 'resize', cols, rows }) + '\n');
      }
    },
    detach() {
      session.listeners.delete(listener);
    },
    kill() {
      killPtySession(session.id);
    },
  };
}

export function listPtySessions() {
  return [...sessions.values()].map((s) => ({
    id: s.id,
    cwd: s.cwd,
    pid: s.child.pid,
    createdAt: s.createdAt,
    lastActivity: s.lastActivity,
    attachedClients: s.listeners.size,
    scrollbackBytes: s.scrollback.length,
  }));
}

export function killPtySession(id) {
  const session = sessions.get(id);
  if (!session) return { ok: false, error: 'PTY session not found' };
  const { child } = session;
  if (child.exitCode === null && !child.stdin.destroyed) {
    try {
      child.stdin.write('{"type":"close"}\n');
    } catch {}
    setTimeout(() => {
      if (child.exitCode === null) {
        try {
          child.kill('SIGTERM');
        } catch {}
      }
    }, 800).unref();
  }
  return { ok: true, id };
}

export function stopAllPty() {
  for (const id of [...sessions.keys()]) {
    killPtySession(id);
  }
}

/**
 * Legacy helper kept for direct non-persistent callers.
 */
export function createPty(onData, onExit, options = {}) {
  const handle = attachPty({ cwd: options.cwd, onData, onExit });
  return {
    write: handle.write,
    resize: handle.resize,
    close: handle.kill,
  };
}
