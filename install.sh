#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="$HOME/.local/share/nexus-ultimate"
STAGE="$HOME/.local/share/nexus-ultimate.new"
PREV="$HOME/.local/share/nexus-ultimate.previous"
BIN="$HOME/bin"
command -v pkg >/dev/null || { echo 'ERROR: Run this installer inside Termux.'; exit 1; }

echo '[1/7] Updating Termux packages'
pkg update -y
pkg upgrade -y

echo '[2/7] Installing runtime and system tools'
pkg install -y nodejs-lts python git tar zip unzip coreutils procps ffmpeg termux-api
NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
(( NODE_MAJOR >= 20 )) || { echo 'Node.js 20+ is required.'; exit 1; }

echo '[3/7] Preparing isolated application directory'
rm -rf "$STAGE"
mkdir -p "$STAGE" "$BIN" "$HOME/.config/termux-nexus"
cp -R "$ROOT/src" "$ROOT/public" "$ROOT/pty" "$ROOT/scripts" "$ROOT/docs" "$ROOT/plugins" "$ROOT/tests" "$ROOT/package.json" "$ROOT/README.md" "$STAGE/"
if [[ -f "$ROOT/.env.example" ]]; then cp "$ROOT/.env.example" "$STAGE/.env.example"; fi
if [[ -f "$ROOT/.env" ]]; then cp "$ROOT/.env" "$STAGE/.env"; elif [[ -f "$APP/.env" ]]; then cp "$APP/.env" "$STAGE/.env"; fi
chmod -R go-rwx "$STAGE" "$HOME/.config/termux-nexus"

echo '[4/7] Installing WebSocket dependency & offline Monaco/xterm assets'
cd "$STAGE"
npm install --omit=dev --no-audit --no-fund --ignore-scripts
node scripts/fetch-vendor.mjs || echo 'WARN: Offline vendor bundle skipped; CDN fallback active.'
node scripts/check.mjs
node --test tests/*.test.mjs

echo '[5/7] Switching application version'
rm -rf "$PREV"
if [[ -d "$APP" ]]; then mv "$APP" "$PREV"; fi
mv "$STAGE" "$APP"

echo '[6/7] Creating daemon-capable nexus CLI launcher'
cat > "$BIN/nexus" <<'LAUNCH'
#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail
APP="$HOME/.local/share/nexus-ultimate"
CONF="$HOME/.config/termux-nexus"
PIDFILE="$CONF/nexus.pid"
LOGFILE="$CONF/nexus.log"
TOKENFILE="$CONF/token"
mkdir -p "$CONF"

is_running() {
  if [[ -f "$PIDFILE" ]]; then
    local pid
    pid="$(cat "$PIDFILE" 2>/dev/null || true)"
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      return 0
    fi
  fi
  return 1
}

cmd="${1:-run}"
case "$cmd" in
  run|fg)
    cd "$APP"
    exec node src/server.js
    ;;
  start)
    if is_running; then
      echo "NEXUS is already running (PID $(cat "$PIDFILE"))."
      exit 0
    fi
    cd "$APP"
    nohup node src/server.js >> "$LOGFILE" 2>&1 &
    pid=$!
    echo "$pid" > "$PIDFILE"
    sleep 1
    if kill -0 "$pid" 2>/dev/null; then
      echo "NEXUS started in background (PID $pid). Log: $LOGFILE"
      if [[ -f "$TOKENFILE" ]]; then echo "Token: $(cat "$TOKENFILE")"; fi
    else
      echo "Failed to start NEXUS. Check $LOGFILE"
      exit 1
    fi
    ;;
  stop)
    if ! is_running; then
      rm -f "$PIDFILE"
      echo "NEXUS is not running."
      exit 0
    fi
    pid="$(cat "$PIDFILE")"
    kill -TERM "$pid" 2>/dev/null || true
    for _ in 1 2 3 4 5; do
      kill -0 "$pid" 2>/dev/null || break
      sleep 1
    done
    if kill -0 "$pid" 2>/dev/null; then kill -KILL "$pid" 2>/dev/null || true; fi
    rm -f "$PIDFILE"
    echo "NEXUS stopped."
    ;;
  restart)
    "$0" stop
    "$0" start
    ;;
  status)
    if is_running; then
      echo "NEXUS is RUNNING (PID $(cat "$PIDFILE"))."
    else
      echo "NEXUS is STOPPED."
    fi
    port="${PORT:-8080}"
    curl -fsS "http://127.0.0.1:${port}/api/health" 2>/dev/null && echo "" || true
    ;;
  logs)
    touch "$LOGFILE"
    tail -n 60 -f "$LOGFILE"
    ;;
  token)
    if [[ -f "$TOKENFILE" ]]; then
      cat "$TOKENFILE"
      echo ""
    else
      echo "Token file not found yet. Start nexus once to generate it."
      exit 1
    fi
    ;;
  *)
    echo "Usage: nexus [run|start|stop|restart|status|logs|token]"
    exit 1
    ;;
esac
LAUNCH
chmod 700 "$BIN/nexus"
case ":$PATH:" in *":$BIN:"*) ;; *) printf '\nexport PATH="$HOME/bin:$PATH"\n' >> "$HOME/.bashrc";; esac

echo '[7/7] Installation complete'
echo 'Run foreground: nexus'
echo 'Run background: nexus start  (manage via: nexus status | logs | stop | restart | token)'
echo 'Dashboard: http://127.0.0.1:8080'
LAUNCH_DONE=1
