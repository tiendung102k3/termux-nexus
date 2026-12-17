const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const content = $('#content');

function loadSavedTermTabs() {
  try {
    const raw = sessionStorage.getItem('nexus.ptyTabs');
    const parsed = JSON.parse(raw || '[]');
    if (Array.isArray(parsed)) {
      return parsed.slice(0, 3).map((t) => ({
        id: Number(t.id) || Date.now(),
        sessionId: t.sessionId || null,
        title: String(t.title || 'Shell'),
        cwd: String(t.cwd || '~'),
        ws: null,
        term: null,
        fit: null,
        decoder: new TextDecoder(),
        connected: false,
        buffer: '',
      }));
    }
  } catch {}
  return [];
}

const initialTabs = loadSavedTermTabs();

const state = {
  page: 'overview',
  currentFilePath: '~',
  fileViewMode: 'grid',
  selectedFiles: new Set(),
  currentMediaPath: '~/storage/shared',
  mediaFilter: 'all',
  currentGitPath: '',
  monitorTimer: null,
  activeModalStream: null,
  activeDiffEditor: null,
  metricHistory: { mem: [], load: [] },
  termTabs: initialTabs,
  activeTermId: initialTabs[0]?.id || null,
  termSeq: initialTabs.reduce((m, t) => Math.max(m, t.id || 0), 0),
  snippets: [],
  modifiers: { ctrl: false, alt: false },
  termResizeObserver: null,
  editor: null,
  editorLoading: false,
  editorReady: false,
  editorSource: 'offline-local',
  editorTabs: [],
  activeEditorPath: '',
  editorTreePath: '~/projects',
  editorWordWrap: false,
  pendingOpenPath: null,
  termuxApi: { available: false, tools: {}, wakeLockActive: false, prefs: {} },
};

function saveTermTabsState() {
  try {
    const slim = state.termTabs.map((t) => ({
      id: t.id,
      sessionId: t.sessionId || null,
      title: t.title,
      cwd: t.cwd,
    }));
    sessionStorage.setItem('nexus.ptyTabs', JSON.stringify(slim));
  } catch {}
}

const titles = {
  overview: 'Overview',
  terminal: 'PTY Terminal',
  editor: 'Monaco Code Studio',
  projects: 'Project Manager',
  git: 'Git Studio',
  files: 'File Manager',
  media: 'Media Studio',
  archives: 'Archive Manager',
  monitor: 'System Monitor',
  scheduler: 'Task Scheduler',
  packages: 'Package Manager',
  services: 'Service Manager',
  backups: 'Backup & Restore',
  plugins: 'Plugin Center',
  logs: 'Activity Logs',
};

const LANG_MAP = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', tsx: 'typescript', py: 'python', json: 'json',
  html: 'html', htm: 'html', css: 'css', scss: 'scss', md: 'markdown',
  sh: 'shell', bash: 'shell', zsh: 'shell', xml: 'xml', svg: 'xml',
  yml: 'yaml', yaml: 'yaml', cpp: 'cpp', cc: 'cpp', c: 'c', h: 'cpp',
  java: 'java', php: 'php', go: 'go', rs: 'rust', sql: 'sql', ini: 'ini',
};

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 2800);
}

function esc(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

function fmt(n) {
  if (!Number.isFinite(Number(n))) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = Number(n);
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(idx ? 1 : 0)} ${units[idx]}`;
}

function date(ts) {
  return ts ? new Date(ts).toLocaleString() : '—';
}

function pathJoin(a, b) {
  if (a === '/') return '/' + b;
  return a.replace(/\/$/, '') + '/' + b;
}

function encodeBase64Utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

// ---------- CUSTOM NON-BLOCKING DIALOGS (NO NATIVE PROMPT/CONFIRM) ----------
function showDialog({ title, message, input = false, label = '', defaultValue = '', placeholder = '', confirmLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    const dlg = $('#dialog');
    $('#dlgTitle').textContent = title || 'Nexus';
    $('#dlgMessage').textContent = message || '';
    const wrap = $('#dlgInputWrap');
    const inp = $('#dlgInput');
    if (input) {
      wrap.classList.remove('hidden');
      $('#dlgLabel').textContent = label || 'Value';
      inp.value = defaultValue ?? '';
      inp.placeholder = placeholder || '';
    } else {
      wrap.classList.add('hidden');
    }
    const okBtn = $('#dlgOk');
    const cancelBtn = $('#dlgCancel');
    okBtn.textContent = confirmLabel;
    okBtn.className = danger ? 'btn danger' : 'primary';
    dlg.hidden = false;

    const cleanup = (val) => {
      dlg.hidden = true;
      okBtn.onclick = null;
      cancelBtn.onclick = null;
      inp.onkeydown = null;
      resolve(val);
    };

    okBtn.onclick = () => cleanup(input ? inp.value : true);
    cancelBtn.onclick = () => cleanup(input ? null : false);
    inp.onkeydown = (e) => {
      if (e.key === 'Enter') okBtn.click();
      else if (e.key === 'Escape') cancelBtn.click();
    };
    setTimeout(() => (input ? inp : okBtn).focus(), 30);
  });
}

function uiConfirm(message, { title = 'Confirm Action', confirmLabel = 'Confirm', danger = false } = {}) {
  return showDialog({ title, message, input: false, confirmLabel, danger });
}

function uiPrompt(message, defaultValue = '', { title = 'Input Required', label = 'Value', placeholder = '', confirmLabel = 'OK' } = {}) {
  return showDialog({ title, message, input: true, label, defaultValue, placeholder, confirmLabel });
}

async function api(url, body) {
  const res = await fetch(url, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'same-origin',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data;
  try {
    data = await res.json();
  } catch {
    data = { error: 'Invalid server response' };
  }
  if (res.status === 401) {
    $('#auth').classList.add('show');
    throw new Error('Unauthorized');
  }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function downloadWithAuth(url, fallbackName) {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (res.status === 401) {
    $('#auth').classList.add('show');
    throw new Error('Unauthorized');
  }
  if (!res.ok) {
    let msg = `Download failed (${res.status})`;
    try {
      const err = await res.json();
      if (err.error) msg = err.error;
    } catch {}
    throw new Error(msg);
  }
  const blob = await res.blob();
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = fallbackName || 'download';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
}

function closeModal() {
  if (state.activeModalStream) {
    state.activeModalStream.close();
    state.activeModalStream = null;
  }
  if (state.activeDiffEditor) {
    state.activeDiffEditor.dispose();
    state.activeDiffEditor = null;
  }
  $('#modal').hidden = true;
  $('#modalBody').innerHTML = '';
}

function modal(html) {
  if (state.activeModalStream) {
    state.activeModalStream.close();
    state.activeModalStream = null;
  }
  if (state.activeDiffEditor) {
    state.activeDiffEditor.dispose();
    state.activeDiffEditor = null;
  }
  $('#modalBody').innerHTML = html;
  $('#modal').hidden = false;
}

function clearTimers() {
  if (state.monitorTimer) {
    clearInterval(state.monitorTimer);
    state.monitorTimer = null;
  }
  if (state.termResizeObserver) {
    state.termResizeObserver.disconnect();
    state.termResizeObserver = null;
  }
}

function setPage(nextPage) {
  clearTimers();
  if (state.page === 'terminal') {
    for (const t of state.termTabs) {
      if (t.term) {
        t.term.dispose();
        t.term = null;
        t.fit = null;
      }
    }
  }
  if (state.page === 'editor' && state.editor) {
    const active = state.editorTabs.find((t) => t.path === state.activeEditorPath);
    if (active) active.text = state.editor.getValue();
    state.editor.dispose();
    state.editor = null;
  }
  state.page = nextPage;
  $$('.nav').forEach((btn) => btn.classList.toggle('active', btn.dataset.page === nextPage));
  $('#pageName').textContent = titles[nextPage] || nextPage;
  $('#sidebar').classList.remove('open');
  render();
}

function sparklineSvg(values, color = '#54e0d1', maxVal = 100) {
  const pts = values.slice(-30);
  if (pts.length < 2) {
    return `<svg class="sparkline" viewBox="0 0 240 46"><line x1="0" y1="40" x2="240" y2="40" stroke="#233349" stroke-width="1"/></svg>`;
  }
  const hi = Math.max(maxVal, ...pts, 1);
  const step = 240 / (pts.length - 1);
  const coords = pts.map((v, i) => {
    const x = (i * step).toFixed(1);
    const y = (42 - (Math.max(0, v) / hi) * 36).toFixed(1);
    return `${x},${y}`;
  });
  return `<svg class="sparkline" viewBox="0 0 240 46" preserveAspectRatio="none">
    <polyline fill="none" stroke="${color}" stroke-width="2" points="${coords.join(' ')}" />
  </svg>`;
}

// ---------- SHARED SSE TASK STREAM MODAL ----------
function openTaskStreamModal(taskId, label, onDone) {
  modal(`
    <div class="row between" style="margin-bottom:10px">
      <h3>Task Stream · <span class="mono">${esc(label)}</span></h3>
      <span class="pill good" id="taskSseBadge">Running…</span>
    </div>
    <pre id="taskLiveOut" class="mono small" style="background:#070b12;border:1px solid #26364b;border-radius:10px;padding:12px;white-space:pre-wrap;height:62vh;overflow:auto;margin:0"></pre>
  `);
  const outEl = $('#taskLiveOut');
  const es = new EventSource('/api/tasks/stream?id=' + encodeURIComponent(taskId));
  state.activeModalStream = es;

  es.addEventListener('init', (e) => {
    const d = JSON.parse(e.data);
    outEl.textContent = d.output || '';
    outEl.scrollTop = outEl.scrollHeight;
  });
  es.addEventListener('data', (e) => {
    const d = JSON.parse(e.data);
    outEl.textContent += d.text || '';
    outEl.scrollTop = outEl.scrollHeight;
  });
  es.addEventListener('done', (e) => {
    const d = JSON.parse(e.data);
    const badge = $('#taskSseBadge');
    if (badge) {
      badge.textContent = d.code === 0 ? 'Done (0)' : `Exited (${d.code})`;
      badge.className = `pill ${d.code === 0 ? 'good' : 'bad'}`;
    }
    es.close();
    state.activeModalStream = null;
    if (onDone) onDone(d.code);
  });
}

// ---------- TERMUX:API (OPTIONAL) ----------
async function syncTermuxCapabilities() {
  try {
    const st = await api('/api/termux/status');
    state.termuxApi = st;
    const wakeBtn = $('#wakeBtn');
    const clipBtn = $('#clipBtn');
    if (wakeBtn) {
      if (st.tools?.['termux-wake-lock']) {
        wakeBtn.classList.remove('hidden');
        wakeBtn.textContent = st.wakeLockActive ? 'Wake: ON' : 'Wake: OFF';
        wakeBtn.classList.toggle('active', Boolean(st.wakeLockActive));
      } else {
        wakeBtn.classList.add('hidden');
      }
    }
    if (clipBtn) {
      if (st.tools?.['termux-clipboard-get'] || st.tools?.['termux-clipboard-set']) {
        clipBtn.classList.remove('hidden');
      } else {
        clipBtn.classList.add('hidden');
      }
    }
  } catch {}
}

function openClipboardModal() {
  modal(`
    <h3>Termux Clipboard Bridge</h3>
    <p class="small">Đồng bộ clipboard giữa Android và Nexus (tùy chọn, yêu cầu Termux:API).</p>
    <div class="field">
      <label>Clipboard Content</label>
      <textarea class="input mono" id="clipText" rows="6" placeholder="Click Pull to read or enter text to Push…"></textarea>
    </div>
    <div class="row" style="margin-top:12px">
      <button class="btn" id="clipPull">Pull from Android</button>
      <button class="primary" id="clipPush">Push to Android</button>
    </div>
  `);
  $('#clipPull').onclick = async () => {
    try {
      const r = await api('/api/termux/clipboard');
      $('#clipText').value = r.text || '';
      toast('Pulled from Android clipboard');
    } catch (err) {
      toast(err.message);
    }
  };
  $('#clipPush').onclick = async () => {
    try {
      await api('/api/termux/clipboard', { text: $('#clipText').value });
      toast('Copied to Android clipboard');
    } catch (err) {
      toast(err.message);
    }
  };
}

// ---------- QUICK OPEN (CTRL+P) ----------
function openQuickOpenModal() {
  modal(`
    <h3>Quick Open File (Ctrl+P)</h3>
    <p class="small">Tìm nhanh tệp trong <code>~/projects</code> để mở ngay trong Monaco Code Studio.</p>
    <div class="row">
      <input class="input" id="qoQuery" placeholder="Type filename (e.g. server, app.js, package.json)…" autofocus>
      <button class="primary" id="qoGo">Find</button>
    </div>
    <div id="qoResults" class="list" style="margin-top:12px"></div>
  `);

  const runSearch = async () => {
    const q = $('#qoQuery').value.trim();
    if (!q) {
      $('#qoResults').innerHTML = '';
      return;
    }
    try {
      const res = await api(`/api/search?path=${encodeURIComponent('~/projects')}&q=${encodeURIComponent(q)}&mode=name`);
      const filesOnly = (res.matches || []).filter((m) => !m.dir).slice(0, 30);
      $('#qoResults').innerHTML =
        filesOnly
          .map(
            (m) => `<div class="list-item">
              <div class="grow">
                <strong class="mono">${esc(m.name)}</strong>
                <small class="mono">${esc(m.path)}</small>
              </div>
              <button class="btn small-btn qo-pick" data-path="${esc(m.path)}">Open</button>
            </div>`
          )
          .join('') || '<div class="empty">No matching files in ~/projects</div>';

      $$('.qo-pick').forEach((b) => {
        b.onclick = () => {
          const p = b.dataset.path;
          closeModal();
          state.pendingOpenPath = p;
          if (state.page === 'editor') {
            state.pendingOpenPath = null;
            openPathInEditor(p);
          } else {
            setPage('editor');
          }
        };
      });
    } catch (err) {
      $('#qoResults').innerHTML = `<div class="small red">${esc(err.message)}</div>`;
    }
  };

  let deb = null;
  $('#qoQuery').oninput = () => {
    clearTimeout(deb);
    deb = setTimeout(runSearch, 200);
  };
  $('#qoQuery').onkeydown = (e) => {
    if (e.key === 'Enter') runSearch();
  };
  $('#qoGo').onclick = runSearch;
  setTimeout(() => $('#qoQuery')?.focus(), 50);
}

// ---------- OFFLINE-FIRST MONACO & XTERM LOADERS ----------
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = reject;
    document.head.appendChild(s);
  });
}

function loadStyle(href) {
  const l = document.createElement('link');
  l.rel = 'stylesheet';
  l.href = href;
  document.head.appendChild(l);
}

async function ensureXtermLoaded() {
  if (window.Terminal && window.FitAddon) return true;
  try {
    loadStyle('https://cdn.jsdelivr.net/npm/@xterm/xterm@5.5.0/css/xterm.css');
    await loadScript('https://cdn.jsdelivr.net/npm/@xterm/xterm@5.5.0/lib/xterm.js');
    await loadScript('https://cdn.jsdelivr.net/npm/@xterm/addon-fit@0.10.0/lib/addon-fit.js');
    return Boolean(window.Terminal && window.FitAddon);
  } catch {
    return false;
  }
}

function configureMonacoWorkers(absBase) {
  const baseUrl = absBase.replace(/\/+$/, '') + '/';
  window.MonacoEnvironment = {
    getWorkerUrl() {
      const code = `self.MonacoEnvironment = { baseUrl: ${JSON.stringify(baseUrl)} }; importScripts(${JSON.stringify(baseUrl + 'base/worker/workerMain.js')});`;
      return URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    },
  };
}

function ensureMonacoLoaded(onReady, onFail) {
  if (window.monaco?.editor) {
    onReady();
    return;
  }

  let settled = false;
  const finishOk = () => {
    if (settled) return;
    settled = true;
    onReady();
  };
  const finishErr = (err) => {
    if (settled) return;
    settled = true;
    onFail(err);
  };

  const loadFromBase = (vsBase, sourceLabel, fallbackFn) => {
    const absBase = vsBase.startsWith('http') ? vsBase : `${location.origin}${vsBase}`;
    state.editorSource = sourceLabel;
    state._monacoVsBase = absBase;
    configureMonacoWorkers(absBase);
    try {
      require.config({ paths: { vs: absBase } });
      require(
        ['vs/editor/editor.main'],
        () => {
          if (window.monaco?.editor) finishOk();
          else if (fallbackFn) fallbackFn();
          else finishErr(new Error('Monaco namespace missing'));
        },
        (err) => {
          if (fallbackFn) fallbackFn(err);
          else finishErr(err);
        }
      );
    } catch (err) {
      if (fallbackFn) fallbackFn(err);
      else finishErr(err);
    }
  };

  const cdnBase = 'https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/vs';

  if (window.require) {
    const prevBase = state._monacoVsBase || '/vendor/monaco/vs';
    const isLocal = !prevBase.startsWith('https://');
    loadFromBase(
      prevBase,
      isLocal ? 'Offline Local Monaco' : 'CDN Monaco',
      isLocal ? () => loadFromBase(cdnBase, 'CDN Monaco', null) : null
    );
    return;
  }

  // Try local offline vendor bundle first, then fallback to jsDelivr CDN
  loadScript('/vendor/monaco/vs/loader.js')
    .then(() => {
      loadFromBase('/vendor/monaco/vs', 'Offline Local Monaco', () => {
        loadFromBase(cdnBase, 'CDN Monaco', null);
      });
    })
    .catch(() => {
      loadScript(`${cdnBase}/loader.js`)
        .then(() => loadFromBase(cdnBase, 'CDN Monaco', null))
        .catch(finishErr);
    });
}

async function openMonacoDiffModal(repoPath, relFile) {
  try {
    const res = await api('/api/git', { path: repoPath, action: 'file-head', file: relFile });
    modal(`
      <div class="row between" style="margin-bottom:10px">
        <h3>Git Diff · <span class="mono">${esc(res.file)}</span></h3>
        <span class="pill">${res.hasHead ? 'HEAD vs Working Tree' : 'New Untracked File'}</span>
      </div>
      <div id="diffContainer" class="diff-box"><div class="loading">Loading Monaco Diff Editor…</div></div>
    `);

    ensureMonacoLoaded(
      () => {
        const box = $('#diffContainer');
        if (!box) return;
        box.innerHTML = '';
        const ext = res.file.split('.').pop().toLowerCase();
        const lang = LANG_MAP[ext] || 'plaintext';
        const diffEditor = monaco.editor.createDiffEditor(box, {
          theme: 'vs-dark',
          readOnly: true,
          automaticLayout: true,
          renderSideBySide: window.innerWidth > 720,
          minimap: { enabled: false },
          fontSize: 12,
        });
        diffEditor.setModel({
          original: monaco.editor.createModel(res.head || '', lang),
          modified: monaco.editor.createModel(res.working || '', lang),
        });
        state.activeDiffEditor = diffEditor;
      },
      () => {
        const box = $('#diffContainer');
        if (box) {
          box.innerHTML = `<pre class="mono small" style="padding:12px;overflow:auto;height:100%">Monaco unavailable.\n--- HEAD ---\n${esc(res.head)}\n+++ WORKING +++\n${esc(res.working)}</pre>`;
        }
      }
    );
  } catch (err) {
    toast(err.message);
  }
}

// ---------- SQLITE INSPECTOR & LIVE LOG TAILER ----------
async function openSqliteModal(dbPath) {
  try {
    const info = await api('/api/sqlite/inspect', { path: dbPath });
    modal(`
      <div class="row between" style="margin-bottom:10px">
        <h3>SQLite Inspector · <span class="mono">${esc(info.name)}</span></h3>
        <span class="pill good">Read-Only Mode</span>
      </div>
      <div class="row" style="margin-bottom:10px">
        ${(info.tables || [])
          .map(
            (t) => `<button class="btn small-btn sql-tbl" data-tbl="${esc(t.name)}">${esc(t.name)} (${t.rows ?? '?'})</button>`
          )
          .join('') || '<span class="small">No tables found.</span>'}
      </div>
      <div class="row" style="margin-bottom:10px">
        <input class="input mono" id="sqlInput" placeholder="SELECT * FROM table_name LIMIT 50" value="${info.tables?.[0] ? `SELECT * FROM "${info.tables[0].name.replace(/"/g, '""')}" LIMIT 50` : 'SELECT name, type FROM sqlite_master'}">
        <button class="primary" id="sqlRun">Run Query</button>
      </div>
      <div id="sqlOut" class="table-wrap" style="max-height:56vh;overflow:auto"></div>
    `);

    const runQuery = async (sql) => {
      $('#sqlOut').innerHTML = '<div class="small">Querying…</div>';
      try {
        const qRes = await api('/api/sqlite/query', { path: dbPath, sql });
        if (!qRes.columns?.length) {
          $('#sqlOut').innerHTML = '<div class="small">Query returned 0 columns.</div>';
          return;
        }
        $('#sqlOut').innerHTML = `
          <div class="small" style="margin-bottom:6px">${qRes.rowCount} row(s)${qRes.truncated ? ' (capped at 200)' : ''}</div>
          <table class="table">
            <thead><tr>${qRes.columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
            <tbody>${
              qRes.rows
                .map((row) => `<tr>${row.map((cell) => `<td class="mono">${esc(cell === null ? 'NULL' : String(cell))}</td>`).join('')}</tr>`)
                .join('') || `<tr><td colspan="${qRes.columns.length}" class="empty">Empty result</td></tr>`
            }</tbody>
          </table>
        `;
      } catch (err) {
        $('#sqlOut').innerHTML = `<div class="small red">${esc(err.message)}</div>`;
      }
    };

    $$('.sql-tbl').forEach((b) => {
      b.onclick = () => {
        const sql = `SELECT * FROM "${b.dataset.tbl.replace(/"/g, '""')}" LIMIT 50`;
        $('#sqlInput').value = sql;
        runQuery(sql);
      };
    });
    $('#sqlRun').onclick = () => runQuery($('#sqlInput').value);
    $('#sqlInput').onkeydown = (e) => {
      if (e.key === 'Enter') $('#sqlRun').click();
    };
    runQuery($('#sqlInput').value);
  } catch (err) {
    toast(err.message);
  }
}

