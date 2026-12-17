import fs from 'node:fs';
import path from 'node:path';
import { HOME, safeName, safePath } from '../security.js';
import { createArchive } from './archives.js';

const SKIP_SEARCH_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.next', 'dist', 'build']);

export function listFiles(input = '~') {
  const dir = safePath(input);
  if (dir === path.join(HOME, 'projects') && !fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const st = fs.statSync(dir);
  if (!st.isDirectory()) throw new Error('Not a directory');

  const items = fs
    .readdirSync(dir, { withFileTypes: true })
    .slice(0, 1000)
    .map((entry) => {
      const full = path.join(dir, entry.name);
      let stat;
      try {
        stat = fs.lstatSync(full);
      } catch {
        stat = { size: 0, mtimeMs: 0, mode: 0 };
      }
      const isDir = entry.isDirectory();
      return {
        name: entry.name,
        path: full,
        dir: isDir,
        link: entry.isSymbolicLink(),
        size: stat.size,
        mtime: stat.mtimeMs,
        mode: (stat.mode & 0o777).toString(8).padStart(3, '0'),
        ext: isDir ? '' : path.extname(entry.name).toLowerCase(),
      };
    })
    .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));

  return { path: dir, parent: path.dirname(dir), items };
}

export function readFile(input) {
  const p = safePath(input);
  const st = fs.statSync(p);
  if (!st.isFile() || st.size > 2 * 1024 * 1024) {
    throw new Error('File must be under 2 MB');
  }
  const buf = fs.readFileSync(p);
  if (buf.includes(0)) {
    throw new Error('Binary file cannot be edited');
  }
  return { path: p, text: buf.toString('utf8'), size: st.size, mtime: st.mtimeMs };
}

export function writeFile(input, text) {
  const p = safePath(input);
  if (typeof text !== 'string' || Buffer.byteLength(text) > 2 * 1024 * 1024) {
    throw new Error('Invalid file content (max 2 MB)');
  }
  if (fs.existsSync(p) && !fs.statSync(p).isFile()) {
    throw new Error('Target is not a file');
  }
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  fs.writeFileSync(p, text, { encoding: 'utf8', mode: 0o600 });
  return { ok: true, path: p, size: Buffer.byteLength(text) };
}

export function makeDirectory(input) {
  const p = safePath(input);
  fs.mkdirSync(p, { recursive: true, mode: 0o700 });
  return { ok: true, path: p };
}

export function removePath(input) {
  const p = safePath(input);
  if ([HOME, '/storage/emulated/0'].includes(p)) {
    throw new Error('Refusing to remove a protected root');
  }
  if (!fs.existsSync(p)) {
    throw new Error('Path not found');
  }
  fs.rmSync(p, { recursive: true, force: false });
  return { ok: true };
}

export function renamePath(from, to) {
  const a = safePath(from);
  const b = safePath(to);
  if (!fs.existsSync(a)) throw new Error('Source not found');
  if (fs.existsSync(b)) throw new Error('Destination already exists');
  fs.renameSync(a, b);
  return { ok: true, from: a, to: b };
}

export function copyPath(from, to) {
  const a = safePath(from);
  const b = safePath(to);
  if (!fs.existsSync(a) || fs.existsSync(b)) {
    throw new Error('Invalid source or destination');
  }
  fs.cpSync(a, b, { recursive: true, errorOnExist: true, dereference: false });
  return { ok: true, from: a, to: b };
}

export function saveUpload(dir, name, base64, overwrite = false) {
  const cleanName = safeName(name);
  if (typeof base64 !== 'string' || base64.length > 7_000_000) {
    throw new Error('Upload too large for JSON mode; use binary stream upload');
  }
  const targetDir = safePath(dir);
  const p = safePath(path.join(targetDir, cleanName));
  const buf = Buffer.from(base64, 'base64');
  if (buf.length > 5 * 1024 * 1024) {
    throw new Error('Maximum JSON upload size is 5 MB');
  }
  fs.writeFileSync(p, buf, { flag: overwrite ? 'w' : 'wx', mode: 0o600 });
  return { ok: true, path: p, size: buf.length };
}

