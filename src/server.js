import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { createAuthManager } from './lib/auth.js';
import { getConfig } from './lib/env.js';
import * as archives from './modules/archives.js';
import * as backups from './modules/backups.js';
import * as files from './modules/files.js';
import * as git from './modules/git.js';
import * as media from './modules/media.js';
import * as plugins from './modules/plugins.js';
import * as projects from './modules/projects.js';
import { attachPty, killPtySession, listPtySessions, stopAllPty } from './modules/pty.js';
import * as runtimes from './modules/runtimes.js';
import * as scheduler from './modules/scheduler.js';
import * as snippets from './modules/snippets.js';
import * as sqlite from './modules/sqlite.js';
import { subscribeTask } from './modules/tasks.js';
import * as terminal from './modules/terminal.js';
import * as termuxApi from './modules/termuxApi.js';
import { constantTimeToken, getToken, HOME, rotateToken, safeName, safePath } from './security.js';
import {
  command,
  installedPackages,
  killProcess,
  listeningPorts,
  metrics,
  processList,
  searchPackages,
  services,
} from './system.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.resolve(ROOT, '../public');
const APP_VERSION = '4.1.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.ico': 'image/x-icon',
};

const CSP = [
  "default-src 'self'",
  "script-src 'self' https://cdn.jsdelivr.net 'unsafe-eval'",
  "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
  "font-src 'self' https://cdn.jsdelivr.net data:",
  "connect-src 'self' ws: wss: https://cdn.jsdelivr.net",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "frame-src 'self' http://127.0.0.1:* http://localhost:*",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

export function createNexusServer(overrides = {}) {
  const cfg = { ...getConfig(), ...overrides };
  projects.ensureProjects();
  const auth = createAuthManager();
  const buckets = new Map();
  const logs = [];
  const mediaTickets = new Map();

  const tlsEnabled = Boolean(
    cfg.tlsCert && cfg.tlsKey && fs.existsSync(cfg.tlsCert) && fs.existsSync(cfg.tlsKey)
  );

  function log(level, message) {
    logs.unshift({ time: Date.now(), level, message: String(message).slice(0, 500) });
    if (logs.length > 500) logs.pop();
  }

  function pruneTickets() {
    const now = Date.now();
    for (const [k, v] of mediaTickets) {
      if (v.expires < now) mediaTickets.delete(k);
    }
    if (mediaTickets.size > 2000) {
      const overflow = mediaTickets.size - 2000;
      let removed = 0;
      for (const k of mediaTickets.keys()) {
        mediaTickets.delete(k);
        if (++removed >= overflow) break;
      }
    }
  }

  function issueMediaTicket(filePath) {
    pruneTickets();
    const ticket = crypto.randomBytes(24).toString('base64url');
    mediaTickets.set(ticket, { path: filePath, expires: Date.now() + 300000 });
    return ticket;
  }

  function rateLimit(ip) {
    const now = Date.now();
    if (buckets.size > 100) {
      for (const [k, v] of buckets) {
        if (now - v.t > 60000) buckets.delete(k);
      }
    }
    const b = buckets.get(ip) || { n: 0, t: now };
    if (now - b.t > 60000) {
      b.n = 0;
      b.t = now;
    }
    b.n++;
    buckets.set(ip, b);
    return b.n <= 800;
  }

  function json(res, status, obj, extraHeaders = {}) {
    const bodyBuf = Buffer.from(JSON.stringify(obj));
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': bodyBuf.length,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      ...extraHeaders,
    });
    res.end(bodyBuf);
  }

  function readJsonBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on('data', (chunk) => {
        total += chunk.length;
        if (total > cfg.maxBodyBytes) {
          reject(new Error('Payload too large'));
          req.destroy();
        } else {
          chunks.push(chunk);
        }
      });
      req.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString() || '{}'));
        } catch {
          reject(new Error('Invalid JSON'));
        }
      });
      req.on('error', reject);
    });
  }

  function sendStaticFile(res, file) {
    fs.readFile(file, (err, buf) => {
      if (err) return json(res, 404, { error: 'Not found' });
      const ext = path.extname(file);
      const cacheControl = file.includes(`${path.sep}vendor${path.sep}`)
        ? 'public, max-age=86400'
        : 'no-store';
      res.writeHead(200, {
        'content-type': MIME[ext] || 'application/octet-stream',
        'content-length': buf.length,
        'cache-control': cacheControl,
        'x-content-type-options': 'nosniff',
        'content-security-policy': CSP,
      });
      res.end(buf);
    });
  }

  function streamAttachment(res, filePath, filename) {
    let st;
    try {
      st = fs.statSync(filePath);
    } catch {
      return json(res, 404, { error: 'File not found' });
    }
    if (!st.isFile()) return json(res, 404, { error: 'Not a file' });
    const safeDisp = path.basename(filename || filePath).replace(/["\\\r\n]/g, '_');
    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-length': st.size,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-disposition': `attachment; filename="${safeDisp}"`,
    });
    fs.createReadStream(filePath).on('error', () => res.destroy()).pipe(res);
  }

  function streamMedia(req, res, url) {
    const ticket = url.searchParams.get('ticket') || '';
    const entry = mediaTickets.get(ticket);
    if (!entry || entry.expires < Date.now()) {
      if (entry) mediaTickets.delete(ticket);
      return json(res, 401, { error: 'Media ticket expired' });
    }
    let st;
    try {
      st = fs.statSync(entry.path);
    } catch {
      return json(res, 404, { error: 'Media file not found' });
    }
    if (!st.isFile()) return json(res, 404, { error: 'Not a file' });
    const type = media.mimeFor(entry.path);
    if (!type) return json(res, 415, { error: 'Unsupported media type' });

    const headers = {
      'content-type': type,
      'accept-ranges': 'bytes',
      'cache-control': 'private, max-age=60',
      'x-content-type-options': 'nosniff',
      'content-disposition': `inline; filename="${path.basename(entry.path).replace(/["\\\r\n]/g, '_')}"`,
      'content-security-policy': "default-src 'none'; sandbox",
    };

    let start = 0;
    let end = Math.max(0, st.size - 1);
    let status = 200;
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!m || (!m[1] && !m[2])) return json(res, 416, { error: 'Invalid range' });
      if (!m[1]) {
        const suffix = Math.min(Number(m[2]), st.size);
        start = st.size - suffix;
      } else {
        start = Number(m[1]);
      }
      if (m[2] && m[1]) end = Math.min(Number(m[2]), st.size - 1);
      if (st.size === 0 || start >= st.size || start > end) {
        return json(res, 416, { error: 'Range not satisfiable' });
      }
      status = 206;
      headers['content-range'] = `bytes ${start}-${end}/${st.size}`;
    }

    headers['content-length'] = st.size === 0 ? 0 : Math.max(0, end - start + 1);
    res.writeHead(status, headers);
    if (req.method === 'HEAD' || st.size === 0) return res.end();
    fs.createReadStream(entry.path, { start, end }).on('error', () => res.destroy()).pipe(res);
  }

  function streamRuntimeLogs(req, res, url) {
    const id = url.searchParams.get('id') || '';
    let sub;
    try {
      sub = runtimes.subscribeRuntime(id, (event, payload) => {
        if (res.writableEnded) return;
        res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
      });
    } catch (err) {
      return json(res, 404, { error: err.message });
    }

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-content-type-options': 'nosniff',
    });

    res.write(
      `event: init\ndata: ${JSON.stringify({ meta: sub.meta, text: sub.initialOutput })}\n\n`
    );

    const keepAlive = setInterval(() => {
      if (!res.writableEnded) res.write(': ping\n\n');
    }, 20000);

    const cleanup = () => {
      clearInterval(keepAlive);
      sub.unsubscribe();
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
  }

  function streamTaskOutput(req, res, url) {
    const id = url.searchParams.get('id') || '';
    let sub;
    try {
      sub = subscribeTask(id, (event, payload) => {
        if (res.writableEnded) return;
        res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
      });
    } catch (err) {
      return json(res, 404, { error: err.message });
    }

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-content-type-options': 'nosniff',
    });

    res.write(`event: init\ndata: ${JSON.stringify(sub.task)}\n\n`);
    if (sub.task.done) {
      res.write(`event: done\ndata: ${JSON.stringify({ code: sub.task.code })}\n\n`);
    }

    const keepAlive = setInterval(() => {
      if (!res.writableEnded) res.write(': ping\n\n');
    }, 20000);

    const cleanup = () => {
      clearInterval(keepAlive);
      sub.unsubscribe();
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
  }

  function streamFileTail(req, res, url) {
    let targetPath;
    try {
      targetPath = safePath(url.searchParams.get('path') || '');
      const st = fs.statSync(targetPath);
      if (!st.isFile()) throw new Error('Target must be a file');
    } catch (err) {
      return json(res, 400, { error: err.message });
    }

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-content-type-options': 'nosniff',
    });

    let offset = 0;
    try {
      const st = fs.statSync(targetPath);
      const start = Math.max(0, st.size - 16384);
      const len = st.size - start;
      let initial = '';
      if (len > 0) {
        const fd = fs.openSync(targetPath, 'r');
        try {
          const buf = Buffer.alloc(len);
          fs.readSync(fd, buf, 0, len, start);
          initial = buf.toString('utf8');
        } finally {
          fs.closeSync(fd);
        }
      }
      offset = st.size;
      res.write(
        `event: init\ndata: ${JSON.stringify({ path: targetPath, size: st.size, text: initial })}\n\n`
      );
    } catch (err) {
      res.write(`event: error\ndata: ${JSON.stringify({ error: err.message })}\n\n`);
    }

    const readDelta = () => {
      if (res.writableEnded) return;
      try {
        const st = fs.statSync(targetPath);
        if (st.size < offset) {
          offset = 0;
          res.write(`event: reset\ndata: ${JSON.stringify({ size: st.size })}\n\n`);
        }
        if (st.size > offset) {
          const len = Math.min(st.size - offset, 65536);
          const fd = fs.openSync(targetPath, 'r');
          try {
            const buf = Buffer.alloc(len);
            fs.readSync(fd, buf, 0, len, offset);
            offset += len;
            res.write(`event: data\ndata: ${JSON.stringify({ text: buf.toString('utf8') })}\n\n`);
          } finally {
            fs.closeSync(fd);
          }
        }
      } catch {}
    };

    fs.watchFile(targetPath, { interval: 600 }, readDelta);
    const keepAlive = setInterval(() => {
      if (!res.writableEnded) res.write(': ping\n\n');
    }, 20000);

    const cleanup = () => {
      clearInterval(keepAlive);
      fs.unwatchFile(targetPath, readDelta);
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
  }

  async function handleApi(req, res, url) {
    const ip = req.socket.remoteAddress || 'local';

    if (url.pathname === '/api/health') {
      return json(res, 200, {
        ok: true,
        app: 'NEXUS ULTIMATE',
        version: APP_VERSION,
        uptime: Math.floor(process.uptime()),
        remoteMode: cfg.remoteMode,
        tls: tlsEnabled,
      });
    }

    if (url.pathname === '/api/media/stream' && ['GET', 'HEAD'].includes(req.method)) {
      return streamMedia(req, res, url);
    }

    if (req.headers.origin && req.headers.host) {
      let oh = '';
      try {
        oh = new URL(req.headers.origin).host;
      } catch {}
      if (oh !== req.headers.host) {
        return json(res, 403, { error: 'Cross-origin request blocked' });
      }
    }

    if (url.pathname === '/api/auth/login' && req.method === 'POST') {
      try {
        const d = await readJsonBody(req);
        const result = auth.loginWithToken(d.token || '', {
          ip,
          ua: req.headers['user-agent'] || '',
          secure: tlsEnabled || req.headers['x-forwarded-proto'] === 'https',
        });
        log('info', `Session login from ${ip}`);
        return json(
          res,
          200,
          { ok: true, expiresAt: result.session.expiresAt },
          { 'Set-Cookie': result.cookieHeader }
        );
      } catch (err) {
        log('error', `Login failed (${ip}): ${err.message}`);
        return json(res, err.status || 401, { error: err.message || 'Unauthorized' });
      }
    }

    if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
      const clearCookie = auth.logout(req);
      return json(res, 200, { ok: true }, { 'Set-Cookie': clearCookie });
    }

    const authResult = auth.verifyRequest(req);
    if (!authResult.ok) {
      return json(res, 401, { error: 'Unauthorized' });
    }

    try {
      const p = url.pathname;
      const m = req.method;

      if (m === 'GET') {
        if (p === '/api/auth/sessions') {
          return json(res, 200, {
            items: auth.listSessions(authResult.sessionId),
            remoteMode: cfg.remoteMode,
            host: cfg.host,
            port: cfg.port,
            tls: tlsEnabled,
            via: authResult.via,
          });
        }
        if (p === '/api/metrics') return json(res, 200, await metrics());
        if (p === '/api/processes') return json(res, 200, await processList());
        if (p === '/api/ports') return json(res, 200, { items: listeningPorts() });
        if (p === '/api/packages') return json(res, 200, { output: await installedPackages() });
        if (p === '/api/packages/search') {
          return json(res, 200, await searchPackages(url.searchParams.get('q') || ''));
        }
        if (p === '/api/services') return json(res, 200, { items: await services() });
        if (p === '/api/files') {
          return json(res, 200, files.listFiles(url.searchParams.get('path') || '~'));
        }
        if (p === '/api/files/tail') return streamFileTail(req, res, url);
        if (p === '/api/read') {
          return json(res, 200, files.readFile(url.searchParams.get('path') || ''));
        }
        if (p === '/api/search') {
          return json(
            res,
            200,
            files.searchFiles(
              url.searchParams.get('path') || '~',
              url.searchParams.get('q') || '',
              url.searchParams.get('mode') || 'name'
            )
          );
        }
        if (p === '/api/download') {
          const info = files.downloadPath(url.searchParams.get('path') || '');
          return streamAttachment(res, info.path, info.name);
        }
        if (p === '/api/projects') {
          return json(res, 200, {
            items: projects.listProjects(),
            root: path.join(HOME, 'projects'),
          });
        }
        if (p === '/api/project/env') {
          return json(res, 200, projects.readProjectEnv(url.searchParams.get('path') || ''));
        }
        if (p === '/api/git/ssh-key') return json(res, 200, git.getSshKeyStatus());
        if (p === '/api/runtimes') return json(res, 200, { items: runtimes.listRuntimes() });
        if (p === '/api/runtimes/stream') return streamRuntimeLogs(req, res, url);
        if (p === '/api/tasks/stream') return streamTaskOutput(req, res, url);
        if (p === '/api/pty/sessions') return json(res, 200, { items: listPtySessions() });
        if (p === '/api/jobs') return json(res, 200, { items: scheduler.listJobs() });
        if (p === '/api/archives') return json(res, 200, { items: archives.listArchives() });
        if (p === '/api/archive/download') {
          const filePath = archives.archiveFilePath(url.searchParams.get('name') || '');
          return streamAttachment(res, filePath, path.basename(filePath));
        }
        if (p === '/api/backups') return json(res, 200, { items: backups.listBackups() });
        if (p === '/api/backup/download') {
          const filePath = backups.backupFilePath(url.searchParams.get('name') || '');
          return streamAttachment(res, filePath, path.basename(filePath));
        }
        if (p === '/api/plugins') return json(res, 200, { items: plugins.listPlugins() });
        if (p === '/api/diagnostics') {
          return json(res, 200, { tasks: terminal.DIAGNOSTIC_TASKS });
        }
        if (p === '/api/snippets') return json(res, 200, { items: snippets.listSnippets() });
        if (p === '/api/termux/status') return json(res, 200, termuxApi.getTermuxApiStatus());
        if (p === '/api/termux/clipboard') return json(res, 200, await termuxApi.getClipboard());
        if (p === '/api/logs') return json(res, 200, { items: logs });
        if (p === '/api/media/list') {
          const result = media.listMedia(url.searchParams.get('path') || '~/storage/shared');
          for (const item of result.items) {
            if (item.type === 'image' && !item.dir) {
              const t = issueMediaTicket(media.resolveMedia(item.path));
              item.thumbnail = '/api/media/stream?ticket=' + t;
            }
          }
          return json(res, 200, result);
        }
        return json(res, 404, { error: 'Not found' });
      }

      if (m === 'POST') {
        if (p === '/api/upload/raw') {
          const dir = url.searchParams.get('dir') || '~';
          const name = url.searchParams.get('name') || '';
          const overwrite = url.searchParams.get('overwrite') === '1';
          const result = await files.streamUpload(req, dir, name, {
            overwrite,
            maxBytes: cfg.maxUploadBytes,
          });
          log('info', `POST /api/upload/raw (${result.name}, ${result.size} bytes)`);
          return json(res, 200, result);
        }

        const d = await readJsonBody(req);
        let r;

        if (p === '/api/auth/revoke') {
          if (d.all) r = { ok: true, revoked: auth.revokeAllSessions() };
          else if (d.id) r = { ok: auth.revokeSession(String(d.id)) };
          else throw new Error('Specify session id or all: true');
        } else if (p === '/api/auth/rotate-token') {
          const newToken = rotateToken();
          let revoked = 0;
          if (d.revokeSessions !== false) {
            revoked = auth.revokeAllSessions();
          }
          log('info', `Access token rotated by ${ip}`);
          r = { ok: true, token: newToken, revokedSessions: revoked };
        } else if (p === '/api/pty/kill') {
          r = killPtySession(String(d.id || ''));
        } else if (p === '/api/sqlite/inspect') {
          r = await sqlite.inspectSqlite(d.path);
        } else if (p === '/api/sqlite/query') {
          r = await sqlite.querySqlite(d.path, d.sql);
        } else if (p === '/api/media/ticket') {
          const file = media.resolveMedia(d.path);
          const t = issueMediaTicket(file);
          r = { url: '/api/media/stream?ticket=' + t, expiresIn: 300 };
        } else if (p === '/api/media/info') {
          r = await media.mediaInfo(d.path);
        } else if (p === '/api/write') {
          r = files.writeFile(d.path, d.text);
        } else if (p === '/api/mkdir') {
          r = files.makeDirectory(d.path);
        } else if (p === '/api/delete') {
          r = files.removePath(d.path);
        } else if (p === '/api/rename') {
          r = files.renamePath(d.from, d.to);
        } else if (p === '/api/copy') {
          r = files.copyPath(d.from, d.to);
        } else if (p === '/api/upload') {
          r = files.saveUpload(d.dir, d.name, d.data, Boolean(d.overwrite));
        } else if (p === '/api/files/batch') {
          r = await files.batchFiles(d.action, d.paths, d);
        } else if (p === '/api/package') {
          if (typeof d.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9+._:-]{0,119}$/.test(d.name)) {
            throw new Error('Invalid package identifier');
          }
          if (!['install', 'uninstall', 'show'].includes(d.action)) {
            throw new Error('Invalid package action');
          }
          r = await command(
            'pkg',
            [d.action, ...(d.action === 'install' ? ['-y'] : []), d.name],
            180000
          );
        } else if (p === '/api/process/kill') {
          r = killProcess(d.pid, d.signal || 'SIGTERM');
        } else if (p === '/api/command') {
          r = await terminal.runDiagnostic(d.task);
        } else if (p === '/api/service') {
          const n = safeName(d.name);
          if (!['start', 'stop', 'restart'].includes(d.action)) {
            throw new Error('Invalid service action');
          }
          const dir = path.join(HOME, '.termux', 'service', n);
          if (!fs.existsSync(dir)) throw new Error('Service is not registered');
          r = await command('sv', [d.action, dir], 15000);
        } else if (p === '/api/project/create') {
          r = projects.createProject(d.name, d.template || 'basic');
        } else if (p === '/api/project/clone') {
          r = await projects.cloneProject(d.url, d.name);
        } else if (p === '/api/project/clone-stream') {
          r = projects.startCloneTask(d.url, d.name);
        } else if (p === '/api/project/env') {
          r = projects.writeProjectEnv(d.path, d.entries);
        } else if (p === '/api/project/task') {
          r = projects.runProjectDevTask(d.path, d.mode, d);
        } else if (p === '/api/project/delete') {
          if (runtimes.isProjectRunning(d.path || d.name)) {
            throw new Error('Stop the running project before deleting it');
          }
          r = projects.deleteProject(d.path);
        } else if (p === '/api/git') {
          r = await git.action(d.path, d.action, d);
        } else if (p === '/api/git/stream') {
          r = git.startGitStreamTask(d.path, d.action);
        } else if (p === '/api/git/ssh-key') {
          r = await git.generateSshKey(d.comment);
        } else if (p === '/api/project/run') {
          r = runtimes.startProject(d.path, d.profile, { port: d.port, script: d.script });
        } else if (p === '/api/project/stop') {
          r = runtimes.stopProject(d.id);
        } else if (p === '/api/archive/create') {
          r = await archives.createArchive(d.path, d.label, d.format);
        } else if (p === '/api/archive/inspect') {
          r = await archives.inspectArchive(d.name);
        } else if (p === '/api/archive/extract') {
          r = await archives.extractArchive(d.name, d.destination);
        } else if (p === '/api/archive/delete') {
          r = archives.deleteArchive(d.name);
        } else if (p === '/api/job/add') {
          r = scheduler.addJob(d);
        } else if (p === '/api/job/delete') {
          r = scheduler.removeJob(d.id);
        } else if (p === '/api/job/toggle') {
          r = scheduler.toggleJob(d.id, d.enabled);
        } else if (p === '/api/job/run') {
          r = await scheduler.runJob(d.id);
        } else if (p === '/api/backup/create') {
          r = await backups.createBackup(d.label || 'manual');
        } else if (p === '/api/backup/restore') {
          r = await backups.restoreBackup(d.name);
        } else if (p === '/api/backup/delete') {
          r = backups.deleteBackup(d.name);
        } else if (p === '/api/plugin/toggle') {
          r = plugins.setPlugin(d.id, d.enabled, d.granted || []);
        } else if (p === '/api/plugin/run') {
          r = await plugins.runPlugin(d.id, d.action);
        } else if (p === '/api/snippets') {
          r = snippets.addSnippet(d);
        } else if (p === '/api/snippets/delete') {
          r = snippets.deleteSnippet(d.id);
        } else if (p === '/api/termux/wakelock') {
          r = await termuxApi.setWakeLock(Boolean(d.enable));
        } else if (p === '/api/termux/clipboard') {
          r = await termuxApi.setClipboard(d.text);
        } else if (p === '/api/termux/settings') {
          r = termuxApi.updateSettings(d);
        } else if (p === '/api/logs/clear') {
          logs.length = 0;
          r = { ok: true };
        } else {
          return json(res, 404, { error: 'Not found' });
        }

        log('info', `${m} ${p}`);
        return json(res, 200, r ?? { ok: true });
      }

      return json(res, 404, { error: 'Not found' });
    } catch (err) {
      log('error', `${req.method} ${url.pathname}: ${err.message}`);
      return json(res, err.status || 400, { error: err.message || 'Bad request' });
    }
  }

  const requestHandler = (req, res) => {
    const ip = req.socket.remoteAddress || 'local';
    if (!rateLimit(ip)) return json(res, 429, { error: 'Rate limit exceeded' });

    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) {
      return handleApi(req, res, url);
    }
    if (req.method !== 'GET') {
      return json(res, 405, { error: 'Method not allowed' });
    }

    let rel;
    try {
      rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
    } catch {
      return json(res, 400, { error: 'Bad path' });
    }

    const file = path.resolve(PUBLIC, rel);
    if (!file.startsWith(PUBLIC + path.sep) && file !== PUBLIC) {
      return json(res, 403, { error: 'Forbidden' });
    }
    return sendStaticFile(res, file);
  };

  const server = tlsEnabled
    ? https.createServer(
        {
          cert: fs.readFileSync(cfg.tlsCert),
          key: fs.readFileSync(cfg.tlsKey),
        },
        requestHandler
      )
    : http.createServer(requestHandler);

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 65536,
    perMessageDeflate: false,
  });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://localhost');
    const origin = req.headers.origin;
    let validOrigin = false;
    try {
      validOrigin = !origin || new URL(origin).host === req.headers.host;
    } catch {}
    const ip = req.socket.remoteAddress || '';
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip);
    const cookieAuthed = auth.verifyRequest(req).ok;

    if (
      url.pathname !== '/ws/terminal' ||
      !validOrigin ||
      (!local && !cfg.remoteMode) ||
      wss.clients.size >= 6
    ) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req, cookieAuthed));
  });

  wss.on('connection', (ws, req, cookieAuthed) => {
    let pty = null;
    let authed = false;
    let closed = false;

    const authTimer = setTimeout(() => ws.close(4001, 'Authentication timeout'), 5000);
    const detachOnly = () => {
      if (closed) return;
      closed = true;
      clearTimeout(authTimer);
      if (pty) {
        pty.detach();
        pty = null;
      }
    };

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        ws.close(1003, 'Invalid message');
        return;
      }

      if (!authed) {
        const tokenValid = constantTimeToken(msg.token || '');
        if (msg.type !== 'auth' || (!tokenValid && !cookieAuthed)) {
          ws.close(4003, 'Unauthorized');
          return;
        }
        authed = true;
        clearTimeout(authTimer);

        try {
          pty = attachPty({
            sessionId: msg.sessionId ? String(msg.sessionId) : undefined,
            cwd: msg.cwd,
            onData: (data) => {
              if (ws.readyState === 1) {
                ws.send(JSON.stringify({ type: 'data', data: data.toString('base64') }));
              }
            },
            onExit: (code, error) => {
              if (ws.readyState === 1) {
                ws.send(JSON.stringify({ type: 'exit', code, error: error || '' }));
              }
              detachOnly();
              ws.close();
            },
          });
        } catch (err) {
          ws.send(JSON.stringify({ type: 'error', error: err.message }));
          ws.close(4009, err.message);
          return;
        }

        ws.send(
          JSON.stringify({
            type: 'ready',
            sessionId: pty.sessionId,
            cwd: pty.cwd,
            reattached: pty.reattached,
          })
        );
        if (pty.scrollback && pty.scrollback.length > 0) {
          ws.send(JSON.stringify({ type: 'data', data: pty.scrollback.toString('base64') }));
        }
        log('info', `WS /ws/terminal ${pty.reattached ? 'reattached' : 'started'} (${pty.sessionId.slice(0, 8)})`);
        return;
      }

      if (!pty) return;
      if (msg.type === 'input' && typeof msg.data === 'string' && msg.data.length < 50000) {
        pty.write(Buffer.from(msg.data, 'base64'));
      } else if (msg.type === 'resize') {
        pty.resize(msg.cols, msg.rows);
      } else if (msg.type === 'kill') {
        pty.kill();
        detachOnly();
        ws.close();
      } else if (msg.type === 'close') {
        // Keep backward compatibility: explicit close kills if requested, detach just detaches.
        pty.kill();
        detachOnly();
        ws.close();
      } else if (msg.type === 'detach') {
        detachOnly();
        ws.close();
      }
    });

    ws.on('close', detachOnly);
    ws.on('error', detachOnly);
  });

  return { server, wss, cfg, auth, log, tlsEnabled };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { server, wss, cfg, log, tlsEnabled } = createNexusServer();
  scheduler.startScheduler();

  let shuttingDown = false;
  function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const client of wss.clients) {
      try {
        client.close(1001, 'Server shutting down');
      } catch {}
    }
    stopAllPty();
    runtimes.stopAllRuntimes();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  }

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  server.listen(cfg.port, cfg.host, () => {
    const proto = tlsEnabled ? 'https' : 'http';
    console.log(
      `\n NEXUS ULTIMATE ${APP_VERSION} → ${proto}://${cfg.host}:${cfg.port}\n Access token → ${getToken()}\n Mode: ${cfg.remoteMode ? 'REMOTE BIND (ensure TLS/Tailscale/firewall)' : 'Local-only'} · Persistent PTY sessions: max 3.\n`
    );
    log('info', `NEXUS ULTIMATE ${APP_VERSION} started on ${proto}://${cfg.host}:${cfg.port}`);
  });
}