function openFileTailModal(filePath) {
  modal(`
    <div class="row between" style="margin-bottom:10px">
      <h3>Live Log Tail · <span class="mono">${esc(filePath.split('/').pop())}</span></h3>
      <span class="pill good" id="tailBadge">Watching…</span>
    </div>
    <pre id="tailOut" class="mono small" style="background:#070b12;border:1px solid #26364b;border-radius:10px;padding:12px;white-space:pre-wrap;height:64vh;overflow:auto;margin:0"></pre>
  `);
  const outEl = $('#tailOut');
  const es = new EventSource('/api/files/tail?path=' + encodeURIComponent(filePath));
  state.activeModalStream = es;

  es.addEventListener('init', (e) => {
    const d = JSON.parse(e.data);
    outEl.textContent = d.text || '';
    outEl.scrollTop = outEl.scrollHeight;
  });
  es.addEventListener('data', (e) => {
    const d = JSON.parse(e.data);
    outEl.textContent += d.text || '';
    if (outEl.textContent.length > 80000) outEl.textContent = outEl.textContent.slice(-60000);
    outEl.scrollTop = outEl.scrollHeight;
  });
  es.addEventListener('reset', () => {
    outEl.textContent += '\n[file truncated]\n';
  });
  es.onerror = () => {
    if ($('#tailBadge')) $('#tailBadge').textContent = 'Disconnected';
  };
}

// ---------- PAGE: OVERVIEW ----------
async function overviewPage() {
  const [m, diag, rt, sess, tApi, ptys] = await Promise.all([
    api('/api/metrics'),
    api('/api/diagnostics'),
    api('/api/runtimes'),
    api('/api/auth/sessions'),
    api('/api/termux/status'),
    api('/api/pty/sessions'),
  ]);
  state.termuxApi = tApi;
  syncTermuxCapabilities();

  const mem = m.memory || {};
  const disk = m.disk || {};
  const mp = mem.total ? Math.round((mem.used / mem.total) * 100) : 0;
  const dp = disk.total ? Math.round((disk.used / disk.total) * 100) : 0;
  state.metricHistory.mem.push(mp);
  state.metricHistory.load.push(Number(m.load?.[0] || 0));

  $('#modeLabel').textContent = sess.remoteMode ? 'REMOTE BIND' : 'LOCAL INSTANCE';
  $('#netBadge').textContent = sess.remoteMode ? (sess.tls ? 'REMOTE TLS' : 'REMOTE') : 'LOCAL';

  const batteryHtml = m.battery
    ? `<span class="pill good">🔋 ${esc(m.battery.percentage ?? '?')}% · ${esc(m.battery.status || '')}</span>`
    : `<span class="pill">Battery API: optional</span>`;

  content.innerHTML = `
    <div class="row between">
      <div>
        <h1>System Overview</h1>
        <p class="sub">Tổng quan môi trường Termux · ${esc(m.hostname)} · ${esc(m.arch)} · ${sess.tls ? 'HTTPS' : 'HTTP'}</p>
      </div>
      <div class="row">
        ${batteryHtml}
        <button class="btn" id="ovRefresh">Refresh</button>
      </div>
    </div>

    <div class="grid stats">
      <div class="card">
        <div class="stat-label">Memory usage</div>
        <div class="stat-value accent">${mp}%</div>
        <div class="stat-foot">${fmt(mem.used)} / ${fmt(mem.total)}</div>
        <div class="bar"><i style="width:${mp}%"></i></div>
      </div>
      <div class="card">
        <div class="stat-label">Storage usage</div>
        <div class="stat-value blue">${dp}%</div>
        <div class="stat-foot">${fmt(disk.used)} / ${fmt(disk.total)}</div>
        <div class="bar"><i style="width:${dp}%"></i></div>
      </div>
      <div class="card">
        <div class="stat-label">CPU cores &amp; Load</div>
        <div class="stat-value">${m.cpus || '—'}</div>
        <div class="stat-foot">Load: ${(m.load || []).map((x) => Number(x).toFixed(2)).join(' / ')}</div>
      </div>
      <div class="card">
        <div class="stat-label">Active Shells &amp; Runtimes</div>
        <div class="stat-value green">${ptys.items.length} / ${rt.items.length}</div>
        <div class="stat-foot">${ptys.items.length} persistent PTY · ${rt.items.length} runtime(s)</div>
      </div>
    </div>

    <div class="grid two">
      <div class="card">
        <div class="row between">
          <h3>Active Sessions &amp; Token Security</h3>
          <div class="row">
            <button class="btn small-btn" id="rotateTokenBtn">Rotate Token</button>
            <button class="btn small-btn danger" id="revokeAllSess">Revoke All</button>
          </div>
        </div>
        <div class="list">
          ${
            sess.items
              .map(
                (s) => `<div class="list-item">
                  <div class="grow">
                    <strong>${esc(s.ip)} ${s.current ? '<span class="pill good">Current</span>' : ''}</strong>
                    <small class="mono">${esc(s.idPrefix)}… · Last seen ${date(s.lastSeen)}</small>
                  </div>
                  ${!s.current ? `<button class="btn small-btn danger rev-sess" data-id="${esc(s.id)}">Revoke</button>` : ''}
                </div>`
              )
              .join('') || '<div class="small">Authenticated via Bearer token header.</div>'
          }
        </div>
        <p class="small" style="margin-top:12px">
          <b>SSH Tunnel:</b> <code class="mono">ssh -p 8022 -N -L 8080:127.0.0.1:${sess.port} user@phone-ip</code>
        </p>
      </div>

      <div class="card">
        <h3>Termux:API Integration (Optional)</h3>
        <p class="small">${tApi.available ? 'Termux:API detected on device.' : 'Termux:API not installed — all core Nexus features continue working normally.'}</p>
        <div class="row" style="margin-bottom:10px">
          ${Object.entries(tApi.tools || {})
            .map(([k, ok]) => `<span class="pill ${ok ? 'good' : ''}">${esc(k.replace('termux-', ''))}: ${ok ? 'OK' : 'N/A'}</span>`)
            .join('')}
        </div>
        <div class="row">
          <label class="row small"><input type="checkbox" id="prefJob" ${tApi.prefs?.notifyOnJob ? 'checked' : ''} ${!tApi.tools?.['termux-notification'] ? 'disabled' : ''}> Notify on scheduled job</label>
          <label class="row small"><input type="checkbox" id="prefCrash" ${tApi.prefs?.notifyOnCrash ? 'checked' : ''} ${!tApi.tools?.['termux-notification'] ? 'disabled' : ''}> Notify on runtime exit</label>
        </div>
      </div>
    </div>

    <div class="card" style="margin-top:14px">
      <div class="row between">
        <h3>Quick Diagnostics (Allowlisted)</h3>
        <div class="row">
          <button class="primary small-btn" data-jump="terminal">Terminal</button>
          <button class="btn small-btn" data-jump="editor">Code Studio</button>
          <button class="btn small-btn" data-jump="files">Files</button>
        </div>
      </div>
      <div class="row" style="margin:10px 0">
        ${(diag.tasks || []).map((t) => `<button class="btn small-btn diag-btn" data-task="${esc(t)}">${esc(t)}</button>`).join('')}
      </div>
      <pre id="diagOut" class="mono small" style="white-space:pre-wrap;max-height:200px;overflow:auto;margin:0;color:#b8cbe0">Click a diagnostic command above.</pre>
    </div>
  `;

  $('#ovRefresh').onclick = overviewPage;
  $$('[data-jump]').forEach((b) => (b.onclick = () => setPage(b.dataset.jump)));

  $('#rotateTokenBtn').onclick = async () => {
    if (!(await uiConfirm('Rotate the Access Token now? All existing sessions will be logged out.', { title: 'Rotate Access Token', confirmLabel: 'Rotate', danger: true }))) {
      return;
    }
    try {
      const r = await api('/api/auth/rotate-token', { revokeSessions: true });
      modal(`
        <h3>New Access Token Generated</h3>
        <p class="small">Sao chép Access Token mới bên dưới để đăng nhập lại (đã lưu vào ~/.config/termux-nexus/token):</p>
        <pre class="mono" style="background:#070b12;padding:12px;border-radius:8px;overflow:auto">${esc(r.token)}</pre>
        <button class="primary" id="copyNewTok">Copy Token</button>
      `);
      $('#copyNewTok').onclick = () => {
        navigator.clipboard?.writeText(r.token);
        toast('Token copied');
      };
    } catch (err) {
      toast(err.message);
    }
  };

  $('#revokeAllSess').onclick = async () => {
    if (!(await uiConfirm('Revoke all active cookie sessions?', { title: 'Revoke Sessions', confirmLabel: 'Revoke All', danger: true }))) return;
    await api('/api/auth/revoke', { all: true });
    toast('All sessions revoked');
    overviewPage();
  };
  $$('.rev-sess').forEach((b) => {
    b.onclick = async () => {
      await api('/api/auth/revoke', { id: b.dataset.id });
      toast('Session revoked');
      overviewPage();
    };
  });

  const savePrefs = async () => {
    await api('/api/termux/settings', {
      notifyOnJob: $('#prefJob').checked,
      notifyOnCrash: $('#prefCrash').checked,
    });
    toast('Notification settings saved');
  };
  $('#prefJob').onchange = savePrefs;
  $('#prefCrash').onchange = savePrefs;

  $$('.diag-btn').forEach((b) => {
    b.onclick = async () => {
      $('#diagOut').textContent = `Running ${b.dataset.task}…`;
      try {
        const r = await api('/api/command', { task: b.dataset.task });
        $('#diagOut').textContent = r.output || '(no output)';
      } catch (err) {
        $('#diagOut').textContent = err.message;
      }
    };
  });
}

// ---------- PAGE: PERSISTENT MULTI-TAB PTY TERMINAL + SNIPPETS ----------
function createTermTab(cwd = '~', sessionId = null, title = null) {
  if (state.termTabs.length >= 3) {
    toast('Maximum 3 terminal tabs allowed');
    return null;
  }
  const id = ++state.termSeq;
  const tab = {
    id,
    sessionId,
    title: title || `Shell ${id}`,
    cwd,
    ws: null,
    term: null,
    fit: null,
    decoder: new TextDecoder(),
    connected: false,
    buffer: '',
  };
  state.termTabs.push(tab);
  state.activeTermId = id;
  saveTermTabsState();
  return tab;
}

function getActiveTermTab() {
  return state.termTabs.find((t) => t.id === state.activeTermId) || null;
}

