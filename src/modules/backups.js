import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { resolvePythonBin } from '../lib/env.js';
import { HOME, safeName } from '../security.js';
import { command } from '../system.js';

const DIR = path.join(HOME, 'nexus-backups');
fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });

export function listBackups() {
  return fs
    .readdirSync(DIR)
    .filter((x) => x.endsWith('.tar.gz'))
    .map((name) => {
      const s = fs.statSync(path.join(DIR, name));
      return { name, size: s.size, mtime: s.mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
}

export function backupFilePath(name) {
  const n = safeName(name);
  if (!n.endsWith('.tar.gz')) throw new Error('Invalid backup file');
  const p = path.join(DIR, n);
  if (!fs.existsSync(p) || !fs.statSync(p).isFile()) {
    throw new Error('Backup not found');
  }
  return p;
}

export async function createBackup(label = 'manual') {
  const n = safeName(label || 'manual').replace(/\s+/g, '-');
  const name = `nexus-${Date.now()}-${n}.tar.gz`;
  const dest = path.join(DIR, name);
  const sources = ['.config/termux-nexus', '.termux', 'projects'].filter((x) =>
    fs.existsSync(path.join(HOME, x))
  );
  if (!sources.length) {
    throw new Error('No backup sources found');
  }

  // Exclude archives inside .config/termux-nexus so backups stay compact and non-recursive.
  const args = [
    '--exclude=.config/termux-nexus/archives',
    '--exclude=*/node_modules',
    '-czf',
    dest,
    '-C',
    HOME,
    ...sources,
  ];
  const r = await command('tar', args, 240000);
  if (!r.ok) {
    try {
      fs.unlinkSync(dest);
    } catch {}
    throw new Error(r.output || 'Backup failed');
  }
  return { name, size: fs.statSync(dest).size };
}

export async function restoreBackup(name) {
  const p = backupFilePath(name);
  const out = path.join(HOME, 'nexus-restore', String(Date.now()));
  fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  const script = path.resolve(
    path.dirname(new URL(import.meta.url).pathname),
    '../../scripts/safe_extract.py'
  );
  const python = resolvePythonBin();

  await new Promise((resolve, reject) => {
    const child = spawn(python, [script, 'tar', p, out]);
    let err = '';
    child.stderr.on('data', (chunk) => {
      err += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(err || 'Restore extraction failed'));
    });
  });

  return {
    ok: true,
    reviewPath: out,
    note: 'Restored into a separate review directory; original files were not overwritten.',
  };
}

export function deleteBackup(name) {
  const p = backupFilePath(name);
  fs.unlinkSync(p);
  return { ok: true };
}
