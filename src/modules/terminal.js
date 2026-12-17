import fs from 'node:fs';
import { HOME, safePath } from '../security.js';
import { command } from '../system.js';

const ALLOW = {
  pwd: ['pwd'],
  whoami: ['whoami'],
  date: ['date'],
  uname: ['uname', '-a'],
  df: ['df', '-h'],
  free: ['free', '-h'],
  ip: ['ip', '-brief', 'address'],
  routes: ['ip', 'route'],
  disk: ['du', '-sh', HOME],
  termux: ['termux-info'],
  git: ['git', '--version'],
  node: ['node', '--version'],
  python: ['python3', '--version'],
  pkg: ['pkg', 'list-installed'],
};

export const DIAGNOSTIC_TASKS = Object.keys(ALLOW);

export async function runDiagnostic(task) {
  const args = ALLOW[task];
  if (!args) throw new Error('Command is not in the diagnostic allowlist');
  return command(args[0], args.slice(1), task === 'pkg' ? 30000 : 15000);
}

function isSafeTextFile(p) {
  try {
    const st = fs.statSync(p);
    return st.isFile() && st.size < 1024 * 1024;
  } catch {
    return false;
  }
}

export async function runSafeTool(data) {
  if (!['ls', 'cat', 'head', 'tail', 'grep'].includes(data.tool)) {
    throw new Error('Unsupported tool');
  }
  const p = safePath(data.path || '~');
  if (data.tool === 'ls') {
    return command('ls', ['-lah', p], 10000);
  }
  if (!isSafeTextFile(p)) throw new Error('Target must be a readable file under 1 MB');
  const args =
    data.tool === 'cat'
      ? [p]
      : data.tool === 'head'
        ? ['-n', '80', p]
        : data.tool === 'tail'
          ? ['-n', '80', p]
          : ['-n', '2', String(data.pattern || ''), p];
  return command(data.tool, args, 10000);
}