function applyTerminalModifiers(raw) {
  let out = raw;
  if (state.modifiers.ctrl && out.length === 1) {
    const code = out.toUpperCase().charCodeAt(0);
    if (code >= 64 && code <= 95) out = String.fromCharCode(code - 64);
    state.modifiers.ctrl = false;
    $('#keyCtrl')?.classList.remove('active');
  }
  if (state.modifiers.alt) {
    out = '\x1b' + out;
    state.modifiers.alt = false;
    $('#keyAlt')?.classList.remove('active');
  }
  return out;
}

function sendTermInput(tab, data) {
  if (!tab?.ws || tab.ws.readyState !== 1) return;
  tab.ws.send(JSON.stringify({ type: 'input', data: encodeBase64Utf8(data) }));
}

function connectTermTab(tab) {
  if (!tab || (tab.ws && tab.ws.readyState === 1)) return;
  if (!tab.term) return;
  tab.decoder = new TextDecoder();
  if (!tab.sessionId) {
    tab.term.clear();
    tab.buffer = '';
  }

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const sock = new WebSocket(`${proto}//${location.host}/ws/terminal`);
  tab.ws = sock;

  sock.onopen = () => {
    sock.send(JSON.stringify({ type: 'auth', sessionId: tab.sessionId || undefined, cwd: tab.cwd || '~' }));
  };

  sock.onmessage = (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (msg.type === 'ready') {
      tab.connected = true;
      tab.sessionId = msg.sessionId;
      tab.cwd = msg.cwd || tab.cwd;
      saveTermTabsState();
      if (msg.reattached) {
        tab.term?.clear();
        tab.buffer = '';
        tab.term?.writeln(`\x1b[36m[Reattached persistent shell · ${msg.cwd}]\x1b[0m`);
      } else {
        const line = `\r\n\x1b[32mConnected · ${msg.cwd}\x1b[0m\r\n`;
        tab.buffer += line;
        tab.term?.write(line);
      }
      tab.fit?.fit();
      if (tab.term) {
        sock.send(JSON.stringify({ type: 'resize', cols: tab.term.cols, rows: tab.term.rows }));
      }
      updateTerminalStatePill();
    } else if (msg.type === 'data') {
      const raw = atob(msg.data);
      const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
      const text = tab.decoder.decode(bytes, { stream: true });
      tab.buffer = (tab.buffer + text).slice(-60000);
      tab.term?.write(text);
    } else if (msg.type === 'exit') {
      tab.connected = false;
      tab.sessionId = null;
      saveTermTabsState();
      const tail = tab.decoder.decode();
      const exitLine = `\r\n\x1b[33m[process exited ${msg.code}]\x1b[0m\r\n`;
      tab.buffer += tail + exitLine;
      tab.term?.write(tail + exitLine);
      updateTerminalStatePill();
    } else if (msg.type === 'error') {
      toast(msg.error || 'Terminal error');
    }
  };

  sock.onclose = () => {
    tab.connected = false;
    tab.ws = null;
    updateTerminalStatePill();
  };

  sock.onerror = () => {
    toast('WebSocket terminal connection failed');
  };
}

function detachTermTab(tab) {
  if (!tab?.ws) return;
  try {
    tab.ws.send(JSON.stringify({ type: 'detach' }));
  } catch {}
  tab.ws.close();
  tab.ws = null;
  tab.connected = false;
  updateTerminalStatePill();
}

async function killTermTab(tab, remove = false) {
  if (!tab) return;
  if (tab.ws && tab.ws.readyState === 1) {
    try {
      tab.ws.send(JSON.stringify({ type: 'kill' }));
    } catch {}
    tab.ws.close();
    tab.ws = null;
  } else if (tab.sessionId) {
    try {
      await api('/api/pty/kill', { id: tab.sessionId });
    } catch {}
  }
  tab.connected = false;
  tab.sessionId = null;
  if (remove) {
    if (tab.term) tab.term.dispose();
    state.termTabs = state.termTabs.filter((t) => t.id !== tab.id);
    if (state.activeTermId === tab.id) state.activeTermId = state.termTabs[0]?.id || null;
  }
  saveTermTabsState();
  updateTerminalStatePill();
}

function updateTerminalStatePill() {
  const pill = $('#termState');
  const tab = getActiveTermTab();
  if (!pill || !tab) return;
  if (tab.connected) {
    pill.textContent = `Connected (${tab.sessionId ? tab.sessionId.slice(0, 6) : 'live'})`;
    pill.className = 'pill good';
  } else if (tab.sessionId) {
    pill.textContent = `Detached (${tab.sessionId.slice(0, 6)})`;
    pill.className = 'pill warn';
  } else {
    pill.textContent = 'Disconnected';
    pill.className = 'pill';
  }
}

async function mountActiveTerminal() {
  const container = $('#terminal');
  const tab = getActiveTermTab();
  if (!container || !tab) return;

  const ok = await ensureXtermLoaded();
  if (!ok || !window.Terminal) {
    container.textContent = 'Terminal library unavailable offline & CDN unreachable.';
    return;
  }
  container.innerHTML = '';

  if (tab.term) tab.term.dispose();
  tab.term = new Terminal({
    cursorBlink: true,
    fontSize: 12,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    theme: {
      background: '#070b12',
      foreground: '#d9e7f5',
      cursor: '#54e0d1',
      selectionBackground: '#264b65',
    },
  });
  tab.fit = new FitAddon.FitAddon();
  tab.term.loadAddon(tab.fit);
  tab.term.open(container);
  tab.fit.fit();

  if (tab.buffer) {
    tab.term.write(tab.buffer);
  } else {
    tab.term.writeln('\x1b[36mNEXUS ULTIMATE PERSISTENT PTY\x1b[0m');
    tab.term.writeln(tab.sessionId ? 'Reattaching previous background shell…' : 'Press Connect to start your interactive Termux shell.');
  }

  tab.term.onData((data) => {
    sendTermInput(tab, applyTerminalModifiers(data));
  });

  if (state.termResizeObserver) state.termResizeObserver.disconnect();
  if (window.ResizeObserver) {
    state.termResizeObserver = new ResizeObserver(() => {
      if (state.page === 'terminal' && tab.fit && tab.term) {
        tab.fit.fit();
        if (tab.ws?.readyState === 1) {
          tab.ws.send(JSON.stringify({ type: 'resize', cols: tab.term.cols, rows: tab.term.rows }));
        }
      }
    });
    state.termResizeObserver.observe(container);
  }
  updateTerminalStatePill();

  if (tab.sessionId && !tab.connected) {
    connectTermTab(tab);
  }
}

function openAddSnippetModal() {
  modal(`
    <h3>New Terminal Snippet</h3>
    <p class="small">Lưu lệnh hay dùng để bấm 1 chạm trên điện thoại.</p>
    <div class="stack">
      <div class="field"><label>Label</label><input class="input" id="snipName" placeholder="e.g. Git Pull"></div>
      <div class="field"><label>Command</label><input class="input mono" id="snipCmd" placeholder="git pull --ff-only"></div>
      <label class="row small"><input type="checkbox" id="snipAuto" checked> Auto-press Enter when tapped</label>
      <button class="primary" id="snipSave">Save Snippet</button>
    </div>
  `);
  $('#snipSave').onclick = async () => {
    try {
      await api('/api/snippets', {
        name: $('#snipName').value,
        command: $('#snipCmd').value,
        autoRun: $('#snipAuto').checked,
      });
      closeModal();
      toast('Snippet saved');
      terminalPage();
    } catch (err) {
      toast(err.message);
    }
  };
}

async function terminalPage() {
  if (!state.termTabs.length) createTermTab('~');
  const active = getActiveTermTab();
  let bgSessions = [];
  try {
    const [sn, ptys] = await Promise.all([api('/api/snippets'), api('/api/pty/sessions')]);
    state.snippets = sn.items || [];
    bgSessions = (ptys.items || []).filter(
      (s) => !state.termTabs.some((t) => t.sessionId === s.id)
    );
  } catch {}

  content.innerHTML = `
    <h1>PTY Terminal</h1>
    <p class="sub">Shell tương tác bền vững (tự nối lại phiên khi tải lại trang / chuyển app), kèm Snippets 1 chạm và Extra Keys.</p>

    <div class="tab-bar">
      ${state.termTabs
        .map(
          (t) => `<div class="tab-chip ${t.id === active?.id ? 'active' : ''}" data-tab-select="${t.id}">
            <span>${t.connected ? '●' : t.sessionId ? '◐' : '○'} ${esc(t.title)}</span>
            ${state.termTabs.length > 1 ? `<button class="tab-x" data-tab-close="${t.id}" title="Close & kill tab">×</button>` : ''}
          </div>`
        )
        .join('')}
      ${state.termTabs.length < 3 ? `<button class="btn small-btn" id="termNewTab">+ New Shell</button>` : ''}
      ${bgSessions.map((s) => `<button class="btn small-btn reattach-bg" data-bg-id="${esc(s.id)}" data-bg-cwd="${esc(s.cwd)}">Reattach ${esc(s.id.slice(0, 6))}</button>`).join('')}
    </div>

    <div class="toolbar">
      <input class="input" id="termCwd" style="max-width:220px" value="${esc(active?.cwd || '~')}" placeholder="Start directory (~)">
      <button class="primary" id="termConnect">Connect / Reattach</button>
      <button class="btn" id="termDetach" title="Close UI socket but keep shell alive in background">Detach</button>
      <button class="btn danger" id="termKill" title="Terminate underlying shell process">Kill Shell</button>
      <button class="btn" id="termClear">Clear</button>
      <span class="pill" id="termState">Disconnected</span>
    </div>

    <div class="snippet-bar" id="snippetBar">
      <span class="small">Snippets:</span>
      ${state.snippets
        .map(
          (s) => `<div class="snippet-chip" data-snip-id="${esc(s.id)}" title="${esc(s.command)}">
            <span>⚡ ${esc(s.name)}</span>
            <button class="snip-del" data-snip-del="${esc(s.id)}" title="Delete snippet">×</button>
          </div>`
        )
        .join('')}
      <button class="btn small-btn" id="addSnippetBtn">+ Snippet</button>
    </div>

    <div class="extra-keys" id="extraKeys">
      <button class="extra-key" data-seq="\x1b">ESC</button>
      <button class="extra-key" data-seq="\t">TAB</button>
      <button class="extra-key" id="keyCtrl" data-mod="ctrl">CTRL</button>
      <button class="extra-key" id="keyAlt" data-mod="alt">ALT</button>
      <button class="extra-key" data-seq="\x03">Ctrl+C</button>
      <button class="extra-key" data-seq="\x04">Ctrl+D</button>
      <button class="extra-key" data-seq="\x0c">Ctrl+L</button>
      <button class="extra-key" data-seq="\x1b[A">↑</button>
      <button class="extra-key" data-seq="\x1b[B">↓</button>
      <button class="extra-key" data-seq="\x1b[D">←</button>
      <button class="extra-key" data-seq="\x1b[C">→</button>
      <button class="extra-key" data-seq="|">|</button>
      <button class="extra-key" data-seq="/">/</button>
      <button class="extra-key" data-seq="~">~</button>
      <button class="extra-key" data-seq="-">-</button>
    </div>

    <div class="terminal" id="terminal"></div>
  `;

  $$('[data-tab-select]').forEach((el) => {
    el.onclick = (e) => {
      if (e.target.dataset.tabClose) return;
      state.activeTermId = Number(el.dataset.tabSelect);
      terminalPage();
    };
  });
  $$('[data-tab-close]').forEach((el) => {
    el.onclick = async (e) => {
      e.stopPropagation();
      const target = state.termTabs.find((x) => x.id === Number(el.dataset.tabClose));
      await killTermTab(target, true);
      terminalPage();
    };
  });
  $$('.reattach-bg').forEach((b) => {
    b.onclick = () => {
      if (state.termTabs.length >= 3) return toast('Close a tab before reattaching');
      createTermTab(b.dataset.bgCwd, b.dataset.bgId, `Shell ${b.dataset.bgId.slice(0, 4)}`);
      terminalPage();
    };
  });
  if ($('#termNewTab')) {
    $('#termNewTab').onclick = () => {
      createTermTab('~');
      terminalPage();
    };
  }
  $('#termConnect').onclick = () => {
    const t = getActiveTermTab();
    if (!t) return;
    t.cwd = $('#termCwd').value.trim() || '~';
    connectTermTab(t);
  };
  $('#termDetach').onclick = () => {
    detachTermTab(getActiveTermTab());
    toast('Detached (shell stays running in background)');
  };
  $('#termKill').onclick = async () => {
    const t = getActiveTermTab();
    if (!(await uiConfirm('Terminate this shell process?', { title: 'Kill Shell', confirmLabel: 'Kill', danger: true }))) return;
    await killTermTab(t, false);
    toast('Shell terminated');
    terminalPage();
  };
  $('#termClear').onclick = () => {
    const t = getActiveTermTab();
    if (t) {
      t.buffer = '';
      t.term?.clear();
    }
  };
  $('#addSnippetBtn').onclick = openAddSnippetModal;

  $$('[data-snip-id]').forEach((el) => {
    el.onclick = (e) => {
      if (e.target.dataset.snipDel) return;
      const snip = state.snippets.find((x) => x.id === el.dataset.snipId);
      const t = getActiveTermTab();
      if (!snip || !t) return;
      if (!t.connected) return toast('Connect terminal session first');
      sendTermInput(t, snip.command + (snip.autoRun ? '\r' : ''));
      t.term?.focus();
    };
  });
  $$('[data-snip-del]').forEach((btn) => {
    btn.onclick = async (e) => {
      e.stopPropagation();
      await api('/api/snippets/delete', { id: btn.dataset.snipDel });
      toast('Snippet removed');
      terminalPage();
    };
  });

  $$('#extraKeys .extra-key').forEach((btn) => {
    btn.onclick = () => {
      const t = getActiveTermTab();
      if (btn.dataset.mod === 'ctrl') {
        state.modifiers.ctrl = !state.modifiers.ctrl;
        btn.classList.toggle('active', state.modifiers.ctrl);
        t?.term?.focus();
        return;
      }
      if (btn.dataset.mod === 'alt') {
        state.modifiers.alt = !state.modifiers.alt;
        btn.classList.toggle('active', state.modifiers.alt);
        t?.term?.focus();
        return;
      }
      if (btn.dataset.seq) {
        sendTermInput(t, btn.dataset.seq);
        t?.term?.focus();
      }
    };
  });

  mountActiveTerminal();
}

// ---------- PAGE: CODE STUDIO (OFFLINE-FIRST MONACO MINI-IDE) ----------
async function loadEditorTree(dir) {
  const listEl = $('#editorTreeList');
  if (!listEl) return;
  try {
    const d = await api('/api/files?path=' + encodeURIComponent(dir));
    state.editorTreePath = d.path;
    if ($('#editorTreePath')) $('#editorTreePath').textContent = d.path;

    listEl.innerHTML = `
      <button class="tree-item" data-tree-up="${esc(d.parent)}">⬆ .. (parent)</button>
      ${d.items
        .map(
          (x) => `<button class="tree-item" data-tree-path="${esc(x.path)}" data-tree-dir="${x.dir}">
            ${x.dir ? '📁' : '📄'} ${esc(x.name)}
          </button>`
        )
        .join('')}
    `;

    $$('#editorTreeList .tree-item').forEach((btn) => {
      btn.onclick = () => {
        if (btn.dataset.treeUp) loadEditorTree(btn.dataset.treeUp);
        else if (btn.dataset.treeDir === 'true') loadEditorTree(btn.dataset.treePath);
        else openPathInEditor(btn.dataset.treePath);
      };
    });
  } catch (err) {
    if (dir !== '~') {
      state.editorTreePath = '~';
      return loadEditorTree('~');
    }
    listEl.innerHTML = `<div class="small red">${esc(err.message)}</div>`;
  }
}

function renderEditorTabsBar() {
  const bar = $('#editorTabsBar');
  if (!bar) return;
  bar.innerHTML = state.editorTabs
    .map(
      (t) => `<div class="tab-chip ${t.path === state.activeEditorPath ? 'active' : ''}" data-ed-tab="${esc(t.path)}">
        <span>${t.dirty ? '● ' : ''}${esc(t.name)}</span>
        <button class="tab-x" data-ed-close="${esc(t.path)}">×</button>
      </div>`
    )
    .join('');

  $$('[data-ed-tab]').forEach((el) => {
    el.onclick = (e) => {
      if (e.target.dataset.edClose) return;
      switchEditorTab(el.dataset.edTab);
    };
  });
  $$('[data-ed-close]').forEach((el) => {
    el.onclick = (e) => {
      e.stopPropagation();
      closeEditorTab(el.dataset.edClose);
    };
  });
}

