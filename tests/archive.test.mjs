import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolvePythonBin } from '../src/lib/env.js';

const helper = fileURLToPath(new URL('../scripts/safe_extract.py', import.meta.url));
const python = resolvePythonBin();
const pyZip = String.raw`import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],'w'); z.writestr(sys.argv[2], 'fixture'); z.close()`;
const pyTarLink = String.raw`import sys,tarfile; t=tarfile.open(sys.argv[1],'w:gz'); info=tarfile.TarInfo('badlink'); info.type=tarfile.SYMTYPE; info.linkname='/etc/passwd'; t.addfile(info); t.close()`;

test('safe extractor accepts normal ZIP entries', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-zip-ok-'));
  try {
    const archive = path.join(root, 'ok.zip');
    const dest = path.join(root, 'out');
    const made = spawnSync(python, ['-c', pyZip, archive, 'folder/file.txt']);
    assert.equal(made.status, 0, made.stderr?.toString());
    const r = spawnSync(python, [helper, 'zip', archive, dest], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(path.join(dest, 'folder', 'file.txt'), 'utf8'), 'fixture');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('safe extractor rejects ZIP path traversal', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-zip-bad-'));
  try {
    const archive = path.join(root, 'bad.zip');
    const dest = path.join(root, 'out');
    const made = spawnSync(python, ['-c', pyZip, archive, '../escape.txt']);
    assert.equal(made.status, 0);
    const r = spawnSync(python, [helper, 'zip', archive, dest], { encoding: 'utf8' });
    assert.notEqual(r.status, 0);
    assert.equal(fs.existsSync(path.join(root, 'escape.txt')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('safe extractor rejects TAR symlink entries', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-tar-bad-'));
  try {
    const archive = path.join(root, 'bad.tar.gz');
    const dest = path.join(root, 'out');
    const made = spawnSync(python, ['-c', pyTarLink, archive]);
    assert.equal(made.status, 0, made.stderr?.toString());
    const r = spawnSync(python, [helper, 'tar', archive, dest], { encoding: 'utf8' });
    assert.notEqual(r.status, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
