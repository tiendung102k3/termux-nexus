import fs from 'node:fs';
import path from 'node:path';
import { HOME, isWithinDirectory, safePath } from '../security.js';
import { command } from '../system.js';
import { startStreamTask } from './tasks.js';

const ROOT = path.join(HOME, 'projects');

function assertProjectDir(input) {
  const p = safePath(input);
  if (p === ROOT || !isWithinDirectory(p, ROOT)) {
    throw new Error('Git operations are restricted to repositories inside ~/projects');
  }
  if (!fs.existsSync(p) || !fs.statSync(p).isDirectory()) {
    throw new Error('Project directory not found');
  }
  return p;
}

function repo(input) {
  const p = assertProjectDir(input);
  if (!fs.existsSync(path.join(p, '.git'))) {
    throw new Error('Not a Git repository');
  }
  return p;
}

function validateRelativeFile(fileInput) {
  const f = String(fileInput || '').trim();
  if (!f || f.startsWith('/') || f.includes('\0') || f.split(/[\\/]/).includes('..')) {
    throw new Error('Invalid relative file path');
  }
  return f;
}

function validateBranchName(branchInput) {
  const b = String(branchInput || '').trim();
  if (!/^[A-Za-z0-9._/-]{1,80}$/.test(b) || b.includes('..') || b.startsWith('-')) {
    throw new Error('Invalid branch name');
  }
  return b;
}

function parsePorcelainStatus(output) {
  const lines = String(output || '').split('\n').filter(Boolean);
  let branchLine = '';
  const files = [];
  for (const line of lines) {
    if (line.startsWith('## ')) {
      branchLine = line.slice(3).trim();
      continue;
    }
    if (line.length >= 4) {
      const x = line[0];
      const y = line[1];
      const file = line.slice(3).trim().replace(/^"(.*)"$/, '$1');
      files.push({
        code: `${x}${y}`,
        staged: x !== ' ' && x !== '?',
        unstaged: y !== ' ',
        untracked: x === '?' && y === '?',
        file,
      });
    }
  }
  return { branchLine, files };
}

export async function initRepo(input) {
  const p = assertProjectDir(input);
  if (fs.existsSync(path.join(p, '.git'))) {
    throw new Error('Directory is already a Git repository');
  }
  return command('git', ['-C', p, 'init'], 15000);
}

export function startGitStreamTask(input, op) {
  const p = repo(input);
  const map = {
    fetch: ['fetch', '--progress', '--prune'],
    pull: ['pull', '--progress', '--ff-only'],
    push: ['push', '--progress'],
  };
  if (!map[op]) throw new Error('Unsupported streamed Git operation');
  return startStreamTask({
    label: `git ${op} (${path.basename(p)})`,
    bin: 'git',
    args: ['-C', p, ...map[op]],
    cwd: p,
  });
}

export function getSshKeyStatus() {
  const sshDir = path.join(HOME, '.ssh');
  const pubPath = path.join(sshDir, 'id_ed25519.pub');
  if (!fs.existsSync(pubPath)) {
    return { exists: false, pubPath, publicKey: '' };
  }
  return {
    exists: true,
    pubPath,
    publicKey: fs.readFileSync(pubPath, 'utf8').trim(),
  };
}

export async function generateSshKey(comment = 'termux-nexus') {
  const sshDir = path.join(HOME, '.ssh');
  fs.mkdirSync(sshDir, { recursive: true, mode: 0o700 });
  const keyPath = path.join(sshDir, 'id_ed25519');
  const pubPath = `${keyPath}.pub`;
  if (fs.existsSync(keyPath)) {
    return getSshKeyStatus();
  }
  const cleanComment = String(comment || 'termux-nexus').replace(/[^A-Za-z0-9_.@-]/g, '').slice(0, 64) || 'termux-nexus';
  const r = await command('ssh-keygen', ['-t', 'ed25519', '-C', cleanComment, '-N', '', '-f', keyPath], 15000);
  if (!r.ok && !fs.existsSync(pubPath)) {
    throw new Error(r.output || 'Failed to generate SSH key');
  }
  return getSshKeyStatus();
}

export async function action(input, op, extra = {}) {
  if (op === 'init') {
    return initRepo(input);
  }
  const p = repo(input);
  let args;
  switch (op) {
    case 'status':
      args = ['status', '--short', '--branch'];
      break;
    case 'status-porcelain': {
      const r = await command('git', ['-C', p, 'status', '--porcelain=v1', '--branch'], 15000);
      return { ...r, parsed: parsePorcelainStatus(r.output) };
    }
    case 'log':
      args = ['log', '-30', '--date=short', '--pretty=format:%h%x09%ad%x09%an%x09%s'];
      break;
    case 'branches':
      args = ['branch', '-a', '--no-color'];
      break;
    case 'remotes':
      args = ['remote', '-v'];
      break;
    case 'diff':
      args = ['diff', '--no-ext-diff', '--'];
      break;
    case 'diff-staged':
      args = ['diff', '--cached', '--no-ext-diff', '--'];
      break;
    case 'diff-file': {
      const f = validateRelativeFile(extra.file);
      args = ['diff', '--no-ext-diff', '--', f];
      break;
    }
    case 'file-head': {
      const f = validateRelativeFile(extra.file);
      const r = await command('git', ['-C', p, 'show', `HEAD:${f}`], 15000);
      const fullPath = path.join(p, f);
      let working = '';
      try {
        if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
          working = fs.readFileSync(fullPath, 'utf8');
        }
      } catch {}
      return {
        ok: true,
        file: f,
        fullPath,
        head: r.ok ? r.output : '',
        working,
        hasHead: r.ok,
      };
    }
    case 'show': {
      const ref = String(extra.ref || 'HEAD').trim();
      if (!/^[A-Za-z0-9._^~-]{1,40}$/.test(ref)) {
        throw new Error('Invalid commit reference');
      }
      args = ['show', '--stat', ref];
      break;
    }
    case 'stage': {
      const f = extra.all ? '.' : validateRelativeFile(extra.file);
      args = ['add', '--', f];
      break;
    }
    case 'unstage': {
      const f = extra.all ? '.' : validateRelativeFile(extra.file);
      args = ['restore', '--staged', '--', f];
      break;
    }
    case 'discard': {
      const f = validateRelativeFile(extra.file);
      args = ['restore', '--', f];
      break;
    }
    case 'commit': {
      const msg = String(extra.message || '').trim();
      if (!msg || msg.length > 200) {
        throw new Error('Commit message must be 1–200 characters');
      }
      args = ['commit', '-m', msg];
      break;
    }
    case 'branch-create': {
      const b = validateBranchName(extra.branch);
      args = ['switch', '-c', b];
      break;
    }
    case 'checkout': {
      const b = validateBranchName(extra.branch);
      args = ['switch', b];
      break;
    }
    case 'stash': {
      const msg = String(extra.message || '').trim().slice(0, 120);
      args = msg ? ['stash', 'push', '-m', msg] : ['stash', 'push'];
      break;
    }
    case 'stash-pop':
      args = ['stash', 'pop'];
      break;
    case 'fetch':
      args = ['fetch', '--prune'];
      break;
    case 'pull':
      args = ['pull', '--ff-only'];
      break;
    case 'push':
      args = ['push'];
      break;
    default:
      throw new Error('Unsupported Git action');
  }

  const timeout = op === 'push' || op === 'pull' || op === 'fetch' ? 180000 : 30000;
  return command('git', ['-C', p, ...args], timeout);
}
