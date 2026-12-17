import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
import { resolvePythonBin } from '../src/lib/env.js';
import { HOME, TOKEN, TOKEN_FILE } from '../src/security.js';
import { createNexusServer } from '../src/server.js';

async function withServer(fn) {
  const { server, wss } = createNexusServer({ host: '127.0.0.1', port: 0 });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn({ baseUrl, port });
  } finally {
    for (const c of wss.clients) {
      try {
        c.close();
      } catch {}
    }
    await new Promise((resolve) => server.close(resolve));
  }
}

test('HTTP API health, auth, metrics, ports, raw upload, and batch file lifecycle', async () => {
  await withServer(async ({ baseUrl }) => {
    const health = await fetch(`${baseUrl}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.version, '4.1.1');

    const unauth = await fetch(`${baseUrl}/api/metrics`);
    assert.equal(unauth.status, 401);

    const headers = {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
    };

    const metrics = await fetch(`${baseUrl}/api/metrics`, { headers }).then((r) => r.json());
    assert.equal(typeof metrics.cpus, 'number');
    assert.ok(metrics.cpus >= 1);
    assert.ok(metrics.memory && typeof metrics.memory.total === 'number');

    const ports = await fetch(`${baseUrl}/api/ports`, { headers }).then((r) => r.json());
    assert.ok(Array.isArray(ports.items));

    const testDir = path.join(HOME, `.nexus-it-${process.pid}`);
    const moveDir = path.join(testDir, 'moved');
    try {
      await fetch(`${baseUrl}/api/mkdir`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ path: moveDir }),
      }).then((r) => assert.equal(r.status, 200));

      // Ensure ~/projects directory is auto-created and listable for Code Studio Explorer
      const projFiles = await fetch(`${baseUrl}/api/files?path=${encodeURIComponent('~/projects')}`, {
        headers,
      }).then((r) => r.json());
      assert.ok(Array.isArray(projFiles.items));

      // Verify Monaco vendor assets are served cleanly when present
      const loaderCheck = await fetch(`${baseUrl}/vendor/monaco/vs/loader.js`);
      assert.equal(loaderCheck.status, 200);
      assert.match(loaderCheck.headers.get('content-type') || '', /javascript/);

      // Raw binary stream upload
      const rawBody = Buffer.from('nexus-raw-stream-payload');
      const up = await fetch(
        `${baseUrl}/api/upload/raw?dir=${encodeURIComponent(testDir)}&name=raw.bin`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${TOKEN}` },
          body: rawBody,
        }
      ).then((r) => r.json());
      assert.equal(up.ok, true);
      assert.equal(up.size, rawBody.length);

      const fileA = path.join(testDir, 'hello.txt');
      await fetch(`${baseUrl}/api/write`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ path: fileA, text: 'nexus-search-needle' }),
      }).then((r) => assert.equal(r.status, 200));

      const search = await fetch(
        `${baseUrl}/api/search?path=${encodeURIComponent(testDir)}&q=needle&mode=content`,
        { headers }
      ).then((r) => r.json());
      assert.equal(search.matches.length, 1);
      assert.equal(search.matches[0].line, 1);

      const dl = await fetch(`${baseUrl}/api/download?path=${encodeURIComponent(fileA)}`, { headers });
      assert.equal(dl.status, 200);
      assert.equal(await dl.text(), 'nexus-search-needle');

      // Batch move + batch delete
      const batchMove = await fetch(`${baseUrl}/api/files/batch`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'move', paths: [fileA, up.path], destination: moveDir }),
      }).then((r) => r.json());
      assert.equal(batchMove.ok, true);
      assert.equal(batchMove.count, 2);
      assert.equal(fs.existsSync(path.join(moveDir, 'raw.bin')), true);

      const batchDel = await fetch(`${baseUrl}/api/files/batch`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'delete', paths: batchMove.targets }),
      }).then((r) => r.json());
      assert.equal(batchDel.ok, true);
    } finally {
      fs.rmSync(testDir, { recursive: true, force: true });
    }
  });
});

