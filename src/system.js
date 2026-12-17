import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { HOME } from './security.js';

const exec = promisify(execFile);

/**
 * Execute an external binary with argument array (no shell interpolation).
 */
export async function command(bin, args = [], timeout = 12000) {
  try {
    const { stdout, stderr } = await exec(bin, args, {
      timeout,
      maxBuffer: 2 * 1024 * 1024,
      env: {
        ...process.env,
        TERM: 'xterm-256color',
        GIT_TERMINAL_PROMPT: '0',
      },
    });
    return { ok: true, code: 0, output: (stdout + stderr).slice(-30000) };
  } catch (err) {
    return {
      ok: false,
      code: err.code ?? 1,
      output: String((err.stdout || '') + (err.stderr || err.message)).slice(-30000),
    };
  }
}

function readMeminfo() {
  try {
    const text = fs.readFileSync('/proc/meminfo', 'utf8');
    const map = {};
    for (const line of text.split('\n')) {
      const match = line.match(/^(\w+):\s+(\d+)\s+kB/);
      if (match) map[match[1]] = Number(match[2]) * 1024;
    }
    const total = map.MemTotal || os.totalmem();
    const avail = map.MemAvailable || map.MemFree || 0;
    const swapTotal = map.SwapTotal || 0;
    const swapFree = map.SwapFree || 0;
    return {
      total,
      used: Math.max(0, total - avail),
      available: avail,
      swapTotal,
      swapUsed: Math.max(0, swapTotal - swapFree),
    };
  } catch {
    const total = os.totalmem();
    const free = os.freemem();
    return { total, used: Math.max(0, total - free), available: free, swapTotal: 0, swapUsed: 0 };
  }
}

function networkStats() {
  try {
    return fs
      .readFileSync('/proc/net/dev', 'utf8')
      .split('\n')
      .slice(2)
      .filter((x) => x.includes(':'))
      .map((line) => {
        const [name, rest] = line.split(':');
        const cols = rest.trim().split(/\s+/).map(Number);
        return { name: name.trim(), rx: cols[0] || 0, tx: cols[8] || 0 };
      });
  } catch {
    return [];
  }
}

function decodeHexIpv4(hex) {
  if (!/^[0-9A-Fa-f]{8}$/.test(hex)) return hex;
  const bytes = [];
  for (let i = 6; i >= 0; i -= 2) {
    bytes.push(parseInt(hex.slice(i, i + 2), 16));
  }
  return bytes.join('.');
}

function decodeHexIpv6(hex) {
  if (!/^[0-9A-Fa-f]{32}$/.test(hex)) return hex;
  if (hex === '00000000000000000000000000000000') return '::';
  if (hex === '00000000000000000000000001000000') return '::1';
  if (hex.startsWith('0000000000000000FFFF0000') || hex.startsWith('0000000000000000ffff0000')) {
    return `::ffff:${decodeHexIpv4(hex.slice(24))}`;
  }
  const groups = [];
  for (let i = 0; i < 32; i += 8) {
    const word = hex.slice(i, i + 8);
    const p1 = word.slice(6, 8) + word.slice(4, 6);
    const p2 = word.slice(2, 4) + word.slice(0, 2);
    groups.push(p1.replace(/^0+/, '') || '0', p2.replace(/^0+/, '') || '0');
  }
  return groups.join(':');
}

const TCP_STATES = {
  '01': 'ESTABLISHED',
  '02': 'SYN_SENT',
  '03': 'SYN_RECV',
  '04': 'FIN_WAIT1',
  '05': 'FIN_WAIT2',
  '06': 'TIME_WAIT',
  '07': 'CLOSE',
  '08': 'CLOSE_WAIT',
  '09': 'LAST_ACK',
  '0A': 'LISTEN',
  '0B': 'CLOSING',
};

/**
 * Inspect listening and active TCP sockets via /proc/net/tcp{,6} without root.
 */
