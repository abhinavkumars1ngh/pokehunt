#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LABEL="com.pokehunt.backend"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG_DIR="$HOME/.pokehunt/logs"
API_PORT="${API_PORT:-3300}"
BATTLE_PORT="${BATTLE_PORT:-3301}"
UID_NUM="$(id -u)"

usage() {
  cat <<EOF
PokéHunt Event-Day Operations CLI
Usage: $0 <command> [options]

Commands:
  install-service [--public] [--sync-vercel]  Install & start macOS launchd user service (runs without Terminal)
  uninstall-service                           Stop & remove macOS launchd user service
  start                                       Start the launchd backend service
  stop                                        Stop the launchd backend service
  restart                                     Restart the launchd backend service (preserves active battles)
  status                                      Show launchd service status
  health                                      Check PostgreSQL, API, Battle Worker, disk, and tunnels
  logs                                        Tail backend stdout/stderr logs
  preflight                                   Run pre-event readiness checklist
  backup                                      Create compressed PostgreSQL backup in ~/.pokehunt/backups
  restore <dump-file>                         Restore PostgreSQL from backup dump
EOF
}

cmd="${1:-help}"
shift || true

case "$cmd" in
  install-service)
    mkdir -p "$HOME/Library/LaunchAgents" "$LOG_DIR"
    PYTHON_BIN="$(command -v python3)"
    PATH_VAL="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    ARGS_XML="      <string>$PYTHON_BIN</string>
      <string>$ROOT/run_backend.py</string>"
    for arg in "$@"; do
      ARGS_XML="$ARGS_XML
      <string>$arg</string>"
    done
    cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>$LABEL</string>
    <key>WorkingDirectory</key>
    <string>$ROOT</string>
    <key>ProgramArguments</key>
    <array>
$ARGS_XML
    </array>
    <key>EnvironmentVariables</key>
    <dict>
      <key>PATH</key>
      <string>$PATH_VAL</string>
      <key>NODE_ENV</key>
      <string>production</string>
    </dict>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>ThrottleInterval</key>
    <integer>5</integer>
    <key>StandardOutPath</key>
    <string>$LOG_DIR/backend.out.log</string>
    <key>StandardErrorPath</key>
    <string>$LOG_DIR/backend.err.log</string>
  </dict>
</plist>
PLIST
    launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || true
    launchctl bootstrap "gui/$UID_NUM" "$PLIST"
    echo "Installed and started $LABEL ($PLIST)"
    echo "Logs: $LOG_DIR/backend.out.log"
    ;;
  uninstall-service)
    launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    echo "Uninstalled $LABEL"
    ;;
  start)
    if launchctl print "gui/$UID_NUM/$LABEL" >/dev/null 2>&1; then
      launchctl kickstart -k "gui/$UID_NUM/$LABEL"
    else
      if [[ ! -f "$PLIST" ]]; then
        echo "ERROR: $PLIST not found. Run '$0 install-service' first." >&2
        exit 1
      fi
      launchctl bootstrap "gui/$UID_NUM" "$PLIST"
    fi
    echo "Started $LABEL"
    ;;
  stop)
    launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || true
    echo "Stopped $LABEL"
    ;;
  restart)
    if launchctl print "gui/$UID_NUM/$LABEL" >/dev/null 2>&1; then
      launchctl kickstart -k "gui/$UID_NUM/$LABEL"
    else
      launchctl bootstrap "gui/$UID_NUM" "$PLIST"
    fi
    echo "Restarted $LABEL (active battles auto-recover via prngSeed + inputLog)"
    ;;
  status)
    launchctl print "gui/$UID_NUM/$LABEL" 2>/dev/null | head -n 30 || echo "$LABEL is not loaded."
    ;;
  health)
    echo "=== Disk ==="
    df -h / | tail -1
    echo "=== Next.js API (127.0.0.1:$API_PORT) ==="
    curl -fsS "http://127.0.0.1:$API_PORT/api/health" && echo "" || echo "UNREACHABLE"
    echo "=== Battle Worker Liveness (127.0.0.1:$BATTLE_PORT/health) ==="
    curl -fsS "http://127.0.0.1:$BATTLE_PORT/health" && echo "" || echo "UNREACHABLE"
    echo "=== Battle Worker Readiness (127.0.0.1:$BATTLE_PORT/ready) ==="
    curl -fsS "http://127.0.0.1:$BATTLE_PORT/ready" && echo "" || echo "NOT READY"
    if [[ -f "$ROOT/.hosting/runtime.json" ]]; then
      echo "=== Active Tunnels ==="
      cat "$ROOT/.hosting/runtime.json"
    fi
    ;;
  logs)
    mkdir -p "$LOG_DIR"
    tail -n 100 -f "$LOG_DIR/backend.out.log" "$LOG_DIR/backend.err.log"
    ;;
  preflight)
    echo "=== PokéHunt Event-Day Preflight ==="
    cd "$ROOT"
    test -f ".next/BUILD_ID" && echo "[OK] Production Next.js build present" || { echo "[FAIL] Missing .next/BUILD_ID (run npm run build)"; exit 1; }
    SPRITE_COUNT="$(find public/sprites -name '*.png' | wc -l | tr -d ' ')"
    echo "[OK] Local sprites found: $SPRITE_COUNT"
    npx tsx --env-file=.env -e '
      import { db, getDbPoolHealth } from "./src/lib/db";
      (async () => {
        const [poolCount, gymCount, health] = await Promise.all([
          db.eventPokemon.count({ where: { eventId: "campus" } }),
          db.gym.count({ where: { deletedAt: null } }),
          getDbPoolHealth(),
        ]);
        console.log(`[OK] PostgreSQL reachable | eventPokemon=${poolCount} | gyms=${gymCount} | connections=${health.total} (waiting=${health.waiting})`);
        if (poolCount < 150) { console.error("[FAIL] Expected >=150 eventPokemon"); process.exit(1); }
        await db.$disconnect();
      })();
    '
    echo "[OK] Preflight passed."
    ;;
  backup)
    "$ROOT/scripts/backup-db.sh"
    ;;
  verify-backup)
    "$ROOT/scripts/backup-db.sh" --verify "${1:-}"
    ;;
  restore)
    "$ROOT/scripts/backup-db.sh" --restore "${1:-}"
    ;;
  *)
    usage
    ;;
esac