test('Session cookie login, brute-force lockout, and revoke work properly', async () => {
  await withServer(async ({ baseUrl }) => {
    for (let i = 0; i < 5; i++) {
      const bad = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'bad-token' }),
      });
      assert.equal(bad.status, i < 4 ? 401 : 429);
    }

    // Locked out even with correct token until cooldown expires
    const locked = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: TOKEN }),
    });
    assert.equal(locked.status, 429);
  });

  // Fresh server instance for valid login flow
  await withServer(async ({ baseUrl }) => {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: TOKEN }),
    });
    assert.equal(loginRes.status, 200);
    const setCookie = loginRes.headers.get('set-cookie');
    assert.ok(setCookie && setCookie.includes('nexus_sid='));
    assert.ok(setCookie.includes('HttpOnly'));
    const cookiePair = setCookie.split(';')[0];

    const sessions = await fetch(`${baseUrl}/api/auth/sessions`, {
      headers: { Cookie: cookiePair },
    }).then((r) => r.json());
    assert.equal(sessions.items.length, 1);
    assert.equal(sessions.via, 'cookie');

    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookiePair },
    });
    assert.equal(logoutRes.status, 200);

    const afterLogout = await fetch(`${baseUrl}/api/auth/sessions`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(afterLogout.status, 401);
  });
});

test('Snippets CRUD and optional Termux:API endpoints behave gracefully', async () => {
  await withServer(async ({ baseUrl }) => {
    const headers = {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
    };

    const list1 = await fetch(`${baseUrl}/api/snippets`, { headers }).then((r) => r.json());
    assert.ok(Array.isArray(list1.items) && list1.items.length >= 1);

    const created = await fetch(`${baseUrl}/api/snippets`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Test Snip', command: 'echo hi', autoRun: true }),
    }).then((r) => r.json());
    assert.ok(created.id);

    const deleted = await fetch(`${baseUrl}/api/snippets/delete`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ id: created.id }),
    }).then((r) => r.json());
    assert.equal(deleted.ok, true);

    const tApi = await fetch(`${baseUrl}/api/termux/status`, { headers }).then((r) => r.json());
    assert.equal(typeof tApi.available, 'boolean');
    assert.ok(tApi.tools && typeof tApi.tools === 'object');
  });
});

test('Project runtime SSE stream emits init and live stdout data', async () => {
  await withServer(async ({ baseUrl }) => {
    const headers = {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
    };
    const projName = `nexus-sse-it-${process.pid}`;
    const projDir = path.join(HOME, 'projects', projName);

    try {
      await fetch(`${baseUrl}/api/project/create`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: projName, template: 'node' }),
      }).then((r) => assert.equal(r.status, 200));

      const started = await fetch(`${baseUrl}/api/project/run`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ path: projDir, profile: 'node' }),
      }).then((r) => r.json());
      assert.ok(started.pid);
      assert.ok(started.port >= 3000);

      // Read first SSE chunk containing init or data
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const sseRes = await fetch(
        `${baseUrl}/api/runtimes/stream?id=${encodeURIComponent(projName)}`,
        { headers: { Authorization: `Bearer ${TOKEN}` }, signal: controller.signal }
      );
      assert.equal(sseRes.status, 200);
      const reader = sseRes.body.getReader();
      let collected = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        collected += new TextDecoder().decode(value);
        if (collected.includes('event: init') && collected.includes('Listening on')) break;
      }
      clearTimeout(timer);
      controller.abort();
      assert.ok(collected.includes('event: init'));

      await fetch(`${baseUrl}/api/project/stop`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ id: projName }),
      }).then((r) => assert.equal(r.status, 200));
    } finally {
      await new Promise((r) => setTimeout(r, 300));
      fs.rmSync(projDir, { recursive: true, force: true });
    }
  });
});

