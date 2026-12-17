#!/usr/bin/env python3
"""Minimal stdlib PTY bridge. JSON-line control on stdin/stdout; terminal bytes are base64."""
import base64
import fcntl
import json
import os
import pty
import select
import signal
import struct
import sys
import termios
import threading

shell = os.environ.get('SHELL') or '/data/data/com.termux/files/usr/bin/bash'
if not os.path.exists(shell):
    for candidate in ('/data/user/0/com.agy/files/usr/bin/bash', '/bin/bash', '/bin/sh'):
        if os.path.exists(candidate):
            shell = candidate
            break

start_cwd = os.environ.get('NEXUS_PTY_CWD') or os.path.expanduser('~')

pid, master = pty.fork()
if pid == 0:
    env = os.environ.copy()
    env.update({
        'TERM': 'xterm-256color',
        'COLORTERM': 'truecolor',
        'LANG': env.get('LANG', 'C.UTF-8'),
    })
    try:
        os.chdir(start_cwd)
    except Exception:
        pass
    os.execve(shell, [shell, '-l'], env)


def emit(obj):
    sys.stdout.write(json.dumps(obj, separators=(',', ':')) + '\n')
    sys.stdout.flush()


def controls():
    for line in sys.stdin:
        try:
            msg = json.loads(line)
        except Exception:
            continue
        typ = msg.get('type')
        try:
            if typ == 'input':
                os.write(master, base64.b64decode(msg.get('data', '')))
            elif typ == 'resize':
                cols = max(20, min(300, int(msg.get('cols', 80))))
                rows = max(5, min(120, int(msg.get('rows', 24))))
                fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
                os.kill(pid, signal.SIGWINCH)
            elif typ == 'close':
                os.kill(pid, signal.SIGHUP)
                break
        except OSError:
            break


threading.Thread(target=controls, daemon=True).start()

exit_emitted = False
try:
    while True:
        r, _, _ = select.select([master], [], [], 0.25)
        if master in r:
            try:
                data = os.read(master, 8192)
            except OSError:
                break
            if not data:
                break
            emit({'type': 'data', 'data': base64.b64encode(data).decode('ascii')})
        done, status = os.waitpid(pid, os.WNOHANG)
        if done:
            emit({'type': 'exit', 'code': os.waitstatus_to_exitcode(status)})
            exit_emitted = True
            break
except KeyboardInterrupt:
    pass
finally:
    if not exit_emitted:
        try:
            done, status = os.waitpid(pid, os.WNOHANG)
            if done:
                emit({'type': 'exit', 'code': os.waitstatus_to_exitcode(status)})
        except OSError:
            pass
    try:
        os.close(master)
    except OSError:
        pass
    try:
        os.kill(pid, signal.SIGHUP)
    except OSError:
        pass