function switchEditorTab(filePath) {
  const current = state.editorTabs.find((t) => t.path === state.activeEditorPath);
  if (current && state.editor) current.text = state.editor.getValue();
  const target = state.editorTabs.find((t) => t.path === filePath);
  if (!target) return;

  state.activeEditorPath = target.path;
  if ($('#editPath')) $('#editPath').value = target.path;

  if (state.editor && state.editor.getModel()) {
    const ext = target.path.split('.').pop().toLowerCase();
    monaco.editor.setModelLanguage(state.editor.getModel(), LANG_MAP[ext] || 'plaintext');
    state.editor.setValue(target.text);
    target.dirty = target.text !== target.savedText;
  } else if ($('#editorFallback')) {
    $('#editorFallback').value = target.text;
  }

  if ($('#editStatus')) $('#editStatus').textContent = `${target.path} · ${fmt(target.size)}`;
  renderEditorTabsBar();
}

async function closeEditorTab(filePath) {
  const tab = state.editorTabs.find((t) => t.path === filePath);
  if (tab?.dirty && !(await uiConfirm(`Close "${tab.name}" with unsaved changes?`, { title: 'Unsaved Changes', confirmLabel: 'Discard & Close', danger: true }))) {
    return;
  }
  state.editorTabs = state.editorTabs.filter((t) => t.path !== filePath);
  if (state.activeEditorPath === filePath) {
    const next = state.editorTabs[0];
    if (next) switchEditorTab(next.path);
    else {
      state.activeEditorPath = '';
      if ($('#editPath')) $('#editPath').value = '';
      if (state.editor) state.editor.setValue('// Open a file from the left tree to begin.\n');
      if ($('#editStatus')) $('#editStatus').textContent = 'No file opened';
    }
  }
  renderEditorTabsBar();
}

async function openPathInEditor(filePath) {
  const targetPath = String(filePath || $('#editPath')?.value || '').trim();
  if (!targetPath) return toast('Enter a file path');

  const existing = state.editorTabs.find((t) => t.path === targetPath);
  if (existing) {
    switchEditorTab(existing.path);
    return;
  }

  try {
    const d = await api('/api/read?path=' + encodeURIComponent(targetPath));
    state.editorTabs.push({
      path: d.path,
      name: d.path.split('/').pop(),
      text: d.text,
      savedText: d.text,
      size: d.size,
      dirty: false,
    });
    switchEditorTab(d.path);
    toast('File opened');
  } catch (err) {
    toast(err.message);
  }
}

async function saveActiveEditorFile() {
  try {
    const targetPath = state.activeEditorPath || $('#editPath')?.value.trim();
    if (!targetPath) throw new Error('Open or create a file first');
    const text = state.editor ? state.editor.getValue() : $('#editorFallback')?.value;
    if (text === undefined) throw new Error('No editor content');

    const res = await api('/api/write', { path: targetPath, text });
    let tab = state.editorTabs.find((t) => t.path === res.path || t.path === targetPath);
    if (!tab) {
      tab = { path: res.path, name: res.path.split('/').pop(), text, savedText: text, size: res.size, dirty: false };
      state.editorTabs.push(tab);
      state.activeEditorPath = res.path;
    } else {
      tab.text = text;
      tab.savedText = text;
      tab.size = res.size;
      tab.dirty = false;
    }
    renderEditorTabsBar();
    if ($('#editStatus')) $('#editStatus').textContent = `${res.path} · ${fmt(res.size)} · Saved`;
    toast('Saved successfully');
  } catch (err) {
    toast(err.message);
  }
}

function formatActiveCode() {
  if (state.editor) {
    const act = state.editor.getAction('editor.action.formatDocument');
    if (act) {
      act.run();
      toast('Formatted document');
      return;
    }
  }
  if (state.activeEditorPath.endsWith('.json')) {
    try {
      const val = state.editor ? state.editor.getValue() : $('#editorFallback')?.value;
      const pretty = JSON.stringify(JSON.parse(val), null, 2);
      if (state.editor) state.editor.setValue(pretty);
      else if ($('#editorFallback')) $('#editorFallback').value = pretty;
      toast('Formatted JSON');
    } catch {
      toast('Invalid JSON');
    }
  } else {
    toast('Formatter available for supported Monaco languages');
  }
}

function mountFallbackEditor() {
  const host = $('#monaco');
  if (!host) return;
  const active = state.editorTabs.find((t) => t.path === state.activeEditorPath);
  host.innerHTML = `<textarea class="input editor-fallback" id="editorFallback" placeholder="Fallback code editor (Tab & Ctrl+S supported)..."></textarea>`;
  const ta = $('#editorFallback');
  if (active) ta.value = active.text;
  ta.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      saveActiveEditorFile();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      const start = ta.selectionStart;
      ta.value = ta.value.slice(0, start) + '  ' + ta.value.slice(ta.selectionEnd);
      ta.selectionStart = ta.selectionEnd = start + 2;
    }
  });
  ta.addEventListener('input', () => {
    const tab = state.editorTabs.find((t) => t.path === state.activeEditorPath);
    if (tab) {
      tab.text = ta.value;
      tab.dirty = tab.text !== tab.savedText;
      renderEditorTabsBar();
    }
  });
}

function loadMonaco() {
  if (state.editor || state.editorLoading) return;
  const host = $('#monaco');
  if (!host) return;
  host.innerHTML = '<div class="loading">Loading Monaco Editor…</div>';
  state.editorLoading = true;
  ensureMonacoLoaded(
    () => {
      state.editorLoading = false;
      const mountEl = $('#monaco');
      if (!mountEl || state.editor) return;
      try {
        mountEl.innerHTML = '';
        state.editor = monaco.editor.create(mountEl, {
          value: '// Open a file from the left tree or press Ctrl+P to Quick Open.\n',
          language: 'javascript',
          theme: 'vs-dark',
          automaticLayout: true,
          minimap: { enabled: false },
          wordWrap: state.editorWordWrap ? 'on' : 'off',
          fontSize: 12,
          scrollBeyondLastLine: false,
        });
        state.editorReady = true;
        if ($('#editorState')) $('#editorState').textContent = state.editorSource;

        state.editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, saveActiveEditorFile);
        state.editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyP, openQuickOpenModal);

        state.editor.onDidChangeModelContent(() => {
          const tab = state.editorTabs.find((t) => t.path === state.activeEditorPath);
          if (tab && state.editor) {
            tab.text = state.editor.getValue();
            const dirty = tab.text !== tab.savedText;
            if (dirty !== tab.dirty) {
              tab.dirty = dirty;
              renderEditorTabsBar();
            }
          }
        });

        if (state.pendingOpenPath) {
          const p = state.pendingOpenPath;
          state.pendingOpenPath = null;
          openPathInEditor(p);
        } else if (state.activeEditorPath) {
          switchEditorTab(state.activeEditorPath);
        }
      } catch (err) {
        state.editor = null;
        mountFallbackEditor();
        if ($('#editorState')) $('#editorState').textContent = 'Fallback Editor';
        toast(`Monaco init fallback: ${err.message}`);
      }
    },
    () => {
      state.editorLoading = false;
      mountFallbackEditor();
      if ($('#editorState')) $('#editorState').textContent = 'Fallback Editor';
      toast('Monaco unavailable — using fallback editor');
    }
  );
}

function editorPage() {
  const active = state.editorTabs.find((t) => t.path === state.activeEditorPath);
  content.innerHTML = `
    <h1>Monaco Code Studio</h1>
    <p class="sub">Monaco Editor chạy offline từ vendor nội bộ (tự fallback CDN nếu cần), File Tree, Multi-Tab, Quick Open và 2-Column Diff.</p>

    <div class="toolbar">
      <input class="input" id="editPath" placeholder="~/projects/my-app/src/index.js" value="${esc(active?.path || '')}">
      <button class="btn" id="editOpen">Open</button>
      <button class="btn" id="editQuick">Quick Open</button>
      <button class="btn" id="editNew">New File</button>
      <button class="primary" id="editSave">Save (Ctrl+S)</button>
      <button class="btn" id="editFmt">Format</button>
      <button class="btn" id="editDiff">Git Diff</button>
      <button class="btn" id="editWrap">${state.editorWordWrap ? 'Wrap: ON' : 'Wrap: OFF'}</button>
      <span class="pill" id="editorState">${state.editorReady ? esc(state.editorSource) : 'Loading Monaco…'}</span>
    </div>

    <div class="studio-shell">
      <div class="tree-panel">
        <div class="row between">
          <strong style="font-size:11px">Explorer</strong>
          <button class="btn small-btn" id="treeHome">~/projects</button>
        </div>
        <small id="editorTreePath" class="mono muted" style="font-size:10px;margin-top:4px;overflow-wrap:anywhere">${esc(state.editorTreePath)}</small>
        <div class="tree-list" id="editorTreeList"></div>
      </div>

      <div>
        <div class="tab-bar" id="editorTabsBar"></div>
        <div class="editor" id="monaco"></div>
        <div class="code-status">
          <span id="editStatus">${active ? `${esc(active.path)} · ${fmt(active.size)}` : 'No file opened'}</span>
          <span>UTF-8 · Ctrl+S save · Ctrl+P find</span>
        </div>
      </div>
    </div>
  `;

  $('#editOpen').onclick = () => openPathInEditor($('#editPath').value);
  $('#editQuick').onclick = openQuickOpenModal;
  $('#editSave').onclick = saveActiveEditorFile;
  $('#editFmt').onclick = formatActiveCode;
  $('#editDiff').onclick = () => {
    const filePath = state.activeEditorPath || $('#editPath').value.trim();
    const m = filePath.match(/^(.*\/projects\/[^/]+)\/(.+)$/);
    if (!m) return toast('Open a file inside a ~/projects/<repo> workspace to view Git Diff');
    openMonacoDiffModal(m[1], m[2]);
  };
  $('#editNew').onclick = async () => {
    const p = await uiPrompt('Enter path for the new file:', pathJoin(state.editorTreePath, 'untitled.js'), {
      title: 'New File',
      label: 'File Path',
      confirmLabel: 'Create',
    });
    if (!p) return;
    try {
      await api('/api/write', { path: p, text: '' });
      await openPathInEditor(p);
      loadEditorTree(state.editorTreePath);
    } catch (err) {
      toast(err.message);
    }
  };
  $('#editWrap').onclick = () => {
    state.editorWordWrap = !state.editorWordWrap;
    $('#editWrap').textContent = state.editorWordWrap ? 'Wrap: ON' : 'Wrap: OFF';
    state.editor?.updateOptions({ wordWrap: state.editorWordWrap ? 'on' : 'off' });
  };
  $('#treeHome').onclick = () => loadEditorTree('~/projects');

  renderEditorTabsBar();
  loadEditorTree(state.editorTreePath);
  loadMonaco();
}

// ---------- PAGE: PROJECTS (SSE + DEVOPS + .ENV EDITOR + PREVIEW) ----------
async function openProjectEnvModal(projPath, projName) {
  try {
    const d = await api('/api/project/env?path=' + encodeURIComponent(projPath));
    let entries = d.entries.length ? d.entries : [{ key: 'PORT', value: '3000' }];
    let masked = true;

    const renderEnv = () => {
      modal(`
        <div class="row between" style="margin-bottom:10px">
          <h3>.env Editor · <span class="mono">${esc(projName)}</span></h3>
          <div class="row">
            <button class="btn small-btn" id="envMaskToggle">${masked ? 'Reveal Values' : 'Mask Values'}</button>
            <button class="btn small-btn" id="envAddRow">+ Variable</button>
          </div>
        </div>
        <p class="small mono">${esc(d.path)}</p>
        <div id="envRows" class="stack" style="margin:12px 0">
          ${entries
            .map(
              (item, idx) => `<div class="env-row" data-idx="${idx}">
                <input class="input mono env-k" placeholder="KEY" value="${esc(item.key)}">
                <input class="input mono env-v" type="${masked ? 'password' : 'text'}" placeholder="VALUE" value="${esc(item.value)}">
                <button class="btn small-btn danger env-del" data-idx="${idx}">×</button>
              </div>`
            )
            .join('')}
        </div>
        <button class="primary" id="envSave">Save .env</button>
      `);

      const syncFromDom = () => {
        entries = $$('.env-row').map((row) => ({
          key: row.querySelector('.env-k').value,
          value: row.querySelector('.env-v').value,
        }));
      };
      $('#envMaskToggle').onclick = () => {
        syncFromDom();
        masked = !masked;
        renderEnv();
      };
      $('#envAddRow').onclick = () => {
        syncFromDom();
        entries.push({ key: '', value: '' });
        renderEnv();
      };
      $$('.env-del').forEach((b) => {
        b.onclick = () => {
          syncFromDom();
          entries.splice(Number(b.dataset.idx), 1);
          renderEnv();
        };
      });
      $('#envSave').onclick = async () => {
        syncFromDom();
        try {
          await api('/api/project/env', { path: projPath, entries });
          closeModal();
          toast('.env saved');
          projectsPage();
        } catch (err) {
          toast(err.message);
        }
      };
    };

    renderEnv();
  } catch (err) {
    toast(err.message);
  }
}

function openRuntimeStreamModal(id, url) {
  modal(`
    <div class="row between" style="margin-bottom:10px">
      <h3>Live Runtime Stream · <span class="mono">${esc(id)}</span></h3>
      <div class="row">
        ${url ? `<button class="btn small-btn" id="rtOpenPrev">Web Preview (${esc(url)})</button>` : ''}
        <span class="pill good" id="rtSseBadge">Streaming</span>
      </div>
    </div>
    <pre id="rtLiveOut" class="mono small" style="background:#070b12;border:1px solid #26364b;border-radius:10px;padding:12px;white-space:pre-wrap;height:62vh;overflow:auto;margin:0"></pre>
  `);

  if ($('#rtOpenPrev')) {
    $('#rtOpenPrev').onclick = () => openWebPreviewModal(id, url);
  }

  const outEl = $('#rtLiveOut');
  const es = new EventSource('/api/runtimes/stream?id=' + encodeURIComponent(id));
  state.activeModalStream = es;

  es.addEventListener('init', (e) => {
    const d = JSON.parse(e.data);
    outEl.textContent = d.text || '';
    outEl.scrollTop = outEl.scrollHeight;
  });
  es.addEventListener('data', (e) => {
    const d = JSON.parse(e.data);
    outEl.textContent += d.text || '';
    if (outEl.textContent.length > 40000) outEl.textContent = outEl.textContent.slice(-30000);
    outEl.scrollTop = outEl.scrollHeight;
  });
  es.addEventListener('exit', (e) => {
    const d = JSON.parse(e.data);
    outEl.textContent += `\n[process exited: code ${d.code}]\n`;
    if ($('#rtSseBadge')) {
      $('#rtSseBadge').textContent = `Exited (${d.code})`;
      $('#rtSseBadge').className = 'pill warn';
    }
    es.close();
    state.activeModalStream = null;
  });
}

function openWebPreviewModal(id, url) {
  modal(`
    <div class="row between" style="margin-bottom:10px">
      <h3>Web Preview · <span class="mono">${esc(id)}</span></h3>
      <div class="row">
        <a class="btn small-btn" href="${esc(url)}" target="_blank" rel="noopener">Open in New Tab ↗</a>
        <button class="btn small-btn" id="prevReload">Reload</button>
      </div>
    </div>
    <iframe id="prevFrame" class="preview-frame" src="${esc(url)}"></iframe>
  `);
  $('#prevReload').onclick = () => {
    const f = $('#prevFrame');
    if (f) f.src = url;
  };
}

