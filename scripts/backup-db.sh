#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKUP_DIR="${POKEHUNT_BACKUP_DIR:-$HOME/.pokehunt/backups}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"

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

mkdir -p "$BACKUP_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
OUT_FILE="$BACKUP_DIR/pokehunt-$STAMP.dump"

echo "Creating compressed PostgreSQL backup at $OUT_FILE ..."
pg_dump --format=custom --compress=6 --no-owner --dbname="$CLEAN_URL" --file="$OUT_FILE"
ls -lh "$OUT_FILE"

# Prune backups older than KEEP_DAYS
find "$BACKUP_DIR" -name "pokehunt-*.dump" -type f -mtime +"$KEEP_DAYS" -delete 2>/dev/null || true
echo "Backup succeeded. Retention policy: ${KEEP_DAYS} days."
