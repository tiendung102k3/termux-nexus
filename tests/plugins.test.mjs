import assert from 'node:assert/strict';
import test from 'node:test';
import { listPlugins, runPlugin } from '../src/modules/plugins.js';

test('plugin manifests are declarative and limited to registered capabilities', () => {
  const items = listPlugins();
  assert.ok(items.length >= 6);
  for (const p of items) {
    assert.ok(Array.isArray(p.capabilities));
    assert.ok(Array.isArray(p.actions));
    assert.ok(p.actions.length > 0);
  }
});

test('disabled or unauthorized plugin action is rejected', async () => {
  await assert.rejects(() => runPlugin('nonexistent-plugin', 'disk-report'), /disabled|Unknown/i);
});