/**
 * Stream an incoming HTTP request body directly to a file with bounded byte cap and atomic staging.
 */
export function streamUpload(req, dir, name, options = {}) {
  const cleanName = safeName(name);
  const targetDir = safePath(dir);
  const st = fs.statSync(targetDir);
  if (!st.isDirectory()) throw new Error('Upload target must be a directory');

  const destPath = safePath(path.join(targetDir, cleanName));
  if (!options.overwrite && fs.existsSync(destPath)) {
    throw new Error('Destination file already exists');
  }

  const maxBytes = options.maxBytes || 512 * 1024 * 1024;
  const contentLength = Number(req.headers['content-length'] || 0);
  if (contentLength > maxBytes) {
    throw new Error(`Upload exceeds ${Math.floor(maxBytes / (1024 * 1024))} MB limit`);
  }

  const tmpPath = path.join(targetDir, `.nexus-upload-${process.pid}-${Date.now()}.tmp`);
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(tmpPath, { mode: 0o600 });
    let received = 0;
    let settled = false;

    const cleanup = (err) => {
      if (settled) return;
      settled = true;
      req.unpipe?.(out);
      out.destroy();
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {}
      reject(err);
    };

    req.on('data', (chunk) => {
      received += chunk.length;
      if (received > maxBytes) {
        const err = new Error(`Upload exceeds ${Math.floor(maxBytes / (1024 * 1024))} MB limit`);
        err.status = 413;
        req.destroy();
        cleanup(err);
      }
    });

    req.on('error', cleanup);
    req.on('aborted', () => cleanup(new Error('Upload aborted')));
    out.on('error', cleanup);
    out.on('finish', () => {
      if (settled) return;
      settled = true;
      try {
        if (!options.overwrite && fs.existsSync(destPath)) {
          fs.unlinkSync(tmpPath);
          reject(new Error('Destination file already exists'));
          return;
        }
        fs.renameSync(tmpPath, destPath);
        resolve({ ok: true, path: destPath, name: cleanName, size: received });
      } catch (err) {
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {}
        reject(err);
      }
    });

    req.pipe(out);
  });
}

export function downloadPath(input) {
  const p = safePath(input);
  const st = fs.statSync(p);
  if (!st.isFile() || st.size > 512 * 1024 * 1024) {
    throw new Error('Download limit is 512 MB and files only');
  }
  return { path: p, name: path.basename(p), size: st.size };
}

/**
 * Execute batch delete, move, copy, or archive across multiple selected paths.
 */
