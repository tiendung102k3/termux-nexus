import fs from 'node:fs';
import path from 'node:path';
import { DATA } from '../security.js';

/**
 * Read JSON state from DATA directory, returning fallback if missing or corrupted.
 */
export function readStore(name, fallback) {
  const filePath = path.join(DATA, name);
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

/**
 * Atomically persist JSON state to DATA directory with owner-only permissions.
 */
export function writeStore(name, value) {
  const filePath = path.join(DATA, name);
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}