async function projectsPage() {
  const [d, r] = await Promise.all([api('/api/projects'), api('/api/runtimes')]);
  content.innerHTML = `
    <h1>Project Manager</h1>
    <p class="sub">Workspace, Runtime, Script Runner, Dependency Installer, .env Editor và Web Preview.</p>

    <div class="card">
      <div class="row between">
        <h3>Create or clone project</h3>
        <span class="pill">${esc(d.root)}</span>
      </div>
      <div class="grid three">
        <div class="field">
          <label>Project name</label>
          <input class="input" id="newProject" placeholder="my-app">
        </div>
        <div class="field">
          <label>Starter template</label>
          <select id="newTemplate">
            <option value="node">Node.js HTTP Server</option>
            <option value="python">Python HTTP Server</option>
            <option value="static">Static HTML</option>
            <option value="basic">Empty Workspace</option>
          </select>
        </div>
        <div class="field">
          <label>Git URL (HTTPS or SSH)</label>
          <input class="input" id="cloneUrl" placeholder="https://github.com/user/repo.git">
        </div>
      </div>
      <div class="row" style="margin-top:12px">
        <button class="primary" id="createProject">Create project</button>
        <button class="btn" id="cloneProject">Clone (Live Progress)</button>
      </div>
    </div>

    <div class="card" style="margin-top:14px">
      <h3>Workspaces (${d.items.length})</h3>
      <div class="list">
        ${
          d.items
            .map(
              (x) => `<div class="list-item">
                <span>📁</span>
                <div class="grow">
                  <strong>${esc(x.name)} ${x.hasEnv ? '<span class="pill good">.env</span>' : ''}</strong>
                  <small>${esc(x.path)} · ${x.git ? 'Git repo' : 'Local'} · ${x.profiles.length ? x.profiles.join(', ') : 'no profile'}</small>
                  ${
                    x.scripts?.length
                      ? `<div class="row" style="margin-top:6px">${x.scripts
                          .map((sc) => `<button class="btn small-btn run-npm-script" data-path="${esc(x.path)}" data-script="${esc(sc)}">▶ ${esc(sc)}</button>`)
                          .join('')}</div>`
                      : ''
                  }
                </div>
                <select class="input runtime-profile" data-path="${esc(x.path)}" style="max-width:105px;padding:7px">
                  ${['node', 'python', 'php', 'go', 'static']
                    .map((p) => `<option value="${p}" ${p === x.defaultProfile ? 'selected' : ''}>${p.toUpperCase()}</option>`)
                    .join('')}
                </select>
                <input class="input runtime-port" data-path="${esc(x.path)}" placeholder="Auto port" style="max-width:90px;padding:7px">
                <button class="primary run-project" data-path="${esc(x.path)}">Run</button>
                ${x.profiles.includes('node') ? `<button class="btn small-btn dev-task" data-path="${esc(x.path)}" data-mode="npm-install">npm i</button>` : ''}
                ${x.hasRequirements ? `<button class="btn small-btn dev-task" data-path="${esc(x.path)}" data-mode="pip-install">pip i</button>` : ''}
                <button class="btn small-btn open-proj-env" data-path="${esc(x.path)}" data-name="${esc(x.name)}">.env</button>
                <button class="btn small-btn open-proj-code" data-path="${esc(x.path)}">Code</button>
                <button class="btn small-btn open-proj-git" data-path="${esc(x.path)}">Git</button>
                <button class="btn small-btn open-proj-term" data-path="${esc(x.path)}">Shell</button>
                <button class="btn small-btn danger del-project" data-path="${esc(x.path)}" data-name="${esc(x.name)}">Del</button>
              </div>`
            )
            .join('') || '<div class="empty">No projects yet. Create your first workspace.</div>'
        }
      </div>
    </div>

    <div class="card" style="margin-top:14px">
      <div class="row between">
        <h3>Running processes</h3>
        <button class="btn small-btn" id="refreshRuntimes">Refresh</button>
      </div>
      <div class="list">
        ${
          r.items
            .map(
              (x) => `<div class="list-item">
                <div class="grow">
                  <strong>${esc(x.id)} · ${esc(x.profile)}</strong>
                  <small>PID ${x.pid} · ${esc(x.url || '')} · Started ${date(x.startedAt)}</small>
                  <small class="mono">${esc(x.output.slice(-300))}</small>
                </div>
                <button class="primary small-btn stream-rt-log" data-id="${esc(x.id)}" data-url="${esc(x.url || '')}">Live Log</button>
                ${x.url ? `<button class="btn small-btn prev-rt" data-id="${esc(x.id)}" data-url="${esc(x.url)}">Preview</button>` : ''}
                <button class="btn small-btn danger stop-project" data-id="${esc(x.id)}">Stop</button>
              </div>`
            )
            .join('') || '<div class="empty">No project process running.</div>'
        }
      </div>
    </div>
  `;

  $('#createProject').onclick = async () => {
    try {
      await api('/api/project/create', { name: $('#newProject').value, template: $('#newTemplate').value });
      toast('Project created');
      projectsPage();
    } catch (err) {
      toast(err.message);
    }
  };
  $('#cloneProject').onclick = async () => {
    try {
      const task = await api('/api/project/clone-stream', { url: $('#cloneUrl').value, name: $('#newProject').value });
      openTaskStreamModal(task.id, task.label, () => projectsPage());
    } catch (err) {
      toast(err.message);
    }
  };
  $('#refreshRuntimes').onclick = projectsPage;

  $$('.dev-task').forEach((b) => {
    b.onclick = async () => {
      try {
        const task = await api('/api/project/task', { path: b.dataset.path, mode: b.dataset.mode });
        openTaskStreamModal(task.id, task.label);
      } catch (err) {
        toast(err.message);
      }
    };
  });
  $$('.run-npm-script').forEach((b) => {
    b.onclick = async () => {
      try {
        const task = await api('/api/project/task', { path: b.dataset.path, mode: 'npm-script', script: b.dataset.script });
        openTaskStreamModal(task.id, task.label);
      } catch (err) {
        toast(err.message);
      }
    };
  });
  $$('.open-proj-env').forEach((b) => {
    b.onclick = () => openProjectEnvModal(b.dataset.path, b.dataset.name);
  });

  $$('.run-project').forEach((b) => {
    b.onclick = async () => {
      try {
        const p = b.dataset.path;
        const profile = document.querySelector(`.runtime-profile[data-path="${CSS.escape(p)}"]`).value;
        const port = document.querySelector(`.runtime-port[data-path="${CSS.escape(p)}"]`).value.trim();
        const res = await api('/api/project/run', { path: p, profile, port: port || undefined });
        toast(`Started PID ${res.pid} on port ${res.port}`);
        projectsPage();
      } catch (err) {
        toast(err.message);
      }
    };
  });
  $$('.stop-project').forEach((b) => {
    b.onclick = async () => {
      try {
        await api('/api/project/stop', { id: b.dataset.id });
        toast('Stop signal sent');
        setTimeout(projectsPage, 400);
      } catch (err) {
        toast(err.message);
      }
    };
  });
  $$('.stream-rt-log').forEach((b) => {
    b.onclick = () => openRuntimeStreamModal(b.dataset.id, b.dataset.url);
  });
  $$('.prev-rt').forEach((b) => {
    b.onclick = () => openWebPreviewModal(b.dataset.id, b.dataset.url);
  });
  $$('.open-proj-code').forEach((b) => {
    b.onclick = () => {
      state.editorTreePath = b.dataset.path;
      setPage('editor');
    };
  });
  $$('.open-proj-git').forEach((b) => {
    b.onclick = () => {
      state.currentGitPath = b.dataset.path;
      setPage('git');
    };
  });
  $$('.open-proj-term').forEach((b) => {
    b.onclick = () => {
      const tab = createTermTab(b.dataset.path, null, b.dataset.path.split('/').pop());
      if (tab) setPage('terminal');
    };
  });
  $$('.del-project').forEach((b) => {
    b.onclick = async () => {
      if (!(await uiConfirm(`Delete project "${b.dataset.name}" permanently?`, { title: 'Delete Project', confirmLabel: 'Delete', danger: true }))) return;
      try {
        await api('/api/project/delete', { path: b.dataset.path, name: b.dataset.name });
        toast('Project deleted');
        projectsPage();
      } catch (err) {
        toast(err.message);
      }
    };
  });
}

// ---------- PAGE: GIT STUDIO ----------
async function openSshKeyModal() {
  try {
    let st = await api('/api/git/ssh-key');
    const renderSsh = () => {
      modal(`
        <h3>Termux Git SSH Key (Ed25519)</h3>
        <p class="small">Dùng khóa công khai này để thêm vào GitHub/GitLab Deploy Keys hoặc Account SSH Keys.</p>
        ${
          st.exists
            ? `<pre class="mono small" style="background:#070b12;padding:12px;border-radius:8px;white-space:pre-wrap;overflow-wrap:anywhere">${esc(st.publicKey)}</pre>
               <button class="primary" id="copySshPub">Copy Public Key</button>`
            : `<p class="small warn">Chưa tìm thấy <code>~/.ssh/id_ed25519.pub</code>.</p>
               <button class="primary" id="genSshKey">Generate Ed25519 SSH Key</button>`
        }
      `);
      if ($('#copySshPub')) {
        $('#copySshPub').onclick = () => {
          navigator.clipboard?.writeText(st.publicKey);
          toast('Public key copied');
        };
      }
      if ($('#genSshKey')) {
        $('#genSshKey').onclick = async () => {
          st = await api('/api/git/ssh-key', { comment: 'termux-nexus' });
          toast('SSH key generated');
          renderSsh();
        };
      }
    };
    renderSsh();
  } catch (err) {
    toast(err.message);
  }
}

async function gitPage() {
  const projRes = await api('/api/projects');
  const repos = projRes.items.filter((x) => x.git);
  if (!state.currentGitPath && repos.length) state.currentGitPath = repos[0].path;

  content.innerHTML = `
    <h1>Git Studio</h1>
    <p class="sub">Git GUI với Diff 2 cột Monaco, Stream tiến độ Fetch/Pull/Push và SSH Key Helper.</p>

    <div class="toolbar">
      <select id="gitRepoSelect" style="max-width:220px">
        <option value="">-- Choose project --</option>
        ${projRes.items
          .map((x) => `<option value="${esc(x.path)}" ${x.path === state.currentGitPath ? 'selected' : ''}>${esc(x.name)} ${x.git ? '(git)' : '(no git)'}</option>`)
          .join('')}
      </select>
      <input class="input" id="gitPath" placeholder="~/projects/my-app" value="${esc(state.currentGitPath)}">
      <button class="primary" id="gitStatus">Status</button>
      <button class="btn" id="gitInit">git init</button>
      <button class="btn" data-git="log">History</button>
      <button class="btn" data-git="branches">Branches</button>
      <button class="btn" data-git="diff">Diff</button>
      <button class="btn" data-git="diff-staged">Staged Diff</button>
      <button class="btn" data-git="remotes">Remotes</button>
      <button class="btn" data-git-stream="fetch">Fetch</button>
      <button class="btn" data-git-stream="pull">Pull FF-only</button>
      <button class="btn" data-git-stream="push">Push</button>
      <button class="btn" id="gitSshBtn">SSH Key</button>
    </div>

    <div class="grid two">
      <div class="card">
        <div class="row between">
          <h3>Working Tree Changes</h3>
          <div class="row">
            <button class="btn small-btn" id="gitStageAll">Stage All</button>
            <button class="btn small-btn" id="gitUnstageAll">Unstage All</button>
          </div>
        </div>
        <div id="gitTreeList" class="list" style="margin-bottom:14px">
          <div class="small">Click Status to inspect changed files.</div>
        </div>
        <div class="field">
          <label>Commit message</label>
          <input class="input" id="gitMessage" placeholder="feat: describe your change">
        </div>
        <button class="primary" id="gitCommit" style="margin-top:10px">Commit staged</button>
      </div>

      <div class="card">
        <h3>Branch &amp; Stash Operations</h3>
        <div class="field">
          <label>Branch name</label>
          <input class="input" id="gitBranch" placeholder="feature/new-ui">
        </div>
        <div class="row" style="margin-top:10px">
          <button class="btn" id="gitBranchCreate">Create &amp; switch</button>
          <button class="btn" id="gitCheckout">Checkout</button>
          <button class="btn" id="gitStash">Stash</button>
          <button class="btn" id="gitStashPop">Stash Pop</button>
        </div>
        <div class="field" style="margin-top:14px">
          <label>Inspect commit hash</label>
          <div class="row">
            <input class="input" id="gitCommitRef" placeholder="HEAD or short hash">
            <button class="btn" id="gitShowCommit">Show</button>
          </div>
        </div>
      </div>
    </div>

    <div class="card" style="margin-top:14px">
      <h3 id="gitTitle">Git output</h3>
      <pre class="mono" id="gitOutput" style="white-space:pre-wrap;overflow-wrap:anywhere;color:#b9c9dc;font-size:11px;max-height:380px;overflow:auto">Select a repository and click Status.</pre>
    </div>
  `;

  async function refreshPorcelain() {
    const p = $('#gitPath').value.trim();
    if (!p) return;
    state.currentGitPath = p;
    try {
      const res = await api('/api/git', { path: p, action: 'status-porcelain' });
      const parsed = res.parsed || { files: [] };
      const treeEl = $('#gitTreeList');
      if (!parsed.files.length) {
        treeEl.innerHTML = `<div class="small green">Clean working tree (${esc(parsed.branchLine || 'HEAD')})</div>`;
      } else {
        treeEl.innerHTML = parsed.files
          .map(
            (f) => `<div class="list-item">
              <span class="pill ${f.staged ? 'good' : 'warn'}">${esc(f.code)}</span>
              <div class="grow"><strong class="mono">${esc(f.file)}</strong></div>
              ${f.staged ? `<button class="btn small-btn git-f-unstage" data-file="${esc(f.file)}">Unstage</button>` : `<button class="btn small-btn git-f-stage" data-file="${esc(f.file)}">Stage</button>`}
              <button class="btn small-btn git-f-2col" data-file="${esc(f.file)}">2-Col Diff</button>
              <button class="btn small-btn git-f-diff" data-file="${esc(f.file)}">Patch</button>
              ${!f.untracked ? `<button class="btn small-btn danger git-f-discard" data-file="${esc(f.file)}">Discard</button>` : ''}
            </div>`
          )
          .join('');
        $$('.git-f-stage').forEach((b) => (b.onclick = () => runGit('stage', { file: b.dataset.file }, true)));
        $$('.git-f-unstage').forEach((b) => (b.onclick = () => runGit('unstage', { file: b.dataset.file }, true)));
        $$('.git-f-2col').forEach((b) => (b.onclick = () => openMonacoDiffModal(p, b.dataset.file)));
        $$('.git-f-diff').forEach((b) => (b.onclick = () => runGit('diff-file', { file: b.dataset.file }, false)));
        $$('.git-f-discard').forEach((b) => {
          b.onclick = async () => {
            if (await uiConfirm(`Discard unstaged changes to ${b.dataset.file}?`, { title: 'Discard Changes', confirmLabel: 'Discard', danger: true })) {
              runGit('discard', { file: b.dataset.file }, true);
            }
          };
        });
      }
      $('#gitTitle').textContent = `Git status · ${parsed.branchLine || ''}`;
      $('#gitOutput').textContent = res.output || '(clean)';
    } catch (err) {
      $('#gitTreeList').innerHTML = `<div class="small red">${esc(err.message)}</div>`;
    }
  }

  async function runGit(action, extra = {}, refreshAfter = false) {
    try {
      const p = $('#gitPath').value.trim();
      state.currentGitPath = p;
      const d = await api('/api/git', { path: p, action, ...extra });
      $('#gitTitle').textContent = 'Git ' + action;
      $('#gitOutput').textContent = d.output || '(no output)';
      if (refreshAfter) refreshPorcelain();
    } catch (err) {
      toast(err.message);
    }
  }

  $('#gitRepoSelect').onchange = () => {
    $('#gitPath').value = $('#gitRepoSelect').value;
    state.currentGitPath = $('#gitRepoSelect').value;
    if (state.currentGitPath) refreshPorcelain();
  };
  $('#gitStatus').onclick = refreshPorcelain;
  $('#gitInit').onclick = () => runGit('init', {}, true);
  $('#gitSshBtn').onclick = openSshKeyModal;
  $$('[data-git]').forEach((b) => (b.onclick = () => runGit(b.dataset.git)));
  $$('[data-git-stream]').forEach((b) => {
    b.onclick = async () => {
      try {
        const p = $('#gitPath').value.trim();
        const task = await api('/api/git/stream', { path: p, action: b.dataset.gitStream });
        openTaskStreamModal(task.id, task.label, () => refreshPorcelain());
      } catch (err) {
        toast(err.message);
      }
    };
  });
  $('#gitStageAll').onclick = () => runGit('stage', { all: true }, true);
  $('#gitUnstageAll').onclick = () => runGit('unstage', { all: true }, true);
  $('#gitCommit').onclick = () => runGit('commit', { message: $('#gitMessage').value }, true);
  $('#gitBranchCreate').onclick = () => runGit('branch-create', { branch: $('#gitBranch').value }, true);
  $('#gitCheckout').onclick = () => runGit('checkout', { branch: $('#gitBranch').value }, true);
  $('#gitStash').onclick = () => runGit('stash', {}, true);
  $('#gitStashPop').onclick = () => runGit('stash-pop', {}, true);
  $('#gitShowCommit').onclick = () => runGit('show', { ref: $('#gitCommitRef').value || 'HEAD' });

  if (state.currentGitPath) refreshPorcelain();
}