export async function batchFiles(action, paths = [], extra = {}) {
  if (!Array.isArray(paths) || !paths.length || paths.length > 200) {
    throw new Error('Select 1 to 200 items for batch operation');
  }
  if (!['delete', 'move', 'copy', 'archive'].includes(action)) {
    throw new Error('Unsupported batch action');
  }

  const validPaths = paths.map((p) => safePath(p));
  for (const p of validPaths) {
    if ([HOME, '/storage/emulated/0'].includes(p)) {
      throw new Error('Refusing batch operation on protected root');
    }
    if (!fs.existsSync(p)) {
      throw new Error(`Path not found: ${p}`);
    }
  }

  if (action === 'delete') {
    for (const p of validPaths) {
      fs.rmSync(p, { recursive: true, force: false });
    }
    return { ok: true, action, count: validPaths.length };
  }

  if (action === 'move' || action === 'copy') {
    const destDir = safePath(extra.destination || '');
    if (!fs.existsSync(destDir) || !fs.statSync(destDir).isDirectory()) {
      throw new Error('Destination must be an existing directory');
    }
    const moved = [];
    for (const src of validPaths) {
      const target = safePath(path.join(destDir, path.basename(src)));
      if (fs.existsSync(target)) {
        throw new Error(`Destination already exists: ${target}`);
      }
      if (action === 'move') {
        fs.renameSync(src, target);
      } else {
        fs.cpSync(src, target, { recursive: true, errorOnExist: true, dereference: false });
      }
      moved.push(target);
    }
    return { ok: true, action, count: moved.length, targets: moved };
  }

  if (action === 'archive') {
    const format = extra.format === 'zip' ? 'zip' : 'tar.gz';
    const label = safeName(extra.label || 'batch').replace(/\s+/g, '-');
    if (validPaths.length === 1) {
      const arc = await createArchive(validPaths[0], label, format);
      return { ok: true, action, archive: arc };
    }
    // Stage selected items via symlink-free copy into a temp folder inside parent dir? Even simpler: archive via staging folder inside HOME/.cache
    const stageRoot = safePath(path.join(HOME, '.cache', 'termux-nexus-batch'));
    fs.mkdirSync(stageRoot, { recursive: true, mode: 0o700 });
    const bundleDir = path.join(stageRoot, `${label}-${Date.now()}`);
    fs.mkdirSync(bundleDir, { mode: 0o700 });
    try {
      for (const src of validPaths) {
        const target = path.join(bundleDir, path.basename(src));
        fs.cpSync(src, target, { recursive: true, dereference: false });
      }
      const arc = await createArchive(bundleDir, label, format);
      return { ok: true, action, archive: arc };
    } finally {
      fs.rmSync(bundleDir, { recursive: true, force: true });
    }
  }
}

/**
 * Search filenames or text content inside a permitted directory (bounded for mobile performance).
 */
export function searchFiles(dirInput = '~', query = '', mode = 'name') {
  const root = safePath(dirInput);
  const q = String(query || '').trim();
  if (!q || q.length > 120) {
    throw new Error('Search query must be 1–120 characters');
  }
  if (!['name', 'content'].includes(mode)) {
    throw new Error('Unsupported search mode');
  }
  if (!fs.statSync(root).isDirectory()) {
    throw new Error('Search path must be a directory');
  }

  const qLower = q.toLowerCase();
  const matches = [];
  let scanned = 0;
  const maxScanned = 2500;
  const maxMatches = 100;

  function walk(dir, depth) {
    if (depth > 8 || scanned >= maxScanned || matches.length >= maxMatches) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (scanned >= maxScanned || matches.length >= maxMatches) break;
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      scanned++;
      if (entry.isDirectory()) {
        if (SKIP_SEARCH_DIRS.has(entry.name)) continue;
        if (mode === 'name' && entry.name.toLowerCase().includes(qLower)) {
          matches.push({ path: full, name: entry.name, dir: true, line: null, snippet: '' });
        }
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        if (mode === 'name') {
          if (entry.name.toLowerCase().includes(qLower)) {
            let size = 0;
            try {
              size = fs.statSync(full).size;
            } catch {}
            matches.push({ path: full, name: entry.name, dir: false, size, line: null, snippet: '' });
          }
        } else {
          try {
            const st = fs.statSync(full);
            if (st.size > 512 * 1024) continue;
            const buf = fs.readFileSync(full);
            if (buf.includes(0)) continue;
            const lines = buf.toString('utf8').split(/\r?\n/);
            for (let i = 0; i < lines.length; i++) {
              if (lines[i].toLowerCase().includes(qLower)) {
                matches.push({
                  path: full,
                  name: entry.name,
                  dir: false,
                  line: i + 1,
                  snippet: lines[i].trim().slice(0, 180),
                });
                if (matches.length >= maxMatches) break;
              }
            }
          } catch {
            // Ignore unreadable file
          }
        }
      }
    }
  }

  walk(root, 0);
  return { root, query: q, mode, scanned, matches };
}