test('Scheduler job initializes nextRun and executes safely', async () => {
  await withServer(async ({ baseUrl }) => {
    const headers = {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
    };
    const added = await fetch(`${baseUrl}/api/job/add`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'test-disk', task: 'disk-report', everyMinutes: 30 }),
    }).then((r) => r.json());

    assert.ok(added.id);
    assert.ok(added.nextRun > Date.now());

    const ran = await fetch(`${baseUrl}/api/job/run`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ id: added.id }),
    }).then((r) => r.json());
    assert.equal(ran.ok, true);

    const removed = await fetch(`${baseUrl}/api/job/delete`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ id: added.id }),
    }).then((r) => r.json());
    assert.equal(removed.ok, true);
  });
});

test('WebSocket PTY rejects invalid token and echoes command on valid auth', async () => {
  await withServer(async ({ port }) => {
    const badCode = await new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/terminal`);
      ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token: 'wrong-token' })));
      ws.on('close', (code) => resolve(code));
    });
    assert.equal(badCode, 4003);

    const output = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/terminal`);
      let acc = '';
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error('PTY timeout; received: ' + acc));
      }, 6000);

      ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token: TOKEN })));
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'ready') {
          ws.send(
            JSON.stringify({
              type: 'input',
              data: Buffer.from('echo NEXUS_PTY_VERIFIED\n').toString('base64'),
            })
          );
        } else if (msg.type === 'data') {
          acc += Buffer.from(msg.data, 'base64').toString('utf8');
          if (acc.includes('NEXUS_PTY_VERIFIED')) {
            clearTimeout(timer);
            ws.send(JSON.stringify({ type: 'close' }));
            ws.close();
            resolve(acc);
          }
        }
      });
      ws.on('error', reject);
    });

    assert.ok(output.includes('NEXUS_PTY_VERIFIED'));
  });
});

test('Persistent PTY survives detach, replays scrollback on reattach, and kills cleanly', async () => {
  await withServer(async ({ baseUrl, port }) => {
    const headers = { Authorization: `Bearer ${TOKEN}` };

    // 1. Connect, run command, then detach (closing WS without killing PTY)
    const sessionId = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/terminal`);
      let sid = '';
      let acc = '';
      const timer = setTimeout(() => reject(new Error('PTY attach timeout')), 6000);

      ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token: TOKEN })));
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'ready') {
          sid = msg.sessionId;
          ws.send(
            JSON.stringify({
              type: 'input',
              data: Buffer.from('echo PERSIST_MARKER_41\n').toString('base64'),
            })
          );
        } else if (msg.type === 'data') {
          acc += Buffer.from(msg.data, 'base64').toString('utf8');
          if (acc.includes('PERSIST_MARKER_41')) {
            clearTimeout(timer);
            ws.send(JSON.stringify({ type: 'detach' }));
            ws.close();
            resolve(sid);
          }
        }
      });
      ws.on('error', reject);
    });

    const listRes = await fetch(`${baseUrl}/api/pty/sessions`, { headers }).then((r) => r.json());
    assert.ok(listRes.items.some((s) => s.id === sessionId));

    // 2. Reattach to the same sessionId and verify scrollback replay
    const reattachResult = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/terminal`);
      let reattached = false;
      let acc = '';
      const timer = setTimeout(() => reject(new Error('PTY reattach timeout')), 6000);

      ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token: TOKEN, sessionId })));
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'ready') {
          reattached = Boolean(msg.reattached);
        } else if (msg.type === 'data') {
          acc += Buffer.from(msg.data, 'base64').toString('utf8');
          if (reattached && acc.includes('PERSIST_MARKER_41')) {
            clearTimeout(timer);
            ws.send(JSON.stringify({ type: 'kill' }));
            ws.close();
            resolve({ reattached, acc });
          }
        }
      });
      ws.on('error', reject);
    });

    assert.equal(reattachResult.reattached, true);
    assert.ok(reattachResult.acc.includes('PERSIST_MARKER_41'));
  });
});

