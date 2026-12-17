import fs from 'node:fs';
import path from 'node:path';
import { safePath } from '../security.js';
import { command } from '../system.js';

const TYPES = {
  '.jpg': ['image', 'image/jpeg'],
  '.jpeg': ['image', 'image/jpeg'],
  '.png': ['image', 'image/png'],
  '.gif': ['image', 'image/gif'],
  '.webp': ['image', 'image/webp'],
  '.avif': ['image', 'image/avif'],
  '.bmp': ['image', 'image/bmp'],
  '.svg': ['image', 'image/svg+xml'],
  '.mp4': ['video', 'video/mp4'],
  '.m4v': ['video', 'video/mp4'],
  '.3gp': ['video', 'video/3gpp'],
  '.webm': ['video', 'video/webm'],
  '.ogv': ['video', 'video/ogg'],
  '.mov': ['video', 'video/quicktime'],
  '.mkv': ['video', 'video/x-matroska'],
  '.mp3': ['audio', 'audio/mpeg'],
  '.m4a': ['audio', 'audio/mp4'],
  '.aac': ['audio', 'audio/aac'],
  '.ogg': ['audio', 'audio/ogg'],
  '.opus': ['audio', 'audio/ogg'],
  '.wav': ['audio', 'audio/wav'],
  '.flac': ['audio', 'audio/flac'],
  '.pdf': ['document', 'application/pdf'],
};

export function mimeFor(file) {
  return TYPES[path.extname(file).toLowerCase()]?.[1] || null;
}

export function resolveMedia(input) {
  const p = safePath(input);
  const s = fs.statSync(p);
  if (!s.isFile()) throw new Error('Select a media file');
  if (!mimeFor(p)) throw new Error('Unsupported media format');
  if (s.size > 2 * 1024 * 1024 * 1024) throw new Error('Media file exceeds 2 GB limit');
  return p;
}

export function listMedia(input) {
  const dir = safePath(input);
  const st = fs.statSync(dir);
  if (!st.isDirectory()) throw new Error('Not a directory');

  const items = fs
    .readdirSync(dir, { withFileTypes: true })
    .slice(0, 1000)
    .map((entry) => {
      const p = path.join(dir, entry.name);
      let s;
      try {
        s = fs.lstatSync(p);
      } catch {
        s = { size: 0, mtimeMs: 0 };
      }
      const ext = path.extname(entry.name).toLowerCase();
      const type = TYPES[ext]?.[0] || null;
      return {
        name: entry.name,
        path: p,
        dir: entry.isDirectory(),
        type,
        ext,
        size: s.size,
        mtime: s.mtimeMs,
      };
    })
    .filter((x) => x.dir || x.type)
    .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));

  const counts = items.reduce((acc, x) => {
    if (x.type) acc[x.type] = (acc[x.type] || 0) + 1;
    return acc;
  }, {});

  return { path: dir, parent: path.dirname(dir), items, counts };
}

export async function mediaInfo(input) {
  const p = resolveMedia(input);
  const st = fs.statSync(p);
  const base = {
    name: path.basename(p),
    path: p,
    size: st.size,
    modified: st.mtimeMs,
    extension: path.extname(p).toLowerCase(),
    mime: mimeFor(p),
  };

  const r = await command(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'format=format_name,duration,size,bit_rate:stream=index,codec_type,codec_name,width,height,r_frame_rate,sample_rate,channels',
      '-of',
      'json',
      p,
    ],
    15000
  );
  if (!r.ok) {
    return {
      ...base,
      probeAvailable: false,
      note: 'Install ffmpeg package to enable detailed media metadata.',
    };
  }
  try {
    return { ...base, probeAvailable: true, probe: JSON.parse(r.output) };
  } catch {
    return { ...base, probeAvailable: false, note: 'ffprobe returned unreadable metadata.' };
  }
}
