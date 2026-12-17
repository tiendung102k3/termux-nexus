import fs from 'node:fs';
import path from 'node:path';
import { resolvePythonBin } from '../lib/env.js';
import { HOME, isWithinDirectory, safeName, safePath } from '../security.js';
import { command } from '../system.js';
import { startStreamTask } from './tasks.js';

const ROOT = path.join(HOME, 'projects');

export function ensureProjects() {
  fs.mkdirSync(ROOT, { recursive: true, mode: 0o700 });
  return ROOT;
}

function assertInsideProjects(input) {
  const dir = safePath(input);
  if (dir === ROOT || !isWithinDirectory(dir, ROOT)) {
    throw new Error('Project must be inside ~/projects');
  }
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new Error('Project directory not found');
  }
  return dir;
}

function readPackageScripts(projectDir) {
  const pkgPath = path.join(projectDir, 'package.json');
  if (!fs.existsSync(pkgPath)) return [];
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    return Object.keys(pkg.scripts || {});
  } catch {
    return [];
  }
}

function detectProfiles(projectDir) {
  const profiles = [];
  if (fs.existsSync(path.join(projectDir, 'package.json'))) profiles.push('node');
  if (
    fs.existsSync(path.join(projectDir, 'main.py')) ||
    fs.existsSync(path.join(projectDir, 'app.py'))
  ) {
    profiles.push('python');
  }
  if (
    fs.existsSync(path.join(projectDir, 'index.php')) ||
    fs.existsSync(path.join(projectDir, 'public', 'index.php'))
  ) {
    profiles.push('php');
  }
  if (fs.existsSync(path.join(projectDir, 'go.mod'))) profiles.push('go');
  if (fs.existsSync(path.join(projectDir, 'index.html'))) profiles.push('static');
  return profiles;
}

export function listProjects() {
  ensureProjects();
  return fs
    .readdirSync(ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const p = path.join(ROOT, entry.name);
      const profiles = detectProfiles(p);
      let mtime = 0;
      try {
        mtime = fs.statSync(p).mtimeMs;
      } catch {}
      return {
        name: entry.name,
        path: p,
        git: fs.existsSync(path.join(p, '.git')),
        profiles,
        defaultProfile: profiles[0] || 'node',
        scripts: readPackageScripts(p),
        hasEnv: fs.existsSync(path.join(p, '.env')),
        hasRequirements: fs.existsSync(path.join(p, 'requirements.txt')),
        mtime,
      };
    })
    .sort((a, b) => b.mtime - a.mtime);
}

export function createProject(name, template = 'basic') {
  ensureProjects();
  const cleanName = safeName(name);
  const p = safePath(path.join(ROOT, cleanName));
  if (fs.existsSync(p)) {
    throw new Error('Project already exists');
  }
  if (!['basic', 'node', 'python', 'static'].includes(template)) {
    throw new Error('Unsupported project template');
  }

  fs.mkdirSync(p, { mode: 0o700 });
  for (const d of ['src', 'docs', 'tests', 'scripts']) {
    fs.mkdirSync(path.join(p, d), { mode: 0o700 });
  }
  fs.writeFileSync(
    path.join(p, 'README.md'),
    `# ${cleanName}\n\nProject workspace created by Termux Nexus.\n`,
    { mode: 0o600 }
  );

  if (template === 'node') {
    fs.writeFileSync(
      path.join(p, 'package.json'),
      JSON.stringify(
        {
          name: cleanName.toLowerCase().replace(/[^a-z0-9-_]/g, '-'),
          version: '1.0.0',
          type: 'module',
          scripts: {
            start: 'node src/index.js',
          },
        },
        null,
        2
      ),
      { mode: 0o600 }
    );
    fs.writeFileSync(
      path.join(p, 'src', 'index.js'),
      `import http from 'node:http';\n\nconst port = Number(process.env.PORT || 3000);\nconst host = process.env.HOST || '127.0.0.1';\n\nconst server = http.createServer((req, res) => {\n  res.writeHead(200, { 'content-type': 'application/json' });\n  res.end(JSON.stringify({ ok: true, app: ${JSON.stringify(cleanName)}, url: req.url }));\n});\n\nserver.listen(port, host, () => console.log(\`Listening on http://\${host}:\${port}\`));\n`,
      { mode: 0o600 }
    );
  } else if (template === 'python') {
    fs.writeFileSync(
      path.join(p, 'main.py'),
      `import http.server\nimport os\n\nPORT = int(os.environ.get('PORT', '3000'))\nHOST = os.environ.get('HOST', '127.0.0.1')\n\nclass Handler(http.server.SimpleHTTPRequestHandler):\n    pass\n\nif __name__ == '__main__':\n    print(f'Serving {HOST}:{PORT}', flush=True)\n    http.server.ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()\n`,
      { mode: 0o600 }
    );
  } else if (template === 'static') {
    fs.writeFileSync(
      path.join(p, 'index.html'),
      `<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width,initial-scale=1">\n  <title>${cleanName}</title>\n</head>\n<body>\n  <h1>${cleanName}</h1>\n  <p>Running on Termux Nexus.</p>\n</body>\n</html>\n`,
      { mode: 0o600 }
    );
  }

  return { ok: true, path: p, template };
}

