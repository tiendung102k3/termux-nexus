import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { resolvePythonBin } from '../src/lib/env.js';

const srcRoot = path.resolve('src');
const jsFiles = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p);
    else if (p.endsWith('.js')) jsFiles.push(p);
  }
}

walk(srcRoot);
jsFiles.push(path.resolve('public/app.js'));
jsFiles.push(path.resolve('public/sw.js'));
jsFiles.push(path.resolve('scripts/fetch-vendor.mjs'));

let failed = 0;
for (const file of jsFiles) {
  const res = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (res.status !== 0) {
    failed++;
    console.error(`FAIL ${file}\n${res.stderr}`);
  } else {
    console.log(`PASS ${path.relative(process.cwd(), file)}`);
  }
}

const pyBin = resolvePythonBin();
const py = spawnSync(
  pyBin,
  ['-m', 'py_compile', 'pty/bridge.py', 'scripts/safe_extract.py', 'scripts/sqlite_inspect.py'],
  { encoding: 'utf8' }
);
if (py.status !== 0) {
  failed++;
  console.error(py.stderr);
} else {
  console.log(`PASS Python helpers (${pyBin})`);
}

let jsonValid = true;
for (const file of fs.readdirSync('plugins').filter((f) => f.endsWith('.json'))) {
  try {
    JSON.parse(fs.readFileSync(path.join('plugins', file), 'utf8'));
  } catch (err) {
    jsonValid = false;
    console.error(`FAIL plugins/${file}: ${err.message}`);
  }
}
try {
  JSON.parse(fs.readFileSync(path.resolve('public/manifest.webmanifest'), 'utf8'));
} catch (err) {
  jsonValid = false;
  console.error(`FAIL public/manifest.webmanifest: ${err.message}`);
}
if (!jsonValid) failed++;
else console.log('PASS Plugin manifests & PWA manifest JSON');

const total = jsFiles.length + 2;
console.log(`${total - failed}/${total} checks passed`);
if (failed) process.exit(1);
