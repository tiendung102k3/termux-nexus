import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { resolvePythonBin } from '../lib/env.js';
import { DATA, safeName, safePath } from '../security.js';

const ROOT = path.join(DATA, 'archives');
fs.mkdirSync(ROOT, { recursive: true, mode: 0o700 });

const run = (bin, args, timeout = 120000, cwd = undefined) =>
  new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.stdout.on('data', (chunk) => {
      out += chunk;
    });
    child.stderr.on('data', (chunk) => {
      err += chunk;
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error((err || out || `${bin} exited ${code}`).slice(-4000)));
    });
  });

export function listArchives() {
  return fs
    .readdirSync(ROOT)
    .filter((n) => /\.(zip|tar\.gz|tgz)$/.test(n))
    .map((name) => {
      const s = fs.statSync(path.join(ROOT, name));
      return { name, size: s.size, modified: s.mtimeMs };
    })
    .sort((a, b) => b.modified - a.modified);
}

export function archiveFilePath(name) {
  const n = safeName(name);
  const p = path.join(ROOT, n);
  if (!fs.existsSync(p) || !fs.statSync(p).isFile()) {
    throw new Error('Archive not found');
  }
  return p;
}

export async function createArchive(input, label = 'archive', format = 'tar.gz') {
  const source = safePath(input);
  const st = fs.statSync(source);
  if (!st.isDirectory() && !st.isFile()) {
    throw new Error('Unsupported archive source');
  }
  if (source === ROOT || ROOT.startsWith(source + path.sep)) {
    throw new Error('Cannot archive a parent of the Nexus archive store');
  }
  if (!['zip', 'tar.gz'].includes(format)) {
    throw new Error('Supported formats: zip, tar.gz');
  }

  const base = safeName(label || path.basename(source)).replace(/\s+/g, '-');
  const name = `${base}-${Date.now()}.${format}`;
  const dest = path.join(ROOT, name);

  try {
    if (format === 'zip') {
      const args = st.isDirectory()
        ? ['-qr', dest, path.basename(source)]
        : ['-q', dest, path.basename(source)];
      await run('zip', args, 120000, path.dirname(source)).catch(() => {
        throw new Error('ZIP utility unavailable. Install it with: pkg install zip unzip');
      });
    } else {
      await run('tar', ['-czf', dest, '-C', path.dirname(source), path.basename(source)]);
    }
  } catch (err) {
    try {
      fs.unlinkSync(dest);
    } catch {}
    throw err;
  }

  return { name, path: dest, size: fs.statSync(dest).size };
}

function safeEntry(name) {
  if (
    typeof name !== 'string' ||
    !name ||
    name.startsWith('/') ||
    name.includes('\\') ||
    name.split('/').some((x) => x === '..')
  ) {
    throw new Error(`Unsafe archive entry: ${name}`);
  }
}

export async function inspectArchive(name) {
  const n = safeName(name);
  const p = path.join(ROOT, n);
  if (!fs.existsSync(p)) throw new Error('Archive not found');

  let entries = [];
  if (n.endsWith('.zip')) {
    const out = await run('unzip', ['-Z1', p]);
    entries = out.split('\n').filter(Boolean);
  } else {
    const out = await run('tar', ['-tzf', p]);
    entries = out.split('\n').filter(Boolean);
  }
  entries.forEach(safeEntry);
  return { name: n, entries: entries.slice(0, 2000), count: entries.length };
}

export async function extractArchive(name, destination) {
  const n = safeName(name);
  const archive = path.join(ROOT, n);
  if (!fs.existsSync(archive)) throw new Error('Archive not found');

  const dest = safePath(destination);
  fs.mkdirSync(dest, { recursive: true, mode: 0o700 });

  const listing = await inspectArchive(n);
  if (listing.count > 20000) throw new Error('Archive has too many entries');

  const staging = path.join(dest, `.nexus-extract-${crypto.randomBytes(6).toString('hex')}`);
  fs.mkdirSync(staging, { mode: 0o700 });
  const script = path.resolve(
    path.dirname(new URL(import.meta.url).pathname),
    '../../scripts/safe_extract.py'
  );
  const python = resolvePythonBin();

  try {
    await run(python, [script, n.endsWith('.zip') ? 'zip' : 'tar', archive, staging], 180000);
    const root = path.resolve(staging);
    for (const entry of fs.readdirSync(staging, { recursive: true })) {
      const p = path.join(staging, entry);
      const real = fs.realpathSync(p);
      if (real !== root && !real.startsWith(root + path.sep)) {
        throw new Error('Extraction path escaped staging directory');
      }
    }
    const finalPath = path.join(dest, `restored-${Date.now()}`);
    fs.renameSync(staging, finalPath);
    return { ok: true, path: finalPath, entries: listing.count };
  } catch (err) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw err;
  }
}

export function deleteArchive(name) {
  const p = archiveFilePath(name);
  fs.unlinkSync(p);
  return { ok: true };
}