test('SQLite inspector reads tables/SELECT and blocks write queries', async () => {
  await withServer(async ({ baseUrl }) => {
    const headers = {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
    };
    const dbDir = path.join(HOME, `.nexus-sql-it-${process.pid}`);
    const dbPath = path.join(dbDir, 'sample.db');
    fs.mkdirSync(dbDir, { recursive: true });
    try {
      const py = spawnSync(
        resolvePythonBin(),
        [
          '-c',
          'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT)"); c.execute("INSERT INTO items (name) VALUES (?)", ("alpha",)); c.commit(); c.close()',
          dbPath,
        ],
        { encoding: 'utf8' }
      );
      assert.equal(py.status, 0, py.stderr);

      const inspected = await fetch(`${baseUrl}/api/sqlite/inspect`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ path: dbPath }),
      }).then((r) => r.json());
      assert.equal(inspected.ok, true);
      assert.equal(inspected.tables[0].name, 'items');
      assert.equal(inspected.tables[0].rows, 1);

      const qOk = await fetch(`${baseUrl}/api/sqlite/query`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ path: dbPath, sql: 'SELECT id, name FROM items' }),
      }).then((r) => r.json());
      assert.equal(qOk.ok, true);
      assert.deepEqual(qOk.rows, [[1, 'alpha']]);

      const qBad = await fetch(`${baseUrl}/api/sqlite/query`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ path: dbPath, sql: 'DROP TABLE items' }),
      });
      assert.equal(qBad.status, 400);
    } finally {
      fs.rmSync(dbDir, { recursive: true, force: true });
    }
  });
});

test('Project .env editor and live log tail SSE stream work end-to-end', async () => {
  await withServer(async ({ baseUrl }) => {
    const headers = {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
    };
    const projName = `nexus-env-it-${process.pid}`;
    const projDir = path.join(HOME, 'projects', projName);

    try {
      await fetch(`${baseUrl}/api/project/create`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: projName, template: 'basic' }),
      }).then((r) => assert.equal(r.status, 200));

      await fetch(`${baseUrl}/api/project/env`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          path: projDir,
          entries: [{ key: 'APP_ENV', value: 'production' }],
        }),
      }).then((r) => assert.equal(r.status, 200));

      const readEnv = await fetch(
        `${baseUrl}/api/project/env?path=${encodeURIComponent(projDir)}`,
        { headers: { Authorization: `Bearer ${TOKEN}` } }
      ).then((r) => r.json());
      assert.deepEqual(readEnv.entries, [{ key: 'APP_ENV', value: 'production' }]);

      const logFile = path.join(projDir, 'app.log');
      fs.writeFileSync(logFile, 'boot-line-1\n');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      const tailRes = await fetch(
        `${baseUrl}/api/files/tail?path=${encodeURIComponent(logFile)}`,
        { headers: { Authorization: `Bearer ${TOKEN}` }, signal: controller.signal }
      );
      assert.equal(tailRes.status, 200);
      const reader = tailRes.body.getReader();
      const first = await reader.read();
      clearTimeout(timer);
      controller.abort();
      const text = new TextDecoder().decode(first.value);
      assert.ok(text.includes('boot-line-1'));
    } finally {
      fs.rmSync(projDir, { recursive: true, force: true });
    }
  });
});

test('Token rotation updates token on disk and invalidates old token', async () => {
  const originalDiskToken = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  try {
    await withServer(async ({ baseUrl }) => {
      const rot = await fetch(`${baseUrl}/api/auth/rotate-token`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${originalDiskToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ revokeSessions: true }),
      }).then((r) => r.json());

      assert.equal(rot.ok, true);
      assert.ok(rot.token && rot.token !== originalDiskToken);

      const oldRes = await fetch(`${baseUrl}/api/metrics`, {
        headers: { Authorization: `Bearer ${originalDiskToken}` },
      });
      assert.equal(oldRes.status, 401);

      const newRes = await fetch(`${baseUrl}/api/metrics`, {
        headers: { Authorization: `Bearer ${rot.token}` },
      });
      assert.equal(newRes.status, 200);
    });
  } finally {
    fs.writeFileSync(TOKEN_FILE, originalDiskToken, { mode: 0o600 });
  }
});
