import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);

/**
 * Load key=value pairs from a local .env file without overriding existing env vars.
 */
export function loadDotEnv(envPath = path.join(PROJECT_ROOT, '.env')) {
  if (!fs.existsSync(envPath)) return {};
  const loaded = {};
  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    loaded[key] = val;
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
  return loaded;
}

/**
 * Resolve an available Python 3 executable across Termux and standard Linux environments.
 */
export function resolvePythonBin() {
  if (process.env.PYTHON) return process.env.PYTHON;
  for (const candidate of ['python3', 'python']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore', timeout: 2000 });
      return candidate;
    } catch {
      // Try next candidate
    }
  }
  return 'python3';
}

/**
 * Return validated runtime configuration for the Nexus server.
 */
export function getConfig() {
  loadDotEnv();
  const rawHost = String(process.env.HOST || '127.0.0.1').trim();
  const allowNonLoopback = process.env.NEXUS_ALLOW_NON_LOOPBACK === '1';
  const isLoopback = LOOPBACK_HOSTS.has(rawHost);
  const host = isLoopback || allowNonLoopback ? rawHost : '127.0.0.1';

  const rawPort = Number(process.env.PORT || 8080);
  const port = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 8080;

  const rawMax = Number(process.env.MAX || 8 * 1024 * 1024);
  const maxBodyBytes =
    Number.isFinite(rawMax) && rawMax >= 65536 && rawMax <= 32 * 1024 * 1024
      ? Math.floor(rawMax)
      : 8 * 1024 * 1024;

  const rawUpload = Number(process.env.MAX_UPLOAD_BYTES || 512 * 1024 * 1024);
  const maxUploadBytes =
    Number.isFinite(rawUpload) && rawUpload >= 1024 * 1024 && rawUpload <= 2 * 1024 * 1024 * 1024
      ? Math.floor(rawUpload)
      : 512 * 1024 * 1024;

  const tlsCert = process.env.NEXUS_TLS_CERT ? String(process.env.NEXUS_TLS_CERT).trim() : '';
  const tlsKey = process.env.NEXUS_TLS_KEY ? String(process.env.NEXUS_TLS_KEY).trim() : '';

  return {
    projectRoot: PROJECT_ROOT,
    host,
    remoteMode: !LOOPBACK_HOSTS.has(host),
    allowNonLoopback,
    port,
    maxBodyBytes,
    maxUploadBytes,
    tlsCert,
    tlsKey,
    pythonBin: resolvePythonBin(),
  };
}
