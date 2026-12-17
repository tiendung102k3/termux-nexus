import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { resolvePythonBin } from '../lib/env.js';
import { safePath } from '../security.js';

const SCRIPT = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  '../../scripts/sqlite_inspect.py'
);

function execInspector(args) {
  const python = resolvePythonBin();
  return new Promise((resolve, reject) => {
    const child = spawn(python, [SCRIPT, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 10000);
    child.stdout.on('data', (c) => {
      out += c;
    });
    child.stderr.on('data', (c) => {
      err += c;
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) {
        try {
          resolve(JSON.parse(out));
        } catch {
          reject(new Error('Invalid SQLite inspector output'));
        }
      } else {
        try {
          const parsed = JSON.parse(err);
          reject(new Error(parsed.error || 'SQLite error'));
        } catch {
          reject(new Error((err || out || 'SQLite inspection failed').slice(-1000)));
        }
      }
    });
  });
}

function assertDbFile(input) {
  const p = safePath(input);
  const st = fs.statSync(p);
  if (!st.isFile()) throw new Error('Target must be a SQLite file');
  if (st.size > 512 * 1024 * 1024) throw new Error('Database exceeds 512 MB limit');
  return p;
}

export async function inspectSqlite(input) {
  const p = assertDbFile(input);
  const res = await execInspector(['inspect', p]);
  return { ...res, path: p, name: path.basename(p) };
}

export async function querySqlite(input, sql) {
  const p = assertDbFile(input);
  return execInspector(['query', p, String(sql || '')]);
}
