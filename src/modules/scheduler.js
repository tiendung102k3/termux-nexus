import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readStore, writeStore } from '../lib/store.js';
import { HOME, safeName } from '../security.js';
import { command } from '../system.js';
import { createBackup } from './backups.js';
import { getTermuxApiStatus, sendNotification } from './termuxApi.js';

const TASKS = new Set(['pkg-update', 'disk-report', 'home-usage', 'backup-create', 'git-fetch-all']);
let jobs = readStore('jobs.json', []);
const busy = new Set();
let timer = null;

export function listJobs() {
  return jobs;
}

export function addJob(data) {
  const name = safeName(data.name || 'task');
  const task = String(data.task || '');
  if (!TASKS.has(task)) {
    throw new Error(`Unsupported scheduled task. Allowed: ${[...TASKS].join(', ')}`);
  }
  const everyMinutes = Math.max(15, Math.min(10080, Number(data.everyMinutes) || 60));
  const now = Date.now();
  const job = {
    id: crypto.randomUUID(),
    name,
    task,
    everyMinutes,
    enabled: true,
    lastRun: null,
    nextRun: now + everyMinutes * 60000,
    lastOk: null,
    lastResult: null,
    createdAt: now,
  };
  jobs.push(job);
  writeStore('jobs.json', jobs);
  return job;
}

export function removeJob(id) {
  const before = jobs.length;
  jobs = jobs.filter((j) => j.id !== id);
  if (jobs.length === before) throw new Error('Job not found');
  writeStore('jobs.json', jobs);
  return { ok: true };
}

export function toggleJob(id, enabled) {
  const job = jobs.find((x) => x.id === id);
  if (!job) throw new Error('Job not found');
  job.enabled = Boolean(enabled);
  if (job.enabled && (!job.nextRun || job.nextRun < Date.now())) {
    job.nextRun = Date.now() + job.everyMinutes * 60000;
  }
  writeStore('jobs.json', jobs);
  return job;
}

async function fetchAllProjectRepos() {
  const root = path.join(HOME, 'projects');
  if (!fs.existsSync(root)) return { ok: true, output: 'No ~/projects directory found.' };
  const lines = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const repoDir = path.join(root, entry.name);
    if (!fs.existsSync(path.join(repoDir, '.git'))) continue;
    const r = await command('git', ['-C', repoDir, 'fetch', '--prune'], 45000);
    lines.push(`[${entry.name}] ${r.ok ? 'fetched' : 'error'}: ${(r.output || 'ok').trim()}`);
  }
  return { ok: true, output: lines.length ? lines.join('\n') : 'No Git repositories found.' };
}

export async function runJob(id) {
  const job = jobs.find((x) => x.id === id);
  if (!job) throw new Error('Job not found');

  let result;
  try {
    if (job.task === 'pkg-update') {
      result = await command('pkg', ['update'], 180000);
    } else if (job.task === 'disk-report') {
      result = await command('df', ['-h', HOME], 10000);
    } else if (job.task === 'home-usage') {
      result = await command('du', ['-sh', HOME], 30000);
    } else if (job.task === 'backup-create') {
      const b = await createBackup('scheduled');
      result = { ok: true, output: `Created backup ${b.name} (${b.size} bytes)` };
    } else if (job.task === 'git-fetch-all') {
      result = await fetchAllProjectRepos();
    } else {
      result = { ok: false, output: 'Unknown task' };
    }
  } catch (err) {
    result = { ok: false, output: err.message || 'Task error' };
  }

  job.lastRun = Date.now();
  job.nextRun = job.lastRun + job.everyMinutes * 60000;
  job.lastOk = Boolean(result.ok);
  job.lastResult = String(result.output || '').slice(-2000);
  writeStore('jobs.json', jobs);

  const apiStatus = getTermuxApiStatus();
  if (apiStatus.prefs?.notifyOnJob) {
    sendNotification(
      `Nexus Job: ${job.name}`,
      `${job.task} ${job.lastOk ? 'succeeded' : 'failed'}`,
      `nexus-job-${job.id}`
    ).catch(() => {});
  }
  return { ...result, job };
}

export function startScheduler() {
  if (timer) return;
  // Backfill nextRun for legacy jobs created before nextRun initialization fix.
  let migrated = false;
  for (const job of jobs) {
    if (job.enabled && !job.nextRun) {
      job.nextRun = Date.now() + (job.everyMinutes || 60) * 60000;
      migrated = true;
    }
  }
  if (migrated) writeStore('jobs.json', jobs);

  timer = setInterval(async () => {
    const now = Date.now();
    for (const job of jobs) {
      if (job.enabled && job.nextRun && job.nextRun <= now && !busy.has(job.id)) {
        busy.add(job.id);
        try {
          await runJob(job.id);
        } catch {
          // Recorded in job.lastResult
        } finally {
          busy.delete(job.id);
        }
      }
    }
  }, 15000);
  timer.unref?.();
}
