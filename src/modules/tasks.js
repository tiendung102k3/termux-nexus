import { spawn } from 'node:child_process';
import crypto from 'node:crypto';

const tasks = new Map();

function pruneOldTasks() {
  if (tasks.size <= 30) return;
  const now = Date.now();
  for (const [id, t] of tasks) {
    if (t.done && now - t.createdAt > 15 * 60 * 1000) {
      tasks.delete(id);
    }
  }
}

/**
 * Spawn an allowlisted DevOps/Git command and broadcast live output to SSE subscribers.
 */
export function startStreamTask({ label, bin, args, cwd, timeoutMs = 300000 }) {
  pruneOldTasks();
  const id = crypto.randomUUID();
  const task = {
    id,
    label,
    cwd,
    createdAt: Date.now(),
    done: false,
    code: null,
    output: '',
    subscribers: new Set(),
  };

  const broadcast = (event, payload) => {
    for (const fn of task.subscribers) {
      try {
        fn(event, payload);
      } catch {}
    }
  };

  const child = spawn(bin, args, {
    cwd,
    env: {
      ...process.env,
      TERM: 'xterm-256color',
      GIT_TERMINAL_PROMPT: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const timer = setTimeout(() => {
    try {
      child.kill('SIGKILL');
    } catch {}
  }, timeoutMs);

  const onChunk = (chunk) => {
    const text = chunk.toString();
    task.output = (task.output + text).slice(-60000);
    broadcast('data', { text });
  };

  child.stdout.on('data', onChunk);
  child.stderr.on('data', onChunk);
  child.on('error', (err) => {
    clearTimeout(timer);
    onChunk(`\n[error] ${err.message}\n`);
    task.done = true;
    task.code = 1;
    broadcast('done', { code: 1 });
  });
  child.on('close', (code) => {
    clearTimeout(timer);
    task.done = true;
    task.code = code ?? 0;
    broadcast('done', { code: task.code });
  });

  tasks.set(id, task);
  return { id, label, cwd };
}

export function subscribeTask(id, onEvent) {
  const task = tasks.get(id);
  if (!task) throw new Error('Task not found');
  task.subscribers.add(onEvent);
  return {
    task: {
      id: task.id,
      label: task.label,
      cwd: task.cwd,
      done: task.done,
      code: task.code,
      output: task.output,
    },
    unsubscribe() {
      task.subscribers.delete(onEvent);
    },
  };
}