export async function cloneProject(url, name) {
  if (
    typeof url !== 'string' ||
    !/^https:\/\/[\w.-]+\/[\w./-]+(?:\.git)?$/.test(url) ||
    url.includes('..')
  ) {
    throw new Error('Only HTTPS Git repository URLs are accepted');
  }
  const derived = url.split('/').at(-1).replace(/\.git$/, '');
  const cleanName = safeName(name || derived);
  const p = safePath(path.join(ensureProjects(), cleanName));
  if (fs.existsSync(p)) {
    throw new Error('Project already exists');
  }
  return command('git', ['clone', '--depth', '1', url, p], 180000);
}

export function startCloneTask(url, name) {
  if (
    typeof url !== 'string' ||
    !/^(https:\/\/[\w.-]+\/[\w./-]+(?:\.git)?|git@[\w.-]+:[\w./-]+(?:\.git)?)$/.test(url) ||
    url.includes('..')
  ) {
    throw new Error('Provide a valid HTTPS or SSH Git repository URL');
  }
  const derived = url.split(/[/:]/).at(-1).replace(/\.git$/, '');
  const cleanName = safeName(name || derived);
  const p = safePath(path.join(ensureProjects(), cleanName));
  if (fs.existsSync(p)) {
    throw new Error('Project already exists');
  }
  return startStreamTask({
    label: `git clone ${cleanName}`,
    bin: 'git',
    args: ['clone', '--progress', '--depth', '1', url, p],
    cwd: ROOT,
  });
}

export function deleteProject(input) {
  const dir = assertInsideProjects(input);
  fs.rmSync(dir, { recursive: true, force: false });
  return { ok: true, path: dir };
}

export function readProjectEnv(input) {
  const dir = assertInsideProjects(input);
  const envFile = path.join(dir, '.env');
  const entries = [];
  if (fs.existsSync(envFile)) {
    const raw = fs.readFileSync(envFile, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const eq = t.indexOf('=');
      if (eq <= 0) continue;
      const key = t.slice(0, eq).trim();
      let val = t.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      entries.push({ key, value: val });
    }
  }
  return { path: envFile, entries };
}

export function writeProjectEnv(input, entries = []) {
  const dir = assertInsideProjects(input);
  if (!Array.isArray(entries) || entries.length > 200) {
    throw new Error('Invalid .env entries');
  }
  const lines = [];
  for (const item of entries) {
    const k = String(item?.key || '').trim();
    if (!k) continue;
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,120}$/.test(k)) {
      throw new Error(`Invalid environment key: ${k}`);
    }
    const v = String(item?.value ?? '').replace(/[\r\n]/g, '');
    const needsQuotes = /[\s#"']/.test(v);
    lines.push(`${k}=${needsQuotes ? JSON.stringify(v) : v}`);
  }
  const envFile = path.join(dir, '.env');
  fs.writeFileSync(envFile, lines.join('\n') + (lines.length ? '\n' : ''), { mode: 0o600 });
  return { ok: true, path: envFile, count: lines.length };
}

export function runProjectDevTask(input, mode, extra = {}) {
  const dir = assertInsideProjects(input);
  if (mode === 'npm-install') {
    if (!fs.existsSync(path.join(dir, 'package.json'))) {
      throw new Error('package.json not found');
    }
    return startStreamTask({
      label: `npm install (${path.basename(dir)})`,
      bin: 'npm',
      args: ['install', '--no-audit', '--no-fund'],
      cwd: dir,
    });
  }
  if (mode === 'pip-install') {
    if (!fs.existsSync(path.join(dir, 'requirements.txt'))) {
      throw new Error('requirements.txt not found');
    }
    return startStreamTask({
      label: `pip install (${path.basename(dir)})`,
      bin: resolvePythonBin(),
      args: ['-m', 'pip', 'install', '-r', 'requirements.txt'],
      cwd: dir,
    });
  }
  if (mode === 'npm-script') {
    const script = safeName(String(extra.script || '').trim());
    const scripts = readPackageScripts(dir);
    if (!scripts.includes(script)) {
      throw new Error(`Script "${script}" not found in package.json`);
    }
    return startStreamTask({
      label: `npm run ${script} (${path.basename(dir)})`,
      bin: 'npm',
      args: ['run', script],
      cwd: dir,
    });
  }
  throw new Error('Unsupported project DevOps task');
}