export function listeningPorts() {
  const entries = [];
  const specs = [
    { file: '/proc/net/tcp', proto: 'tcp4', decode: decodeHexIpv4 },
    { file: '/proc/net/tcp6', proto: 'tcp6', decode: decodeHexIpv6 },
  ];
  for (const spec of specs) {
    try {
      const lines = fs.readFileSync(spec.file, 'utf8').split('\n').slice(1);
      for (const line of lines) {
        const parts = line.trim().split(/\s+/);
        if (parts.length < 8) continue;
        const [localHex, portHex] = parts[1].split(':');
        const stateCode = parts[3]?.toUpperCase();
        if (stateCode !== '0A' && stateCode !== '01') continue;
        entries.push({
          proto: spec.proto,
          address: spec.decode(localHex),
          port: parseInt(portHex, 16),
          state: TCP_STATES[stateCode] || stateCode,
          uid: Number(parts[7] || 0),
        });
      }
    } catch {
      // Blocked by SELinux or unavailable on host
    }
  }
  return entries.sort((a, b) => (a.state === 'LISTEN' ? -1 : 1) - (b.state === 'LISTEN' ? -1 : 1) || a.port - b.port);
}

/**
 * Collect system metrics (CPU, memory, disk, network, optional Termux battery).
 */
export async function metrics() {
  let disk = { total: 0, free: 0, used: 0 };
  try {
    const r = await command('df', ['-k', HOME], 5000);
    const line = r.output.trim().split('\n').at(-1).trim().split(/\s+/);
    disk = {
      total: Number(line[1]) * 1024,
      used: Number(line[2]) * 1024,
      free: Number(line[3]) * 1024,
    };
  } catch {}

  let battery = null;
  try {
    const r = await command('termux-battery-status', [], 3000);
    if (r.ok) battery = JSON.parse(r.output);
  } catch {}

  const cpuList = os.cpus();
  const cpuCount =
    cpuList.length || (typeof os.availableParallelism === 'function' ? os.availableParallelism() : 0);

  return {
    hostname: os.hostname(),
    platform: os.platform(),
    arch: os.arch(),
    release: os.release(),
    uptime: os.uptime(),
    load: os.loadavg(),
    cpus: cpuCount,
    cpuModel: cpuList[0]?.model || 'Android ARM64 CPU',
    memory: readMeminfo(),
    disk,
    network: networkStats(),
    battery,
    processMemory: process.memoryUsage(),
    node: process.version,
    home: HOME,
    pid: process.pid,
    now: Date.now(),
  };
}

/**
 * Return raw lines and parsed process entries from ps.
 */
export async function processList() {
  const r = await command('ps', ['-A', '-o', 'pid,ppid,%cpu,%mem,stat,args'], 8000);
  const lines = r.output.split('\n').filter(Boolean).slice(0, 300);
  const parsed = [];
  for (let i = 1; i < lines.length; i++) {
    const match = lines[i].trim().match(/^(\d+)\s+(\d+)\s+([\d.]+)\s+([\d.]+)\s+(\S+)\s+(.*)$/);
    if (!match) continue;
    parsed.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      cpu: Number(match[3]),
      mem: Number(match[4]),
      stat: match[5],
      cmd: match[6],
    });
  }
  return { lines, items: parsed };
}

/**
 * Safely send a signal to a non-system process (never PID <= 1 or Nexus itself).
 */
export function killProcess(pidInput, signal = 'SIGTERM') {
  const pid = Number(pidInput);
  if (!Number.isInteger(pid) || pid <= 1) {
    throw new Error('Invalid PID');
  }
  if (pid === process.pid) {
    throw new Error('Refusing to terminate the Nexus server process');
  }
  if (!['SIGTERM', 'SIGKILL', 'SIGHUP'].includes(signal)) {
    throw new Error('Unsupported signal');
  }
  process.kill(pid, signal);
  return { ok: true, pid, signal };
}

export async function installedPackages() {
  const r = await command('pkg', ['list-installed'], 25000);
  return r.output;
}

export async function searchPackages(query) {
  if (typeof query !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9+._:-]{0,60}$/.test(query.trim())) {
    throw new Error('Invalid search query');
  }
  return command('pkg', ['search', query.trim()], 25000);
}

export async function services() {
  const dir = path.join(HOME, '.termux', 'service');
  try {
    const names = fs.readdirSync(dir);
    return await Promise.all(
      names.map(async (name) => {
        const svcDir = path.join(dir, name);
        const r = await command('sv', ['status', svcDir], 3000);
        const logFile = path.join(svcDir, 'log', 'main', 'current');
        let logTail = '';
        try {
          if (fs.existsSync(logFile)) {
            logTail = fs.readFileSync(logFile, 'utf8').slice(-4000);
          }
        } catch {}
        return {
          name,
          status: r.output.trim() || 'unknown',
          hasLog: Boolean(logTail),
          logTail,
        };
      })
    );
  } catch {
    return [];
  }
}
