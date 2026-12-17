#!/usr/bin/env python3
import os, sys, zipfile, tarfile, pathlib, shutil
kind, archive, dest = sys.argv[1:4]
root = pathlib.Path(dest).resolve()
os.makedirs(root, exist_ok=True)
def target(name):
    p = pathlib.PurePosixPath(name)
    if p.is_absolute() or '..' in p.parts or '\\' in name:
        raise ValueError('Unsafe archive path: ' + name)
    out = (root / pathlib.Path(*p.parts)).resolve()
    if out != root and root not in out.parents:
        raise ValueError('Archive path escapes destination')
    return out
MAX_TOTAL = 2 * 1024 * 1024 * 1024
if kind == 'zip':
    with zipfile.ZipFile(archive) as z:
        infos = z.infolist()
        if len(infos) > 20000 or sum(i.file_size for i in infos) > MAX_TOTAL: raise ValueError('Archive exceeds extraction limits')
        for info in infos:
            out = target(info.filename)
            mode = (info.external_attr >> 16) & 0o170000
            if mode == 0o120000:
                raise ValueError('Symlinks are not extracted')
            if info.is_dir(): out.mkdir(parents=True, exist_ok=True); continue
            out.parent.mkdir(parents=True, exist_ok=True)
            with z.open(info) as src, open(out, 'xb') as dst: shutil.copyfileobj(src, dst)
else:
    with tarfile.open(archive, 'r:gz') as t:
        members = t.getmembers()
        if len(members) > 20000 or sum(max(0,m.size) for m in members) > MAX_TOTAL: raise ValueError('Archive exceeds extraction limits')
        for m in members:
            out = target(m.name)
            if m.isdir(): out.mkdir(parents=True, exist_ok=True); continue
            if not m.isfile(): raise ValueError('Links and special files are not extracted')
            out.parent.mkdir(parents=True, exist_ok=True)
            src = t.extractfile(m)
            if src is None: continue
            with src, open(out, 'xb') as dst: shutil.copyfileobj(src, dst)
print('OK')