// ---------- PAGE: FILE MANAGER (RAW STREAM + BATCH + SQLITE + TAIL -F) ----------
function uploadFilesRaw(fileList, targetDir) {
  const files = [...(fileList || [])];
  if (!files.length) return;
  const barWrap = $('#uploadProgWrap');
  const barFill = $('#uploadProgBar');
  const barText = $('#uploadProgText');
  if (barWrap) barWrap.classList.remove('hidden');

  let index = 0;
  const next = () => {
    if (index >= files.length) {
      toast(`Uploaded ${files.length} file(s)`);
      filesPage();
      return;
    }
    const file = files[index++];
    const xhr = new XMLHttpRequest();
    const url = `/api/upload/raw?dir=${encodeURIComponent(targetDir)}&name=${encodeURIComponent(file.name)}`;
    xhr.open('POST', url, true);
    xhr.withCredentials = true;

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && barFill && barText) {
        const pct = Math.round((ev.loaded / ev.total) * 100);
        barFill.style.width = `${pct}%`;
        barText.textContent = `Uploading ${file.name} (${index}/${files.length}): ${pct}% (${fmt(ev.loaded)} / ${fmt(ev.total)})`;
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) next();
      else {
        let msg = `Upload failed (${xhr.status})`;
        try {
          msg = JSON.parse(xhr.responseText).error || msg;
        } catch {}
        toast(msg);
      }
    };
    xhr.onerror = () => toast(`Network error uploading ${file.name}`);
    xhr.send(file);
  };
  next();
}

async function filesPage() {
  const d = await api('/api/files?path=' + encodeURIComponent(state.currentFilePath));
  state.currentFilePath = d.path;
  const currentSet = new Set(d.items.map((x) => x.path));
  for (const p of [...state.selectedFiles]) {
    if (!currentSet.has(p)) state.selectedFiles.delete(p);
  }

  const segments = d.path.split('/').filter(Boolean);
  const crumbs = [{ label: '/', path: '/' }];
  let acc = '';
  for (const seg of segments) {
    acc += '/' + seg;
    crumbs.push({ label: seg, path: acc });
  }

  const isSqliteExt = (ext) => ['.db', '.sqlite', '.sqlite3'].includes(ext);

  content.innerHTML = `
    <h1>File Manager</h1>
    <p class="sub">Upload nhị phân dạng stream, Batch Ops, SQLite Inspector và Live Log Tailer.</p>

    <div class="toolbar">
      <input class="input" id="filePath" value="${esc(d.path)}">
      <button class="primary" id="fileGo">Go</button>
      <button class="btn" id="fileUp">Parent</button>
      <button class="btn" id="fileNewFolder">+ Folder</button>
      <button class="btn" id="fileNewFile">+ File</button>
      <button class="btn" id="fileUploadBtn">Upload Files</button>
      <input type="file" id="fileUploadInput" multiple hidden>
      <button class="btn" id="fileSelectAll">Select All</button>
      <button class="btn" id="fileViewToggle">${state.fileViewMode === 'grid' ? 'List View' : 'Grid View'}</button>
    </div>

    <div class="breadcrumbs">
      ${crumbs.map((c) => `<button class="crumb-btn" data-crumb="${esc(c.path)}">${esc(c.label)}</button>`).join('<span class="muted">/</span>')}
    </div>

    <div class="dropzone" id="dropzone">
      Kéo thả tệp vào đây hoặc bấm <b>Upload Files</b> để tải lên dạng Binary Stream.
      <div id="uploadProgWrap" class="hidden" style="margin-top:8px">
        <div class="small" id="uploadProgText">Uploading…</div>
        <div class="bar"><i id="uploadProgBar" style="width:0%"></i></div>
      </div>
    </div>

    <div id="batchBar" class="batch-bar ${state.selectedFiles.size ? '' : 'hidden'}">
      <strong class="small accent" id="batchCount">${state.selectedFiles.size} selected</strong>
      <button class="btn small-btn" id="batchMove">Move to…</button>
      <button class="btn small-btn" id="batchCopy">Copy to…</button>
      <button class="btn small-btn" id="batchArchive">Archive (.tar.gz)</button>
      <button class="btn small-btn danger" id="batchDelete">Delete Selected</button>
      <button class="btn small-btn" id="batchClear">Clear</button>
    </div>

    <div class="card" style="margin-bottom:14px">
      <div class="row">
        <input class="input" id="fileSearchQ" placeholder="Search files or text inside current folder…" style="max-width:340px">
        <select id="fileSearchMode" style="max-width:140px">
          <option value="name">By Name</option>
          <option value="content">Inside Files</option>
        </select>
        <button class="btn" id="fileSearchRun">Search</button>
      </div>
      <div id="fileSearchResults" style="margin-top:10px"></div>
    </div>

    <div class="card">
      ${
        state.fileViewMode === 'grid'
          ? `<div class="file-grid">${
              d.items
                .map((x) => {
                  const sel = state.selectedFiles.has(x.path);
                  return `<div class="file-tile ${sel ? 'selected' : ''}">
                    <input type="checkbox" class="file-check" data-sel="${esc(x.path)}" ${sel ? 'checked' : ''}>
                    <div class="file-click" data-name="${esc(x.name)}" data-dir="${x.dir}" data-ext="${esc(x.ext)}">
                      <div class="file-thumb">${x.dir ? '📁' : isSqliteExt(x.ext) ? '🗄' : x.link ? '🔗' : '📄'}</div>
                      <strong>${esc(x.name)}</strong>
                      <small class="small">${x.dir ? 'Directory' : fmt(x.size)} · ${esc(x.mode)}</small>
                    </div>
                    <div class="tile-actions">
                      ${!x.dir && isSqliteExt(x.ext) ? `<button data-f-sql="${esc(x.path)}">SQLite</button>` : ''}
                      ${!x.dir && !isSqliteExt(x.ext) ? `<button data-f-tail="${esc(x.path)}">Tail</button>` : ''}
                      ${!x.dir ? `<button data-f-dl="${esc(x.path)}" data-f-name="${esc(x.name)}">DL</button>` : ''}
                      <button data-f-ren="${esc(x.path)}" data-f-name="${esc(x.name)}">Ren</button>
                      <button data-f-cp="${esc(x.path)}" data-f-name="${esc(x.name)}">Copy</button>
                      <button data-f-arc="${esc(x.path)}" data-f-name="${esc(x.name)}">Zip</button>
                      <button data-f-del="${esc(x.path)}" data-f-name="${esc(x.name)}">Del</button>
                    </div>
                  </div>`;
                })
                .join('') || '<div class="empty">Empty directory</div>'
            }</div>`
          : `<div class="table-wrap"><table class="table">
              <thead><tr><th>SEL</th><th>NAME</th><th>SIZE</th><th>MODE</th><th>MODIFIED</th><th>ACTIONS</th></tr></thead>
              <tbody>${
                d.items
                  .map((x) => {
                    const sel = state.selectedFiles.has(x.path);
                    return `<tr>
                      <td><input type="checkbox" class="row-check" data-sel="${esc(x.path)}" ${sel ? 'checked' : ''}></td>
                      <td><button class="btn small-btn file-click" data-name="${esc(x.name)}" data-dir="${x.dir}" data-ext="${esc(x.ext)}">${x.dir ? '📁' : isSqliteExt(x.ext) ? '🗄' : '📄'} ${esc(x.name)}</button></td>
                      <td>${x.dir ? '—' : fmt(x.size)}</td>
                      <td class="mono">${esc(x.mode)}</td>
                      <td>${date(x.mtime)}</td>
                      <td class="row">
                        ${!x.dir && isSqliteExt(x.ext) ? `<button class="btn small-btn" data-f-sql="${esc(x.path)}">SQLite</button>` : ''}
                        ${!x.dir && !isSqliteExt(x.ext) ? `<button class="btn small-btn" data-f-tail="${esc(x.path)}">Tail</button>` : ''}
                        ${!x.dir ? `<button class="btn small-btn" data-f-dl="${esc(x.path)}" data-f-name="${esc(x.name)}">Download</button>` : ''}
                        <button class="btn small-btn" data-f-ren="${esc(x.path)}" data-f-name="${esc(x.name)}">Rename</button>
                        <button class="btn small-btn danger" data-f-del="${esc(x.path)}" data-f-name="${esc(x.name)}">Delete</button>
                      </td>
                    </tr>`;
                  })
                  .join('') || '<tr><td colspan="6" class="empty">Empty directory</td></tr>'
              }</tbody>
            </table></div>`
      }
    </div>
  `;

  function updateBatchUi() {
    const bar = $('#batchBar');
    if (bar) bar.classList.toggle('hidden', state.selectedFiles.size === 0);
    if ($('#batchCount')) $('#batchCount').textContent = `${state.selectedFiles.size} selected`;
  }

  $$('[data-sel]').forEach((cb) => {
    cb.onchange = () => {
      if (cb.checked) state.selectedFiles.add(cb.dataset.sel);
      else state.selectedFiles.delete(cb.dataset.sel);
      cb.closest('.file-tile')?.classList.toggle('selected', cb.checked);
      updateBatchUi();
    };
  });

  $('#fileSelectAll').onclick = () => {
    const allSelected = d.items.length > 0 && d.items.every((x) => state.selectedFiles.has(x.path));
    if (allSelected) state.selectedFiles.clear();
    else d.items.forEach((x) => state.selectedFiles.add(x.path));
    filesPage();
  };

  $('#batchClear').onclick = () => {
    state.selectedFiles.clear();
    filesPage();
  };
  $('#batchDelete').onclick = async () => {
    const paths = [...state.selectedFiles];
    if (!(await uiConfirm(`Delete ${paths.length} selected item(s) permanently?`, { title: 'Batch Delete', confirmLabel: 'Delete', danger: true }))) return;
    try {
      await api('/api/files/batch', { action: 'delete', paths });
      state.selectedFiles.clear();
      toast('Deleted selected items');
      filesPage();
    } catch (err) {
      toast(err.message);
    }
  };
  $('#batchMove').onclick = async () => {
    const dest = await uiPrompt('Move selected items to directory:', d.path, { title: 'Batch Move', label: 'Destination Directory' });
    if (!dest) return;
    try {
      await api('/api/files/batch', { action: 'move', paths: [...state.selectedFiles], destination: dest });
      state.selectedFiles.clear();
      toast('Moved selected items');
      filesPage();
    } catch (err) {
      toast(err.message);
    }
  };
  $('#batchCopy').onclick = async () => {
    const dest = await uiPrompt('Copy selected items to directory:', d.path, { title: 'Batch Copy', label: 'Destination Directory' });
    if (!dest) return;
    try {
      await api('/api/files/batch', { action: 'copy', paths: [...state.selectedFiles], destination: dest });
      state.selectedFiles.clear();
      toast('Copied selected items');
      filesPage();
    } catch (err) {
      toast(err.message);
    }
  };
  $('#batchArchive').onclick = async () => {
    const label = await uiPrompt('Enter archive label:', 'selection', { title: 'Archive Selection', label: 'Label' });
    if (!label) return;
    try {
      const r = await api('/api/files/batch', { action: 'archive', paths: [...state.selectedFiles], label, format: 'tar.gz' });
      state.selectedFiles.clear();
      toast(`Created archive ${r.archive?.name || ''}`);
      filesPage();
    } catch (err) {
      toast(err.message);
    }
  };

  const dz = $('#dropzone');
  dz.ondragover = (e) => {
    e.preventDefault();
    dz.classList.add('dragover');
  };
  dz.ondragleave = () => dz.classList.remove('dragover');
  dz.ondrop = (e) => {
    e.preventDefault();
    dz.classList.remove('dragover');
    uploadFilesRaw(e.dataTransfer?.files, d.path);
  };

  $$('[data-crumb]').forEach((b) => {
    b.onclick = () => {
      state.currentFilePath = b.dataset.crumb;
      filesPage();
    };
  });
  $('#fileGo').onclick = () => {
    state.currentFilePath = $('#filePath').value;
    filesPage();
  };
  $('#filePath').onkeydown = (e) => {
    if (e.key === 'Enter') $('#fileGo').click();
  };
  $('#fileUp').onclick = () => {
    state.currentFilePath = d.parent;
    filesPage();
  };
  $('#fileViewToggle').onclick = () => {
    state.fileViewMode = state.fileViewMode === 'grid' ? 'list' : 'grid';
    filesPage();
  };
  $('#fileNewFolder').onclick = async () => {
    const n = await uiPrompt('Enter new folder name:', '', { title: 'New Folder', label: 'Folder Name', placeholder: 'my-folder' });
    if (!n) return;
    try {
      await api('/api/mkdir', { path: pathJoin(d.path, n) });
      filesPage();
    } catch (err) {
      toast(err.message);
    }
  };
  $('#fileNewFile').onclick = async () => {
    const n = await uiPrompt('Enter new file name:', '', { title: 'New File', label: 'File Name', placeholder: 'index.js' });
    if (!n) return;
    const target = pathJoin(d.path, n);
    try {
      await api('/api/write', { path: target, text: '' });
      state.pendingOpenPath = target;
      setPage('editor');
    } catch (err) {
      toast(err.message);
    }
  };
  $('#fileUploadBtn').onclick = () => $('#fileUploadInput').click();
  $('#fileUploadInput').onchange = (e) => uploadFilesRaw(e.target.files, d.path);

  $('#fileSearchRun').onclick = async () => {
    const q = $('#fileSearchQ').value.trim();
    const mode = $('#fileSearchMode').value;
    if (!q) return;
    $('#fileSearchResults').innerHTML = '<div class="small">Searching…</div>';
    try {
      const res = await api(
        `/api/search?path=${encodeURIComponent(d.path)}&q=${encodeURIComponent(q)}&mode=${encodeURIComponent(mode)}`
      );
      if (!res.matches.length) {
        $('#fileSearchResults').innerHTML = `<div class="small">No matches across ${res.scanned} entries.</div>`;
        return;
      }
      $('#fileSearchResults').innerHTML = `<div class="list">${res.matches
        .map(
          (m) => `<div class="list-item">
            <div class="grow">
              <strong class="mono">${esc(m.path)}${m.line ? ':' + m.line : ''}</strong>
              ${m.snippet ? `<small class="mono">${esc(m.snippet)}</small>` : ''}
            </div>
            <button class="btn small-btn search-open" data-path="${esc(m.path)}" data-dir="${m.dir}">${m.dir ? 'Open Dir' : 'Edit'}</button>
          </div>`
        )
        .join('')}</div>`;
      $$('.search-open').forEach((btn) => {
        btn.onclick = () => {
          if (btn.dataset.dir === 'true') {
            state.currentFilePath = btn.dataset.path;
            filesPage();
          } else {
            state.pendingOpenPath = btn.dataset.path;
            setPage('editor');
          }
        };
      });
    } catch (err) {
      $('#fileSearchResults').innerHTML = `<div class="small red">${esc(err.message)}</div>`;
    }
  };
  $('#fileSearchQ').onkeydown = (e) => {
    if (e.key === 'Enter') $('#fileSearchRun').click();
  };

  $$('.file-click').forEach((el) => {
    el.onclick = () => {
      const p = pathJoin(d.path, el.dataset.name);
      if (el.dataset.dir === 'true') {
        state.currentFilePath = p;
        filesPage();
      } else if (isSqliteExt(el.dataset.ext)) {
        openSqliteModal(p);
      } else {
        state.pendingOpenPath = p;
        setPage('editor');
      }
    };
  });
  $$('[data-f-sql]').forEach((b) => {
    b.onclick = () => openSqliteModal(b.dataset.fSql);
  });
  $$('[data-f-tail]').forEach((b) => {
    b.onclick = () => openFileTailModal(b.dataset.fTail);
  });
  $$('[data-f-dl]').forEach((b) => {
    b.onclick = () => downloadWithAuth('/api/download?path=' + encodeURIComponent(b.dataset.fDl), b.dataset.fName).catch((e) => toast(e.message));
  });
  $$('[data-f-ren]').forEach((b) => {
    b.onclick = async () => {
      const nextName = await uiPrompt('Enter new name:', b.dataset.fName, { title: 'Rename', label: 'New Name' });
      if (!nextName || nextName === b.dataset.fName) return;
      try {
        await api('/api/rename', { from: b.dataset.fRen, to: pathJoin(d.path, nextName) });
        toast('Renamed');
        filesPage();
      } catch (err) {
        toast(err.message);
      }
    };
  });
  $$('[data-f-cp]').forEach((b) => {
    b.onclick = async () => {
      const copyName = await uiPrompt('Enter destination filename:', b.dataset.fName + '.copy', { title: 'Copy Item', label: 'Copy Name' });
      if (!copyName) return;
      try {
        await api('/api/copy', { from: b.dataset.fCp, to: pathJoin(d.path, copyName) });
        toast('Copied');
        filesPage();
      } catch (err) {
        toast(err.message);
      }
    };
  });
  $$('[data-f-arc]').forEach((b) => {
    b.onclick = async () => {
      try {
        const res = await api('/api/archive/create', { path: b.dataset.fArc, label: b.dataset.fName, format: 'tar.gz' });
        toast(`Archived as ${res.name}`);
      } catch (err) {
        toast(err.message);
      }
    };
  });
  $$('[data-f-del]').forEach((b) => {
    b.onclick = async () => {
      if (!(await uiConfirm(`Delete "${b.dataset.fName}"?`, { title: 'Delete Item', confirmLabel: 'Delete', danger: true }))) return;
      try {
        await api('/api/delete', { path: b.dataset.fDel });
        toast('Deleted');
        filesPage();
      } catch (err) {
        toast(err.message);
      }
    };
  });
}

