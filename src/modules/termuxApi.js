import { execFileSync } from 'node:child_process';
import { readStore, writeStore } from '../lib/store.js';
import { command } from '../system.js';

const BINS = [
  'termux-battery-status',
  'termux-wake-lock',
  'termux-wake-unlock',
  'termux-clipboard-get',
  'termux-clipboard-set',
  'termux-notification',
];

let wakeLockActive = false;
let cachedCapabilities = null;

function hasBin(bin) {
  try {
    execFileSync('which', [bin], { stdio: 'ignore', timeout: 1500 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Probe installed Termux:API commands safely. Everything is optional.
 */
export function getTermuxApiStatus(forceRefresh = false) {
  if (!cachedCapabilities || forceRefresh) {
    const tools = {};
    for (const bin of BINS) {
      tools[bin] = hasBin(bin);
    }
    cachedCapabilities = tools;
  }
  const prefs = readStore('settings.json', { notifyOnJob: false, notifyOnCrash: false });
  return {
    available: Object.values(cachedCapabilities).some(Boolean),
    tools: cachedCapabilities,
    wakeLockActive,
    prefs,
  };
}

export function updateSettings(patch = {}) {
  const current = readStore('settings.json', { notifyOnJob: false, notifyOnCrash: false });
  const next = {
    notifyOnJob: patch.notifyOnJob !== undefined ? Boolean(patch.notifyOnJob) : Boolean(current.notifyOnJob),
    notifyOnCrash:
      patch.notifyOnCrash !== undefined ? Boolean(patch.notifyOnCrash) : Boolean(current.notifyOnCrash),
  };
  writeStore('settings.json', next);
  return next;
}

export async function setWakeLock(enable) {
  const status = getTermuxApiStatus();
  const targetBin = enable ? 'termux-wake-lock' : 'termux-wake-unlock';
  if (!status.tools[targetBin]) {
    return {
      ok: false,
      optionalMissing: true,
      wakeLockActive,
      message: 'Termux:API (termux-wake-lock) is not installed on this device.',
    };
  }
  const r = await command(targetBin, [], 5000);
  if (r.ok) {
    wakeLockActive = Boolean(enable);
  }
  return { ok: r.ok, wakeLockActive, output: r.output };
}

export async function getClipboard() {
  const status = getTermuxApiStatus();
  if (!status.tools['termux-clipboard-get']) {
    throw new Error('termux-clipboard-get is not available (Termux:API optional)');
  }
  const r = await command('termux-clipboard-get', [], 4000);
  if (!r.ok) throw new Error(r.output || 'Failed to read Termux clipboard');
  return { ok: true, text: r.output };
}

export async function setClipboard(text) {
  const status = getTermuxApiStatus();
  if (!status.tools['termux-clipboard-set']) {
    throw new Error('termux-clipboard-set is not available (Termux:API optional)');
  }
  const val = String(text ?? '');
  if (val.length > 100000) throw new Error('Clipboard payload too large');
  const r = await command('termux-clipboard-set', [val], 4000);
  if (!r.ok) throw new Error(r.output || 'Failed to write Termux clipboard');
  return { ok: true };
}

export async function sendNotification(title, content, id = 'nexus-alert') {
  const status = getTermuxApiStatus();
  if (!status.tools['termux-notification']) {
    return { ok: false, skipped: true };
  }
  const t = String(title || 'Termux Nexus').slice(0, 80);
  const c = String(content || '').slice(0, 240);
  return command(
    'termux-notification',
    ['--id', String(id), '--title', t, '--content', c],
    4000
  );
}
