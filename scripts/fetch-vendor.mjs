#!/usr/bin/env node
/**
 * Download pinned xterm.js, addon-fit, and Monaco Editor browser assets into public/vendor/
 * so NEXUS runs 100% offline with full Monaco Editor and xterm.js support.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR = path.join(ROOT, 'public', 'vendor');

const PACKAGES = [
  {
    name: '@xterm/xterm',
    version: '5.5.0',
    dest: path.join(VENDOR, 'xterm'),
    extractPaths: ['package/lib/xterm.js', 'package/css/xterm.css'],
    flatten: true,
  },
  {
    name: '@xterm/addon-fit',
    version: '0.10.0',
    dest: path.join(VENDOR, 'xterm'),
    extractPaths: ['package/lib/addon-fit.js'],
    flatten: true,
  },
  {
    name: 'monaco-editor',
    version: '0.52.2',
    dest: path.join(VENDOR, 'monaco'),
    extractPaths: ['package/min/vs'],
    stripPrefix: 'package/min/',
  },
];

async function fetchTarballUrl(name, version) {
  const metaUrl = `https://registry.npmjs.org/${encodeURIComponent(name)}/${version}`;
  const res = await fetch(metaUrl);
  if (!res.ok) throw new Error(`Failed metadata for ${name}@${version}: HTTP ${res.status}`);
  const data = await res.json();
  if (!data?.dist?.tarball) throw new Error(`Missing tarball URL for ${name}@${version}`);
  return data.dist.tarball;
}

async function main() {
  const monacoMarker = path.join(VENDOR, 'monaco', 'vs', 'loader.js');
  const xtermMarker = path.join(VENDOR, 'xterm', 'xterm.js');
  if (fs.existsSync(monacoMarker) && fs.existsSync(xtermMarker) && !process.argv.includes('--force')) {
    console.log('Vendor assets already present in public/vendor/ (use --force to refresh).');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-vendor-'));
  try {
    for (const pkg of PACKAGES) {
      console.log(`Fetching ${pkg.name}@${pkg.version}…`);
      const tarballUrl = await fetchTarballUrl(pkg.name, pkg.version);
      const tgzRes = await fetch(tarballUrl);
      if (!tgzRes.ok) throw new Error(`Failed tarball download: HTTP ${tgzRes.status}`);
      const buf = Buffer.from(await tgzRes.arrayBuffer());
      const tgzPath = path.join(tmpDir, `${pkg.name.replace('/', '_')}.tgz`);
      fs.writeFileSync(tgzPath, buf);

      const stageDir = path.join(tmpDir, `stage-${pkg.name.replace('/', '_')}`);
      fs.mkdirSync(stageDir, { recursive: true });
      const tar = spawnSync('tar', ['-xzf', tgzPath, '-C', stageDir, ...pkg.extractPaths], {
        encoding: 'utf8',
      });
      if (tar.status !== 0) {
        throw new Error(`tar extract failed for ${pkg.name}: ${tar.stderr}`);
      }

      fs.mkdirSync(pkg.dest, { recursive: true });
      if (pkg.flatten) {
        for (const rel of pkg.extractPaths) {
          const src = path.join(stageDir, rel);
          const dst = path.join(pkg.dest, path.basename(rel));
          fs.copyFileSync(src, dst);
        }
      } else {
        const srcRoot = path.join(stageDir, pkg.stripPrefix || '');
        fs.cpSync(srcRoot, pkg.dest, { recursive: true, force: true });
      }
      console.log(`Installed ${pkg.name}@${pkg.version} -> ${path.relative(ROOT, pkg.dest)}`);
    }
    console.log('Offline vendor assets ready.');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Vendor fetch failed:', err.message);
  process.exit(1);
});