// ---------- PAGE: MEDIA STUDIO ----------
async function mediaPage() {
  const d = await api('/api/media/list?path=' + encodeURIComponent(state.currentMediaPath));
  state.currentMediaPath = d.path;
  const visible = d.items.filter(
    (x) => x.dir || state.mediaFilter === 'all' || x.type === state.mediaFilter
  );

  content.innerHTML = `
    <h1>Media Studio</h1>
    <p class="sub">Xem ảnh, video, audio và PDF với streaming ticket tạm thời + ffprobe metadata.</p>

    <div class="toolbar">
      <input class="input" id="mediaPath" value="${esc(d.path)}">
      <button class="primary" id="mediaGo">Browse</button>
      <button class="btn" id="mediaUp">Parent</button>
      <button class="btn small-btn media-q" data-p="~/storage/shared">Shared</button>
      <button class="btn small-btn media-q" data-p="~/storage/dcim">DCIM</button>
      <button class="btn small-btn media-q" data-p="~/storage/downloads">Downloads</button>
    </div>

    <div class="row" style="margin-bottom:12px">
      ${['all', 'image', 'video', 'audio', 'document']
        .map((f) => `<button class="btn small-btn media-f ${state.mediaFilter === f ? 'active' : ''}" data-f="${f}">${f.toUpperCase()} (${f === 'all' ? d.items.filter((x) => !x.dir).length : d.counts?.[f] || 0})</button>`)
        .join('')}
    </div>

    <div class="file-grid">
      ${
        visible
          .map(
            (x) => `<div class="file-tile file-click media-item" data-path="${esc(x.path)}" data-type="${esc(x.type || '')}" data-dir="${x.dir}">
              <div class="file-thumb">${x.thumbnail ? `<img src="${esc(x.thumbnail)}" loading="lazy">` : x.type === 'video' ? '▶' : x.type === 'audio' ? '♫' : x.type === 'document' ? 'PDF' : '📁'}</div>
              <strong>${esc(x.name)}</strong>
              <small class="small">${x.dir ? 'Directory' : fmt(x.size)}</small>
            </div>`
          )
          .join('') || '<div class="empty">No matching media files in this directory.</div>'
      }
    </div>
  `;

  $('#mediaGo').onclick = () => {
    state.currentMediaPath = $('#mediaPath').value;
    mediaPage();
  };
  $('#mediaPath').onkeydown = (e) => {
    if (e.key === 'Enter') $('#mediaGo').click();
  };
  $('#mediaUp').onclick = () => {
    state.currentMediaPath = d.parent;
    mediaPage();
  };
  $$('.media-q').forEach((b) => {
    b.onclick = () => {
      state.currentMediaPath = b.dataset.p;
      mediaPage();
    };
  });
  $$('.media-f').forEach((b) => {
    b.onclick = () => {
      state.mediaFilter = b.dataset.f;
      mediaPage();
    };
  });
  $$('.media-item').forEach((el) => {
    el.onclick = () => {
      if (el.dataset.dir === 'true') {
        state.currentMediaPath = el.dataset.path;
        mediaPage();
      } else openMedia(el.dataset.path, el.dataset.type);
    };
  });
}

async function openMedia(p, type) {
  try {
    const d = await api('/api/media/ticket', { path: p });
    const u = d.url;
    let body = '';
    if (type === 'image') body = `<img class="media-preview" src="${esc(u)}">`;
    else if (type === 'video') body = `<video class="media-preview" controls playsinline src="${esc(u)}"></video>`;
    else if (type === 'audio') body = `<audio controls style="width:100%" src="${esc(u)}"></audio>`;
    else body = `<iframe class="media-preview" style="width:100%;height:68vh;border:0" src="${esc(u)}"></iframe>`;

    modal(`
      <h3>${esc(p.split('/').pop())}</h3>
      ${body}
      <p class="small">Preview ticket expires in 5 minutes.</p>
      <div class="row">
        <button class="btn" id="mediaInfo">Read metadata</button>
        <button class="btn" id="mediaDl">Download</button>
      </div>
      <pre id="mediaMeta" class="mono small" style="white-space:pre-wrap"></pre>
    `);

    $('#mediaInfo').onclick = async () => {
      try {
        const m = await api('/api/media/info', { path: p });
        $('#mediaMeta').textContent = JSON.stringify(m, null, 2);
      } catch (err) {
        toast(err.message);
      }
    };
    $('#mediaDl').onclick = () => downloadWithAuth('/api/download?path=' + encodeURIComponent(p), p.split('/').pop()).catch((e) => toast(e.message));
  } catch (err) {
    toast(err.message);
  }
}

// ---------- PAGE: ARCHIVES ----------
async function archivesPage() {
  const d = await api('/api/archives');
  content.innerHTML = `
    <h1>Archive Manager</h1>
    <p class="sub">Tạo, kiểm tra, tải xuống và giải nén an toàn ZIP / TAR.GZ.</p>

    <div class="card">
      <h3>Create archive</h3>
      <div class="grid three">
        <div class="field"><label>Source path</label><input class="input" id="arcPath" placeholder="~/projects/my-app"></div>
        <div class="field"><label>Archive label</label><input class="input" id="arcLabel" value="workspace"></div>
        <div class="field"><label>Format</label><select id="arcFormat"><option value="tar.gz">TAR.GZ</option><option value="zip">ZIP</option></select></div>
      </div>
      <button class="primary" id="arcCreate" style="margin-top:12px">Create archive</button>
    </div>

    <div class="card" style="margin-top:14px">
      <h3>Archives (${d.items.length})</h3>
      <div class="list">
        ${
          d.items
            .map(
              (x) => `<div class="list-item">
                <span>▦</span>
                <div class="grow">
                  <strong>${esc(x.name)}</strong>
                  <small>${fmt(x.size)} · ${date(x.modified)}</small>
                </div>
                <button class="btn inspect-arc" data-name="${esc(x.name)}">Inspect</button>
                <button class="btn extract-arc" data-name="${esc(x.name)}">Extract</button>
                <button class="btn dl-arc" data-name="${esc(x.name)}">Download</button>
                <button class="btn danger del-arc" data-name="${esc(x.name)}">Delete</button>
              </div>`
            )
            .join('') || '<div class="empty">No archives yet.</div>'
        }
      </div>
    </div>
  `;

  $('#arcCreate').onclick = async () => {
    try {
      const r = await api('/api/archive/create', { path: $('#arcPath').value, label: $('#arcLabel').value, format: $('#arcFormat').value });
      toast(`Created ${r.name}`);
      archivesPage();
    } catch (err) {
      toast(err.message);
    }
  };
  $$('.inspect-arc').forEach((b) => {
    b.onclick = async () => {
      try {
        const r = await api('/api/archive/inspect', { name: b.dataset.name });
        modal(`<h3>Archive contents · ${esc(r.name)}</h3><p class="small">${r.count} entries</p><pre class="mono small" style="white-space:pre-wrap;max-height:60vh;overflow:auto">${esc(r.entries.join('\n'))}</pre>`);
      } catch (err) {
        toast(err.message);
      }
    };
  });
  $$('.extract-arc').forEach((b) => {
    b.onclick = async () => {
      const dest = await uiPrompt('Destination directory (extracted into a new restored-* folder):', '~/nexus-extracted', { title: 'Extract Archive', label: 'Destination' });
      if (!dest) return;
      try {
        const r = await api('/api/archive/extract', { name: b.dataset.name, destination: dest });
        toast('Extracted to ' + r.path);
      } catch (err) {
        toast(err.message);
      }
    };
  });
  $$('.dl-arc').forEach((b) => {
    b.onclick = () => downloadWithAuth('/api/archive/download?name=' + encodeURIComponent(b.dataset.name), b.dataset.name).catch((e) => toast(e.message));
  });
  $$('.del-arc').forEach((b) => {
    b.onclick = async () => {
      if (!(await uiConfirm(`Delete archive "${b.dataset.name}"?`, { title: 'Delete Archive', confirmLabel: 'Delete', danger: true }))) return;
      try {
        await api('/api/archive/delete', { name: b.dataset.name });
        toast('Archive deleted');
        archivesPage();
      } catch (err) {
        toast(err.message);
      }
    };
  });
}

// ---------- PAGE: SYSTEM MONITOR ----------
async function monitorPage() {
  const [m, procs, ports] = await Promise.all([api('/api/metrics'), api('/api/processes'), api('/api/ports')]);
  const mem = m.memory || {};
  const disk = m.disk || {};
  const mp = mem.total ? Math.round((mem.used / mem.total) * 100) : 0;
  const dp = disk.total ? Math.round((disk.used / disk.total) * 100) : 0;
  const load1 = Number(m.load?.[0] || 0);
  state.metricHistory.mem.push(mp);
  state.metricHistory.load.push(load1);
  if (state.metricHistory.mem.length > 40) state.metricHistory.mem.shift();
  if (state.metricHistory.load.length > 40) state.metricHistory.load.shift();

  content.innerHTML = `
    <div class="row between">
      <div>
        <h1>System Monitor</h1>
        <p class="sub">RAM, Storage, CPU Load, Processes và TCP Sockets.</p>
      </div>
      <div class="row">
        <button class="btn" id="monLive">${state.monitorTimer ? 'Live: ON (3s)' : 'Live: OFF'}</button>
        <button class="primary" id="monRefresh">Refresh</button>
      </div>
    </div>

    <div class="grid two">
      <div class="card">
        <h3>Memory (${mp}%)</h3>
        <div class="stat-value accent">${fmt(mem.used)}</div>
        <div class="bar"><i style="width:${mp}%"></i></div>
        <p class="small">Available ${fmt(mem.available)} · Total ${fmt(mem.total)}</p>
        ${sparklineSvg(state.metricHistory.mem, '#54e0d1', 100)}
      </div>
      <div class="card">
        <h3>CPU Load (1m: ${load1.toFixed(2)}) &amp; Storage (${dp}%)</h3>
        <div class="stat-value blue">${fmt(disk.used)}</div>
        <div class="bar"><i style="width:${dp}%"></i></div>
        <p class="small">Free ${fmt(disk.free)} · Total ${fmt(disk.total)} · Cores: ${m.cpus}</p>
        ${sparklineSvg(state.metricHistory.load, '#6c9cff', Math.max(m.cpus || 4, 2))}
      </div>
    </div>

    <div class="grid two" style="margin-top:14px">
      <div class="card">
        <h3>Network Interfaces</h3>
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>INTERFACE</th><th>RX</th><th>TX</th></tr></thead>
            <tbody>${(m.network || []).map((x) => `<tr><td>${esc(x.name)}</td><td>${fmt(x.rx)}</td><td>${fmt(x.tx)}</td></tr>`).join('') || '<tr><td colspan="3">Unavailable</td></tr>'}</tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <h3>TCP Sockets (${ports.items.length})</h3>
        <div class="table-wrap" style="max-height:240px;overflow:auto">
          <table class="table">
            <thead><tr><th>PROTO</th><th>ADDRESS:PORT</th><th>STATE</th></tr></thead>
            <tbody>${ports.items.map((s) => `<tr><td>${esc(s.proto)}</td><td class="mono">${esc(s.address)}:${s.port}</td><td><span class="pill ${s.state === 'LISTEN' ? 'good' : ''}">${esc(s.state)}</span></td></tr>`).join('') || '<tr><td colspan="3">No visible sockets</td></tr>'}</tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="card" style="margin-top:14px">
      <div class="row between" style="margin-bottom:10px">
        <h3>Running Processes (${procs.items?.length || 0})</h3>
        <input class="input" id="procFilter" placeholder="Filter by command or PID…" style="max-width:260px">
      </div>
      <div class="table-wrap" style="max-height:360px;overflow:auto">
        <table class="table">
          <thead><tr><th>PID</th><th>%CPU</th><th>%MEM</th><th>STAT</th><th>COMMAND</th><th>ACTION</th></tr></thead>
          <tbody id="procRows"></tbody>
        </table>
      </div>
    </div>
  `;

  function renderProcRows() {
    const q = ($('#procFilter')?.value || '').toLowerCase();
    const list = (procs.items || []).filter((p) => !q || String(p.pid).includes(q) || p.cmd.toLowerCase().includes(q));
    $('#procRows').innerHTML =
      list
        .slice(0, 120)
        .map(
          (p) => `<tr>
            <td class="mono">${p.pid}</td>
            <td>${p.cpu}</td>
            <td>${p.mem}</td>
            <td>${esc(p.stat)}</td>
            <td class="mono" style="max-width:420px;overflow-wrap:anywhere">${esc(p.cmd)}</td>
            <td>${p.pid !== m.pid ? `<button class="btn small-btn danger kill-proc" data-pid="${p.pid}">TERM</button>` : '<span class="pill good">Self</span>'}</td>
          </tr>`
        )
        .join('') || '<tr><td colspan="6">No matching processes</td></tr>';

    $$('.kill-proc').forEach((b) => {
      b.onclick = async () => {
        if (!(await uiConfirm(`Send SIGTERM to PID ${b.dataset.pid}?`, { title: 'Terminate Process', confirmLabel: 'Send SIGTERM', danger: true }))) return;
        try {
          await api('/api/process/kill', { pid: Number(b.dataset.pid), signal: 'SIGTERM' });
          toast(`Sent SIGTERM to ${b.dataset.pid}`);
          monitorPage();
        } catch (err) {
          toast(err.message);
        }
      };
    });
  }

  $('#procFilter').oninput = renderProcRows;
  renderProcRows();

  $('#monRefresh').onclick = monitorPage;
  $('#monLive').onclick = () => {
    if (state.monitorTimer) {
      clearInterval(state.monitorTimer);
      state.monitorTimer = null;
    } else {
      state.monitorTimer = setInterval(() => {
        if (state.page === 'monitor') monitorPage();
      }, 3000);
    }
    $('#monLive').textContent = state.monitorTimer ? 'Live: ON (3s)' : 'Live: OFF';
  };
}

