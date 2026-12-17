import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const HOME = os.homedir();
export const DATA = path.join(HOME, '.config', 'termux-nexus');
export const TOKEN_FILE = path.join(DATA, 'token');

fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
try {
  fs.chmodSync(DATA, 0o700);
} catch {}

if (!fs.existsSync(TOKEN_FILE)) {
  fs.writeFileSync(TOKEN_FILE, crypto.randomBytes(32).toString('base64url'), {
    mode: 0o600,
    flag: 'wx',
  });
}
try {
  fs.chmodSync(TOKEN_FILE, 0o600);
} catch {}

export let TOKEN = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
export const ROOTS = [HOME, '/storage/emulated/0'].map((p) => path.resolve(p));

export function getToken() {
  return TOKEN;
}

/**
 * Generate a new Access Token, persist it atomically (0600), and update live server token.
 */
export function rotateToken() {
  const next = crypto.randomBytes(32).toString('base64url');
  const tmp = `${TOKEN_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, next, { mode: 0o600 });
  fs.renameSync(tmp, TOKEN_FILE);
  try {
    fs.chmodSync(TOKEN_FILE, 0o600);
  } catch {}
  TOKEN = next;
  return TOKEN;
}

function canonicalizeRoots() {
  return ROOTS.map((root) => {
    try {
      return fs.realpathSync(root);
    } catch {
      return root;
    }
  });
}

/**
 * Check whether a canonical path sits at or inside a canonical parent directory.
 */
export function isWithinDirectory(candidatePath, baseDir) {
  const realBase = fs.existsSync(baseDir) ? fs.realpathSync(baseDir) : path.resolve(baseDir);
  const realCandidate = fs.existsSync(candidatePath)
    ? fs.realpathSync(candidatePath)
    : path.resolve(candidatePath);
  return realCandidate === realBase || realCandidate.startsWith(realBase + path.sep);
}

/**
 * Resolve a user-supplied path and ensure it cannot escape permitted Termux roots
 * via traversal or symlinks (including dangling symlinks).
 */
export function safePath(input = '~') {
  if (typeof input !== 'string' || !input.trim() || input.length > 2048 || input.includes('\0')) {
    throw new Error('Invalid path');
  }
  const normalizedInput = input.trim();
  let expanded =
    normalizedInput === '~'
      ? HOME
      : normalizedInput.startsWith('~/')
        ? path.join(HOME, normalizedInput.slice(2))
        : normalizedInput;

  if (!path.isAbsolute(expanded)) {
    expanded = path.join(HOME, expanded);
  }
  const resolved = path.resolve(expanded);
  const canonicalRoots = canonicalizeRoots();

  // Walk upward to the nearest existing filesystem entry (using lstat so dangling symlinks are caught).
  let probe = resolved;
  while (true) {
    let lst;
    try {
      lst = fs.lstatSync(probe);
    } catch (err) {
      if (err?.code === 'ENOENT') {
        const parent = path.dirname(probe);
        if (parent === probe) break;
        probe = parent;
        continue;
      }
      throw new Error('Path outside permitted roots (symlink escape blocked)');
    }

    let target;
    try {
      target = fs.realpathSync(probe);
    } catch {
      throw new Error(
        lst.isSymbolicLink()
          ? 'Path outside permitted roots (dangling symlink blocked)'
          : 'Cannot resolve path'
      );
    }
    const targetAllowed = canonicalRoots.some(
      (root) => target === root || target.startsWith(root + path.sep)
    );
    if (!targetAllowed) {
      throw new Error('Path outside permitted roots (symlink escape blocked)');
    }
    return resolved;
  }

  throw new Error('Cannot resolve path');
}

/**
 * Validate a single filename or identifier without path separators or shell metacharacters.
 */
export function safeName(value) {
  if (
    typeof value !== 'string' ||
    !/^[\p{L}\p{N}._ @+-]{1,120}$/u.test(value) ||
    value === '.' ||
    value === '..'
  ) {
    throw new Error('Invalid name');
  }
  return value;
}

/**
 * Constant-time bearer token check against the active token.
 */
export function constantTimeToken(value) {
  if (typeof value !== 'string') return false;
  const a = Buffer.from(value);
  const b = Buffer.from(TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
