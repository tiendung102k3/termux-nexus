import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { resolvePythonBin } from '../lib/env.js';
import { HOME, isWithinDirectory, safeName, safePath } from '../security.js';
import { getTermuxApiStatus, sendNotification } from './termuxApi.js';

const ROOT = path.join(HOME, 'projects');
const running = new Map();
const subscribers = new Map();

function notifySubscribers(id, event, payload) {
  const set = subscribers.get(id);
  if (!set) return;
  for (const fn of set) {
    try {
      fn(event, payload);
    } catch {}
  }
}

export function subscribeRuntime(id, onEvent) {
  const key = safeName(id);
  const item = running.get(key);
  if (!item) throw new Error('Project is not running');
  let set = subscribers.get(key);
  if (!set) {
    set = new Set();
    subscribers.set(key, set);
  }
  set.add(onEvent);
  return {
    initialOutput: item.output,
    meta: {
      id: key,
      pid: item.child.pid,
      profile: item.profile,
      port: item.port,
      url: item.port ? `http://127.0.0.1:${item.port}` : null,
      startedAt: item.startedAt,
    },
    unsubscribe() {
      set.delete(onEvent);
      if (set.size === 0) subscribers.delete(key);
    },
  };
}

function allocatePort(requestedPort) {
  const nexusPort = Number(process.env.PORT || 8080);
  const used = new Set([...running.values()].map((x) => x.port).filter(Boolean));
  used.add(nexusPort);

  if (requestedPort !== undefined && requestedPort !== null && requestedPort !== '') {
    const p = Number(requestedPort);
    if (!Number.isInteger(p) || p < 1024 || p > 65535) {
      throw new Error('Project port must be between 1024 and 65535');
    }
    if (p === nexusPort) {
      throw new Error(`Port ${p} is reserved by Termux Nexus`);
    }
    if (used.has(p)) {
      throw new Error(`Port ${p} is already assigned to another running project`);
    }
    return p;
  }

  for (let candidate = 3000; candidate < 3100; candidate++) {
    if (!used.has(candidate)) return candidate;
  }
  return 3100;
}

export function listRuntimes() {
  return [...running.entries()].map(([id, x]) => ({
    id,
    pid: x.child.pid,
    cwd: x.cwd,
    startedAt: x.startedAt,
    profile: x.profile,
    port: x.port,
    url: x.port ? `http://127.0.0.1:${x.port}` : null,
    output: x.output.slice(-8000),
  }));
}

export function isProjectRunning(dirOrId) {
  const id = path.basename(String(dirOrId || ''));
  return running.has(id);
}

export function startProject(input, profile = 'node', options = {}) {
  if (running.size >= 4) {
    throw new Error('Maximum 4 running projects reached');
  }
  const dir = safePath(input);
  if (dir === ROOT || !isWithinDirectory(dir, ROOT)) {
    throw new Error('Project must be inside ~/projects');
  }
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new Error('Project directory required');
  }
  const id = path.basename(dir);
  if (running.has(id)) {
    throw new Error('Project is already running');
  }

  const assignedPort = allocatePort(options.port);
  let bin;
  let args;

  if (profile === 'node') {
    const pkgPath = path.join(dir, 'package.json');
    if (!fs.existsSync(pkgPath)) throw new Error('package.json not found');
    const data = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const scripts = data.scripts || {};
    const requestedScript = options.script ? safeName(options.script) : null;
    const chosen = requestedScript || (scripts.dev ? 'dev' : scripts.start ? 'start' : null);
    if (!chosen || !scripts[chosen]) {
      throw new Error('package.json needs a start or dev script');
    }
    bin = 'npm';
    args = ['run', chosen];
  } else if (profile === 'python') {
    const entry = ['main.py', 'app.py'].find((n) => fs.existsSync(path.join(dir, n)));
    if (!entry) throw new Error('main.py or app.py not found');
    bin = resolvePythonBin();
    args = [entry];
  } else if (profile === 'php') {
    if (
      !fs.existsSync(path.join(dir, 'index.php')) &&
      !fs.existsSync(path.join(dir, 'public', 'index.php'))
    ) {
      throw new Error('index.php not found');
    }
    bin = 'php';
    args = ['-S', `127.0.0.1:${assignedPort}`, '-t', fs.existsSync(path.join(dir, 'public')) ? 'public' : '.'];
  } else if (profile === 'go') {
    if (!fs.existsSync(path.join(dir, 'go.mod'))) throw new Error('go.mod not found');
    bin = 'go';
    args = ['run', '.'];
  } else if (profile === 'static') {
    if (!fs.existsSync(path.join(dir, 'index.html'))) throw new Error('index.html not found');
    bin = resolvePythonBin();
    args = ['-m', 'http.server', String(assignedPort), '--bind', '127.0.0.1'];
  } else {
    throw new Error('Unsupported runtime profile');
  }

  const child = spawn(bin, args, {
    cwd: dir,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(assignedPort),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });

  const item = {
    child,
    cwd: dir,
    profile,
    port: assignedPort,
    startedAt: Date.now(),
    stopping: false,
    output: '',
  };

  const append = (chunk) => {
    const text = chunk.toString();
    item.output = (item.output + text).slice(-24000);
    notifySubscribers(id, 'data', { text });
  };

  child.stdout.on('data', append);
  child.stderr.on('data', append);
  child.on('error', (err) => {
    append(`\n[spawn error] ${err.message}`);
    notifySubscribers(id, 'exit', { code: 1, error: err.message });
    running.delete(id);
  });
  child.on('close', (code) => {
    const wasManualStop = item.stopping;
    notifySubscribers(id, 'exit', { code: code ?? 0, stopped: wasManualStop });
    running.delete(id);
    if (!wasManualStop && code !== 0) {
      const apiStatus = getTermuxApiStatus();
      if (apiStatus.prefs?.notifyOnCrash) {
        sendNotification(
          `Nexus Runtime Exited: ${id}`,
          `Process ${id} (${profile}) exited with code ${code ?? 'unknown'}`,
          `nexus-crash-${id}`
        ).catch(() => {});
      }
    }
  });

  running.set(id, item);
  return {
    id,
    pid: child.pid,
    profile,
    port: assignedPort,
    url: `http://127.0.0.1:${assignedPort}`,
  };
}

export function stopProject(id) {
  const key = safeName(id);
  const entry = running.get(key);
  if (!entry) throw new Error('Project is not running');
  entry.stopping = true;

  const signal = (sig) => {
    try {
      process.kill(-entry.child.pid, sig);
    } catch {
      try {
        entry.child.kill(sig);
      } catch {}
    }
  };
  signal('SIGTERM');
  setTimeout(() => {
    if (running.has(key)) signal('SIGKILL');
  }, 4000).unref();
  return { ok: true };
}

export function stopAllRuntimes() {
  for (const id of [...running.keys()]) {
    try {
      stopProject(id);
    } catch {}
  }
}