// ---------- PAGE: SCHEDULER ----------
async function schedulerPage() {
  const d = await api('/api/jobs');
  content.innerHTML = `
    <h1>Task Scheduler</h1>
    <p class="sub">Lập lịch chạy tự động các tác vụ bảo trì an toàn trong tiến trình Nexus.</p>

    <div class="card">
      <h3>Create scheduled job</h3>
      <div class="grid three">
        <div class="field"><label>Job name</label><input class="input" id="jobName" placeholder="nightly-backup"></div>
        <div class="field">
          <label>Task</label>
          <select id="jobTask">
            <option value="disk-report">Disk Report (df -h)</option>
            <option value="home-usage">Home Usage (du -sh)</option>
            <option value="backup-create">Create Nexus Backup</option>
            <option value="git-fetch-all">Git Fetch All Projects</option>
            <option value="pkg-update">Package Index Update (pkg update)</option>
          </select>
        </div>
        <div class="field"><label>Interval (minutes, 15–10080)</label><input class="input" id="jobEvery" type="number" min="15" max="10080" value="60"></div>
      </div>
      <button class="primary" id="jobAdd" style="margin-top:12px">Add job</button>
    </div>

    <div class="card" style="margin-top:14px">
      <h3>Scheduled Jobs (${d.items.length})</h3>
      <div class="list">
        ${
          d.items
            .map(
              (j) => `<div class="list-item">
                <div class="grow">
                  <strong>${esc(j.name)} <span class="pill ${j.enabled ? 'good' : ''}">${esc(j.task)}</span></strong>
                  <small>Every ${j.everyMinutes}m · Last run: ${date(j.lastRun)} · Next run: ${date(j.nextRun)}</small>
                  ${j.lastResult ? `<small class="mono">${esc(j.lastResult.slice(-260))}</small>` : ''}
                </div>
                <button class="btn small-btn job-run" data-id="${esc(j.id)}">Run now</button>
                <button class="btn small-btn job-toggle" data-id="${esc(j.id)}" data-enabled="${!j.enabled}">${j.enabled ? 'Pause' : 'Resume'}</button>
                <button class="btn small-btn danger job-del" data-id="${esc(j.id)}">Delete</button>
              </div>`
            )
            .join('') || '<div class="empty">No scheduled jobs yet.</div>'
        }
      </div>
    </div>
  `;

  $('#jobAdd').onclick = async () => {
    try {
      await api('/api/job/add', { name: $('#jobName').value || 'task', task: $('#jobTask').value, everyMinutes: Number($('#jobEvery').value) });
      toast('Job added');
      schedulerPage();
    } catch (err) {
      toast(err.message);
    }
  };
  $$('.job-run').forEach((b) => {
    b.onclick = async () => {
      try {
        toast('Running job…');
        await api('/api/job/run', { id: b.dataset.id });
        toast('Job completed');
        schedulerPage();
      } catch (err) {
        toast(err.message);
      }
    };
  });
  $$('.job-toggle').forEach((b) => {
    b.onclick = async () => {
      try {
        await api('/api/job/toggle', { id: b.dataset.id, enabled: b.dataset.enabled === 'true' });
        schedulerPage();
      } catch (err) {
        toast(err.message);
      }
    };
  });
  $$('.job-del').forEach((b) => {
    b.onclick = async () => {
      if (!(await uiConfirm('Delete this scheduled job?', { title: 'Delete Job', confirmLabel: 'Delete', danger: true }))) return;
      try {
        await api('/api/job/delete', { id: b.dataset.id });
        schedulerPage();
      } catch (err) {
        toast(err.message);
      }
    };
  });
}

// ---------- PAGE: PACKAGES ----------
async function packagesPage() {
  const d = await api('/api/packages');
  const lines = String(d.output || '').split('\n').filter(Boolean);

  content.innerHTML = `
    <h1>Package Manager</h1>
    <p class="sub">Tìm kiếm, cài đặt, xem thông tin và gỡ package Termux qua pkg.</p>

    <div class="card">
      <div class="row">
        <input class="input" id="pkgName" placeholder="package-name (e.g. ripgrep, jq, htop)" style="max-width:320px">
        <button class="btn" id="pkgSearch">Search</button>
        <button class="primary" id="pkgInstall">Install</button>
        <button class="btn" id="pkgShow">Show</button>
        <button class="btn danger" id="pkgRemove">Uninstall</button>
      </div>
      <pre id="pkgOutput" class="mono small" style="white-space:pre-wrap;max-height:280px;overflow:auto;margin-top:12px"></pre>
    </div>

    <div class="card" style="margin-top:14px">
      <div class="row between">
        <h3>Installed Packages</h3>
        <input class="input" id="pkgFilter" placeholder="Filter installed…" style="max-width:240px">
      </div>
      <pre id="pkgInstalled" class="mono small" style="white-space:pre-wrap;max-height:420px;overflow:auto;margin-top:10px">${esc(d.output)}</pre>
    </div>
  `;

  const runAction = async (action) => {
    try {
      $('#pkgOutput').textContent = `Running pkg ${action}…`;
      const r = await api('/api/package', { action, name: $('#pkgName').value.trim() });
      $('#pkgOutput').textContent = r.output || 'Done';
    } catch (err) {
      toast(err.message);
    }
  };
  $('#pkgInstall').onclick = () => runAction('install');
  $('#pkgRemove').onclick = () => runAction('uninstall');
  $('#pkgShow').onclick = () => runAction('show');
  $('#pkgSearch').onclick = async () => {
    try {
      const q = $('#pkgName').value.trim();
      $('#pkgOutput').textContent = `Searching ${q}…`;
      const r = await api('/api/packages/search?q=' + encodeURIComponent(q));
      $('#pkgOutput').textContent = r.output || 'No results';
    } catch (err) {
      toast(err.message);
    }
  };
  $('#pkgName').onkeydown = (e) => {
    if (e.key === 'Enter') $('#pkgSearch').click();
  };
  $('#pkgFilter').oninput = () => {
    const q = $('#pkgFilter').value.toLowerCase();
    $('#pkgInstalled').textContent = lines.filter((l) => !q || l.toLowerCase().includes(q)).join('\n');
  };
}

// ---------- PAGE: SERVICES ----------
async function servicesPage() {
  const d = await api('/api/services');
  content.innerHTML = `
    <h1>Service Manager</h1>
    <p class="sub">Quản lý runit service trong ~/.termux/service.</p>
    <div class="card">
      <div class="list">
        ${
          d.items
            .map(
              (x) => `<div class="list-item">
                <div class="grow">
                  <strong>${esc(x.name)}</strong>
                  <small>${esc(x.status)}</small>
                </div>
                ${x.hasLog ? `<button class="btn small-btn svc-log" data-name="${esc(x.name)}">Logs</button>` : ''}
                <button class="btn small-btn service-action" data-name="${esc(x.name)}" data-action="start">Start</button>
                <button class="btn small-btn service-action" data-name="${esc(x.name)}" data-action="stop">Stop</button>
                <button class="btn small-btn service-action" data-name="${esc(x.name)}" data-action="restart">Restart</button>
              </div>`
            )
            .join('') || '<div class="empty">No runit services found.</div>'
        }
      </div>
    </div>
  `;

  $$('.svc-log').forEach((b) => {
    b.onclick = () => {
      const item = d.items.find((x) => x.name === b.dataset.name);
      modal(`<h3>Service Log · ${esc(b.dataset.name)}</h3><pre class="mono small" style="white-space:pre-wrap;max-height:65vh;overflow:auto">${esc(item?.logTail || '')}</pre>`);
    };
  });
  $$('.service-action').forEach((b) => {
    b.onclick = async () => {
      try {
        const r = await api('/api/service', { name: b.dataset.name, action: b.dataset.action });
        toast(r.output || 'Action sent');
        servicesPage();
      } catch (err) {
        toast(err.message);
      }
    };
  });
}

// ---------- PAGE: BACKUPS ----------
async function backupsPage() {
  const d = await api('/api/backups');
  content.innerHTML = `
    <h1>Backup &amp; Restore</h1>
    <p class="sub">Sao lưu cấu hình Nexus, ~/.termux và ~/projects (loại trừ archives/node_modules). Restore luôn giải nén ra thư mục review riêng.</p>
    <div class="card">
      <div class="row">
        <input class="input" id="backupLabel" value="manual" placeholder="Backup label" style="max-width:280px">
        <button class="primary" id="backupCreate">Create backup now</button>
      </div>
    </div>
    <div class="card" style="margin-top:14px">
      <h3>Available Backups (${d.items.length})</h3>
      <div class="list">
        ${
          d.items
            .map(
              (x) => `<div class="list-item">
                <span>⤓</span>
                <div class="grow">
                  <strong>${esc(x.name)}</strong>
                  <small>${fmt(x.size)} · ${date(x.mtime)}</small>
                </div>
                <button class="btn small-btn restore-backup" data-name="${esc(x.name)}">Restore to review</button>
                <button class="btn small-btn dl-backup" data-name="${esc(x.name)}">Download</button>
                <button class="btn small-btn danger del-backup" data-name="${esc(x.name)}">Delete</button>
              </div>`
            )
            .join('') || '<div class="empty">No backups found.</div>'
        }
      </div>
    </div>
  `;

  $('#backupCreate').onclick = async () => {
    try {
      const r = await api('/api/backup/create', { label: $('#backupLabel').value });
      toast('Backup created: ' + r.name);
      backupsPage();
    } catch (err) {
      toast(err.message);
    }
  };
  $$('.restore-backup').forEach((b) => {
    b.onclick = async () => {
      if (!(await uiConfirm('Extract this backup to ~/nexus-restore without overwriting original files?', { title: 'Restore Backup', confirmLabel: 'Extract to Review' }))) return;
      try {
        const r = await api('/api/backup/restore', { name: b.dataset.name });
        toast('Restored for review: ' + r.reviewPath);
      } catch (err) {
        toast(err.message);
      }
    };
  });
  $$('.dl-backup').forEach((b) => {
    b.onclick = () => downloadWithAuth('/api/backup/download?name=' + encodeURIComponent(b.dataset.name), b.dataset.name).catch((e) => toast(e.message));
  });
  $$('.del-backup').forEach((b) => {
    b.onclick = async () => {
      if (!(await uiConfirm(`Delete backup "${b.dataset.name}"?`, { title: 'Delete Backup', confirmLabel: 'Delete', danger: true }))) return;
      try {
        await api('/api/backup/delete', { name: b.dataset.name });
        toast('Backup deleted');
        backupsPage();
      } catch (err) {
        toast(err.message);
      }
    };
  });
}

// ---------- PAGE: PLUGINS ----------
async function pluginsPage() {
  const d = await api('/api/plugins');
  content.innerHTML = `
    <h1>Plugin Center</h1>
    <p class="sub">Plugin khai báo capability và chỉ gọi action được server allowlist.</p>
    <div class="grid three">
      ${d.items
        .map(
          (x) => `<div class="card">
            <div class="row between">
              <h3>${esc(x.name)}</h3>
              <span class="pill ${x.enabled ? 'good' : ''}">${x.enabled ? 'Enabled' : 'Disabled'}</span>
            </div>
            <p class="small">${esc(x.description)}</p>
            <p class="small">Version ${esc(x.version)}</p>
            <div class="small">Capabilities: ${x.capabilities.map(esc).join(', ')}</div>
            <div class="row" style="margin-top:14px">
              <button class="${x.enabled ? 'btn danger' : 'primary'} plugin-toggle" data-id="${esc(x.id)}" data-enabled="${!x.enabled}">${x.enabled ? 'Disable' : 'Enable &amp; grant'}</button>
              ${x.enabled ? `<button class="btn plugin-run" data-id="${esc(x.id)}" data-action="${esc(x.actions[0])}">Run action</button>` : ''}
            </div>
          </div>`
        )
        .join('')}
    </div>
  `;

  $$('.plugin-toggle').forEach((b) => {
    b.onclick = async () => {
      try {
        const item = d.items.find((x) => x.id === b.dataset.id);
        const enabled = b.dataset.enabled === 'true';
        const granted = enabled ? item.capabilities : [];
        if (enabled && !(await uiConfirm(`Grant ${granted.join(', ')} to ${item.name}?`, { title: 'Enable Plugin', confirmLabel: 'Grant & Enable' }))) return;
        await api('/api/plugin/toggle', { id: item.id, enabled, granted });
        pluginsPage();
      } catch (err) {
        toast(err.message);
      }
    };
  });
  $$('.plugin-run').forEach((b) => {
    b.onclick = async () => {
      try {
        const r = await api('/api/plugin/run', { id: b.dataset.id, action: b.dataset.action });
        modal(`<h3>Plugin result · ${esc(b.dataset.id)}</h3><pre class="mono small" style="white-space:pre-wrap;max-height:65vh;overflow:auto">${esc(JSON.stringify(r, null, 2))}</pre>`);
      } catch (err) {
        toast(err.message);
      }
    };
  });
}

// ---------- PAGE: LOGS ----------
async function logsPage() {
  const d = await api('/api/logs');
  let levelFilter = 'all';

  content.innerHTML = `
    <div class="row between">
      <div>
        <h1>Activity Logs</h1>
        <p class="sub">Nhật ký sự kiện API gần đây của tiến trình server.</p>
      </div>
      <div class="row">
        <button class="btn small-btn log-f active" data-lvl="all">All</button>
        <button class="btn small-btn log-f" data-lvl="info">Info</button>
        <button class="btn small-btn log-f" data-lvl="error">Error</button>
        <button class="btn small-btn" id="logsRefresh">Refresh</button>
        <button class="btn small-btn danger" id="logsClear">Clear</button>
      </div>
    </div>
    <div class="card">
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>TIME</th><th>LEVEL</th><th>EVENT</th></tr></thead>
          <tbody id="logsBody"></tbody>
        </table>
      </div>
    </div>
  `;

  function draw() {
    const rows = d.items.filter((x) => levelFilter === 'all' || x.level === levelFilter);
    $('#logsBody').innerHTML =
      rows
        .map(
          (x) => `<tr>
            <td>${date(x.time)}</td>
            <td><span class="pill ${x.level === 'error' ? 'bad' : 'good'}">${esc(x.level)}</span></td>
            <td class="mono">${esc(x.message)}</td>
          </tr>`
        )
        .join('') || '<tr><td colspan="3">No logs.</td></tr>';
  }

  $$('.log-f').forEach((b) => {
    b.onclick = () => {
      levelFilter = b.dataset.lvl;
      $$('.log-f').forEach((x) => x.classList.toggle('active', x === b));
      draw();
    };
  });
  $('#logsRefresh').onclick = logsPage;
  $('#logsClear').onclick = async () => {
    await api('/api/logs/clear', {});
    toast('Logs cleared');
    logsPage();
  };
  draw();
}

// ---------- ROUTER & BOOT ----------
async function render() {
  content.innerHTML = '<div class="loading">Loading module…</div>';
  try {
    if (state.page === 'overview') await overviewPage();
    else if (state.page === 'terminal') await terminalPage();
    else if (state.page === 'editor') editorPage();
    else if (state.page === 'projects') await projectsPage();
    else if (state.page === 'git') await gitPage();
    else if (state.page === 'files') await filesPage();
    else if (state.page === 'media') await mediaPage();
    else if (state.page === 'archives') await archivesPage();
    else if (state.page === 'monitor') await monitorPage();
    else if (state.page === 'scheduler') await schedulerPage();
    else if (state.page === 'packages') await packagesPage();
    else if (state.page === 'services') await servicesPage();
    else if (state.page === 'backups') await backupsPage();
    else if (state.page === 'plugins') await pluginsPage();
    else if (state.page === 'logs') await logsPage();
  } catch (err) {
    content.innerHTML = `<div class="card"><b class="red">${esc(err.message)}</b><p class="small">Kiểm tra server Termux và phiên đăng nhập.</p><button class="btn" id="retryBtn">Retry</button></div>`;
    const retry = $('#retryBtn');
    if (retry) retry.onclick = () => location.reload();
  }
}

$$('.nav').forEach((btn) => btn.addEventListener('click', () => setPage(btn.dataset.page)));
$('#menu').onclick = () => $('#sidebar').classList.toggle('open');
$('#modalClose').onclick = closeModal;
$('#quickOpenBtn').onclick = openQuickOpenModal;
$('#clipBtn').onclick = openClipboardModal;
$('#wakeBtn').onclick = async () => {
  try {
    const next = !state.termuxApi.wakeLockActive;
    const r = await api('/api/termux/wakelock', { enable: next });
    if (r.optionalMissing) toast(r.message);
    else toast(r.wakeLockActive ? 'Wake Lock enabled' : 'Wake Lock released');
    syncTermuxCapabilities();
  } catch (err) {
    toast(err.message);
  }
};

$('#lockBtn').onclick = async () => {
  try {
    await api('/api/auth/logout', {});
  } catch {}
  $('#token').value = '';
  $('#auth').classList.add('show');
};

$('#connect').onclick = async () => {
  const val = $('#token').value.trim();
  if (!val) return toast('Nhập Access Token');
  try {
    await api('/api/auth/login', { token: val });
    $('#token').value = '';
    $('#auth').classList.remove('show');
    syncTermuxCapabilities();
    render();
  } catch (err) {
    toast(err.message);
  }
};

$('#token').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('#connect').click();
});

window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p') {
    e.preventDefault();
    if (!$('#auth').classList.contains('show')) openQuickOpenModal();
  }
});

setInterval(() => {
  $('#clock').textContent = new Date().toLocaleString();
}, 1000);

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

async function boot() {
  try {
    await fetch('/api/health');
    await api('/api/metrics');
    syncTermuxCapabilities();
    render();
  } catch {
    $('#auth').classList.add('show');
  }
}

boot();
