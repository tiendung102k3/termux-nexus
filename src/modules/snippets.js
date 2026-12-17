import crypto from 'node:crypto';
import { readStore, writeStore } from '../lib/store.js';
import { safeName } from '../security.js';

const DEFAULT_SNIPPETS = [
  { id: 's-git-st', name: 'Git Status', command: 'git status -sb', autoRun: true },
  { id: 's-npm-dev', name: 'NPM Dev', command: 'npm run dev', autoRun: false },
  { id: 's-ls', name: 'List Files', command: 'ls -lah', autoRun: true },
  { id: 's-pkg-up', name: 'Pkg Update', command: 'pkg update && pkg upgrade -y', autoRun: false },
  { id: 's-ports', name: 'Node Procs', command: 'ps -A | grep -E "node|python"', autoRun: true },
];

let snippets = null;

function ensureSnippets() {
  if (snippets) return snippets;
  const loaded = readStore('snippets.json', null);
  if (Array.isArray(loaded)) {
    snippets = loaded;
  } else {
    snippets = DEFAULT_SNIPPETS.map((x) => ({ ...x }));
    writeStore('snippets.json', snippets);
  }
  return snippets;
}

export function listSnippets() {
  return ensureSnippets();
}

export function addSnippet(data = {}) {
  const list = ensureSnippets();
  const name = safeName(String(data.name || '').trim());
  const cmd = String(data.command || '').trim();
  if (!cmd || cmd.length > 500 || /[\r\n]/.test(cmd)) {
    throw new Error('Command must be a single line (1–500 characters)');
  }
  const item = {
    id: data.id && list.some((x) => x.id === data.id) ? data.id : crypto.randomUUID(),
    name,
    command: cmd,
    autoRun: Boolean(data.autoRun),
    createdAt: Date.now(),
  };
  const idx = list.findIndex((x) => x.id === item.id);
  if (idx >= 0) list[idx] = item;
  else list.push(item);

  writeStore('snippets.json', list);
  return item;
}

export function deleteSnippet(id) {
  const list = ensureSnippets();
  const next = list.filter((x) => x.id !== id);
  if (next.length === list.length) {
    throw new Error('Snippet not found');
  }
  snippets = next;
  writeStore('snippets.json', snippets);
  return { ok: true };
}
