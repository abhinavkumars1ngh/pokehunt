#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKUP_DIR="${POKEHUNT_BACKUP_DIR:-$HOME/.pokehunt/backups}"
OFFMACHINE_DIR="${POKEHUNT_OFFMACHINE_BACKUP_DIR:-}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
RECOVERY_STATUS_FILE="$HOME/.pokehunt/last-recovery-test.json"

if [[ -f "$ROOT/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/.env"
  set +a
fi

DB_URL="${DIRECT_URL:-${DATABASE_URL:-}}"
if [[ -z "$DB_URL" ]]; then
  echo "ERROR: DATABASE_URL is not set." >&2
  exit 1
fi

# Strip Prisma-only query parameters that pg_dump/pg_restore do not accept
CLEAN_URL="$(python3 -c '
import sys
from urllib.parse import urlparse, parse_qsl, urlencode, urlunparse
u = urlparse(sys.argv[1])
q = [(k, v) for k, v in parse_qsl(u.query) if k not in ("schema", "connection_limit", "pool_timeout", "connect_timeout", "pgbouncer")]
print(urlunparse(u._replace(query=urlencode(q))))
' "$DB_URL")"

if [[ "${1:-}" == "--restore" ]]; then
  DUMP_FILE="${2:-}"
  if [[ -z "$DUMP_FILE" || ! -f "$DUMP_FILE" ]]; then
    echo "Usage: $0 --restore <path-to-dump-file>" >&2
    exit 1
  fi
  echo "Restoring PostgreSQL backup from $DUMP_FILE ..."
  pg_restore --clean --if-exists --no-owner --dbname="$CLEAN_URL" "$DUMP_FILE"
  echo "Restore complete."
  exit 0
fi

if [[ "${1:-}" == "--verify" ]]; then
  DUMP_FILE="${2:-}"
  if [[ -z "$DUMP_FILE" ]]; then
    DUMP_FILE="$(ls -1t "$BACKUP_DIR"/pokehunt-*.dump 2>/dev/null | head -n 1 || true)"
  fi
  if [[ -z "$DUMP_FILE" || ! -f "$DUMP_FILE" ]]; then
    echo "ERROR: No dump file found to verify." >&2
    exit 1
  fi
  TMP_DB="pokehunt_restore_verify_$$"
  ADMIN_URL="$(python3 -c '
import sys
from urllib.parse import urlparse, urlunparse
u = urlparse(sys.argv[1])
print(urlunparse(u._replace(path="/postgres")))
' "$CLEAN_URL")"
  VERIFY_URL="$(python3 -c '
import sys
from urllib.parse import urlparse, urlunparse
u = urlparse(sys.argv[1])
print(urlunparse(u._replace(path="/" + sys.argv[2])))
' "$CLEAN_URL" "$TMP_DB")"

  cleanup() {
    psql "$ADMIN_URL" -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"$TMP_DB\" WITH (FORCE);" >/dev/null 2>&1 || true
  }
  trap cleanup EXIT

  START_MS="$(python3 -c 'import time; print(int(time.time()*1000))')"
  psql "$ADMIN_URL" -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"$TMP_DB\";" >/dev/null
  pg_restore --no-owner --no-privileges --dbname="$VERIFY_URL" "$DUMP_FILE"
  END_MS="$(python3 -c 'import time; print(int(time.time()*1000))')"
  RESTORE_MS=$((END_MS - START_MS))

  COUNTS="$(psql "$VERIFY_URL" -At -c "
    SELECT json_build_object(
      'users', (SELECT count(*) FROM \"User\"),
      'species', (SELECT count(*) FROM \"Species\"),
      'eventPokemon', (SELECT count(*) FROM \"EventPokemon\"),
      'captures', (SELECT count(*) FROM \"Capture\"),
      'allocations', (SELECT count(*) FROM \"PokemonAllocation\"),
      'gyms', (SELECT count(*) FROM \"Gym\"),
      'gymTeams', (SELECT count(*) FROM \"GymTeam\"),
      'battles', (SELECT count(*) FROM \"Battle\"),
      'battleEvents', (SELECT count(*) FROM \"BattleEvent\"),
      'battleActions', (SELECT count(*) FROM \"BattleAction\"),
      'badges', (SELECT count(*) FROM \"UserBadge\"),
      'idempotencyRecords', (SELECT count(*) FROM \"IdempotencyRecord\")
    );
  ")"
  mkdir -p "$(dirname "$RECOVERY_STATUS_FILE")"
  python3 -c '
import json, sys, datetime
data = {
  "at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
  "ok": True,
  "dumpFile": sys.argv[1],
  "restoreMs": int(sys.argv[2]),
  "counts": json.loads(sys.argv[3]),
}
with open(sys.argv[4], "w", encoding="utf-8") as f:
  json.dump(data, f, indent=2)
print(json.dumps(data, indent=2))
' "$DUMP_FILE" "$RESTORE_MS" "$COUNTS" "$RECOVERY_STATUS_FILE"
  exit 0
fi

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
OUT_FILE="$BACKUP_DIR/pokehunt-$STAMP.dump"

echo "Creating compressed PostgreSQL backup at $OUT_FILE ..."
pg_dump --format=custom --compress=6 --no-owner --dbname="$CLEAN_URL" --file="$OUT_FILE"
chmod 600 "$OUT_FILE"
ls -lh "$OUT_FILE"

if [[ -n "$OFFMACHINE_DIR" && -d "$OFFMACHINE_DIR" ]]; then
  cp -p "$OUT_FILE" "$OFFMACHINE_DIR/"
  chmod 600 "$OFFMACHINE_DIR/$(basename "$OUT_FILE")" || true
  echo "Copied backup to off-machine path: $OFFMACHINE_DIR/$(basename "$OUT_FILE")"
fi

# Prune backups older than KEEP_DAYS
find "$BACKUP_DIR" -name "pokehunt-*.dump" -type f -mtime +"$KEEP_DAYS" -delete 2>/dev/null || true
echo "Backup succeeded. Retention policy: ${KEEP_DAYS} days."
