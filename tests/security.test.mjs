import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { getConfig } from '../src/lib/env.js';
import { constantTimeToken, HOME, isWithinDirectory, safeName, safePath, TOKEN } from '../src/security.js';

test('safePath accepts paths inside HOME', () => {
  assert.equal(safePath(path.join(HOME, 'projects')), path.join(HOME, 'projects'));
});

test('safePath rejects traversal outside allowed roots', () => {
  assert.throws(() => safePath('/etc/passwd'), /outside permitted roots/);
});

test('safePath blocks symlink escape outside HOME', () => {
  const link = path.join(HOME, `.nexus-test-link-${process.pid}`);
  try {
    fs.symlinkSync('/etc', link);
    assert.throws(() => safePath(path.join(link, 'hosts')), /outside permitted roots/);
  } finally {
    try {
      fs.unlinkSync(link);
    } catch {}
  }
});

test('safePath blocks dangling symlink escape', () => {
  const link = path.join(HOME, `.nexus-dangling-link-${process.pid}`);
  try {
    fs.symlinkSync('/etc/nexus_nonexistent_target_xyz', link);
    assert.throws(() => safePath(link), /outside permitted roots/);
  } finally {
    try {
      fs.unlinkSync(link);
    } catch {}
  }
});

test('isWithinDirectory detects containment accurately', () => {
  assert.equal(isWithinDirectory(path.join(HOME, 'projects', 'app'), path.join(HOME, 'projects')), true);
  assert.equal(isWithinDirectory(path.join(HOME, 'projects-evil'), path.join(HOME, 'projects')), false);
});

test('safeName rejects traversal and shell metacharacters', () => {
  assert.throws(() => safeName('../bad'));
  assert.throws(() => safeName('bad;id'));
  assert.equal(safeName('hello world'), 'hello world');
});

test('token comparison accepts exact token only', () => {
  assert.equal(constantTimeToken(TOKEN), true);
  assert.equal(constantTimeToken(TOKEN + 'x'), false);
});

test('getConfig clamps non-loopback host by default', () => {
  const prev = process.env.HOST;
  try {
    process.env.HOST = '0.0.0.0';
    delete process.env.NEXUS_ALLOW_NON_LOOPBACK;
    const cfg = getConfig();
    assert.equal(cfg.host, '127.0.0.1');
  } finally {
    if (prev === undefined) delete process.env.HOST;
    else process.env.HOST = prev;
  }
});
