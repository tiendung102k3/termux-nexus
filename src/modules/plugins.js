import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readStore, writeStore } from '../lib/store.js';
import { DATA, HOME, safeName } from '../security.js';
import { command, listeningPorts, metrics, processList } from '../system.js';

const USER_DIR = path.join(DATA, 'plugins');
const APP_DIR = fileURLToPath(new URL('../../plugins/', import.meta.url));
fs.mkdirSync(USER_DIR, { recursive: true, mode: 0o700 });

const ALLOWED_CAPS = new Set([
  'system.read',
  'projects.read',
  'git.read',
  'network.read',
  'ports.read',
  'processes.read',
]);

const ACTION_CAP = {
  'disk-report': 'system.read',
  'project-list': 'projects.read',
  'git-status': 'git.read',
  'network-report': 'network.read',
  'ports-report': 'ports.read',
  'top-processes': 'processes.read',
};

let state = readStore('plugins.json', {});

function validManifest(m) {
  if (!m || typeof m !== 'object' || !/^[-a-z0-9_]{2,48}$/.test(m.id || '')) return false;
  if (
    typeof m.name !== 'string' ||
    m.name.length > 60 ||
    typeof m.version !== 'string' ||
    typeof m.description !== 'string'
  ) {
    return false;
  }
  if (!Array.isArray(m.capabilities) || !Array.isArray(m.actions) || !m.capabilities.length || !m.actions.length) {
    return false;
  }
  return (
    m.capabilities.every((x) => ALLOWED_CAPS.has(x)) &&
    m.actions.every((x) => Object.hasOwn(ACTION_CAP, x) && m.capabilities.includes(ACTION_CAP[x]))
  );
}

function manifests() {
  const found = new Map();
  for (const dir of [APP_DIR, USER_DIR]) {
    try {
      for (const file of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
        try {
          const m = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
          if (validManifest(m)) found.set(m.id, m);
        } catch {}
      }
    } catch {}
  }
  return [...found.values()];
}

export function listPlugins() {
  return manifests().map((m) => ({
    ...m,
    enabled: state[m.id]?.enabled === true,
    granted: state[m.id]?.granted || [],
  }));
}

export function setPlugin(id, enabled, granted = []) {
  const cleanId = safeName(id);
  const m = manifests().find((x) => x.id === cleanId);
  if (!m) throw new Error('Unknown plugin');
  if (!Array.isArray(granted) || granted.some((x) => !m.capabilities.includes(x))) {
    throw new Error('Invalid plugin permissions');
  }
  state[cleanId] = { enabled: Boolean(enabled), granted: [...new Set(granted)] };
  writeStore('plugins.json', state);
  return listPlugins().find((x) => x.id === cleanId);
}

export async function runPlugin(id, action) {
  const cleanId = safeName(id);
  const m = manifests().find((x) => x.id === cleanId);
  const s = state[cleanId];
  if (!m || !s?.enabled) throw new Error('Plugin is disabled');
  if (!m.actions.includes(action)) throw new Error('Action is not declared by this plugin');
  const needed = ACTION_CAP[action];
  if (!s.granted?.includes(needed)) throw new Error(`Permission not granted: ${needed}`);

  if (action === 'disk-report') {
    return command('df', ['-h', HOME], 10000);
  }
  if (action === 'project-list') {
    const root = path.join(HOME, 'projects');
    return {
      items: fs.existsSync(root)
        ? fs
            .readdirSync(root, { withFileTypes: true })
            .filter((x) => x.isDirectory())
            .map((x) => x.name)
        : [],
    };
  }
  if (action === 'git-status') {
    const root = path.join(HOME, 'projects');
    const out = [];
    if (fs.existsSync(root)) {
      for (const d of fs.readdirSync(root, { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        const p = path.join(root, d.name);
        if (fs.existsSync(path.join(p, '.git'))) {
          const r = await command('git', ['-C', p, 'status', '--short', '--branch'], 10000);
          out.push({ project: d.name, status: r.output });
        }
      }
    }
    return { items: out };
  }
  if (action === 'network-report') {
    const mData = await metrics();
    return { interfaces: mData.network || [] };
  }
  if (action === 'ports-report') {
    return { sockets: listeningPorts() };
  }
  if (action === 'top-processes') {
    const list = await processList();
    const top = [...list.items].sort((a, b) => b.cpu - a.cpu || b.mem - a.mem).slice(0, 15);
    return { processes: top };
  }

  throw new Error('Unsupported plugin action');
}
