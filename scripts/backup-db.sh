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
q = [(k, v) for k, v in parse_qsl(u.query) if k not in ("schema", "connection_limit", "pool_timeout", "connect_timeout", "pgbouncer", "application_name")]
print(urlunparse(u._replace(query=urlencode(q))))
' "$DB_URL")"

# Authenticated AES-256-GCM encrypt/decrypt via Node.js crypto (PBKDF2-SHA512 + 16B salt + 12B IV + 16B authTag)
gcm_encrypt() {
  node -e '
    const fs = require("fs"), crypto = require("crypto");
    const [inPath, outPath] = process.argv.slice(1);
    const pass = process.env.POKEHUNT_BACKUP_PASSPHRASE;
    if (!pass || pass.length < 12) { console.error("POKEHUNT_BACKUP_PASSPHRASE requires >=12 chars"); process.exit(1); }
    const plain = fs.readFileSync(inPath);
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const key = crypto.pbkdf2Sync(pass, salt, 210000, 32, "sha512");
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    const header = Buffer.from("PKHGCM01", "ascii");
    fs.writeFileSync(outPath, Buffer.concat([header, salt, iv, tag, enc]), { mode: 0o600 });
  ' "$1" "$2"
}

gcm_decrypt() {
  node -e '
    const fs = require("fs"), crypto = require("crypto");
    const [inPath, outPath] = process.argv.slice(1);
    const pass = process.env.POKEHUNT_BACKUP_PASSPHRASE;
    if (!pass) { console.error("POKEHUNT_BACKUP_PASSPHRASE required to decrypt"); process.exit(1); }
    const buf = fs.readFileSync(inPath);
    if (buf.subarray(0, 8).toString("ascii") !== "PKHGCM01") { console.error("Invalid GCM backup header"); process.exit(1); }
    const salt = buf.subarray(8, 24);
    const iv = buf.subarray(24, 36);
    const tag = buf.subarray(36, 52);
    const enc = buf.subarray(52);
    const key = crypto.pbkdf2Sync(pass, salt, 210000, 32, "sha512");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(enc), decipher.final()]);
    fs.writeFileSync(outPath, plain, { mode: 0o600 });
  ' "$1" "$2"
}

if [[ "${1:-}" == "--restore" ]]; then
  DUMP_FILE="${2:-}"
  CONFIRM_FLAG="${3:-}"
  if [[ -z "$DUMP_FILE" || ! -f "$DUMP_FILE" ]]; then
    echo "Usage: $0 --restore <path-to-dump-or-gcm-file> --confirm-production-restore" >&2
    exit 1
  fi
  if [[ "$CONFIRM_FLAG" != "--confirm-production-restore" ]]; then
    echo "REFUSING DESTRUCTIVE RESTORE without explicit confirmation." >&2
    echo "Never restore over a live database for a temporary error. Assess potential data loss, stop backend first, then re-run with:" >&2
    echo "  $0 --restore \"$DUMP_FILE\" --confirm-production-restore" >&2
    exit 2
  fi
  mkdir -p "$BACKUP_DIR"
  chmod 700 "$BACKUP_DIR"
  SAFETY_DUMP="$BACKUP_DIR/pokehunt-pre-restore-$(date +%Y%m%d-%H%M%S).dump"
  echo "Taking automatic pre-restore safety backup at $SAFETY_DUMP ..."
  pg_dump --format=custom --compress=6 --no-owner --dbname="$CLEAN_URL" --file="$SAFETY_DUMP" && chmod 600 "$SAFETY_DUMP" || echo "WARNING: Pre-restore safety backup could not be taken; proceeding as confirmed." >&2

  RESTORE_SRC="$DUMP_FILE"
  TMP_DEC=""
  if [[ "$DUMP_FILE" == *.gcm ]]; then
    TMP_DEC="$(mktemp /tmp/pokehunt-dec-XXXXXX.dump)"
    trap 'rm -f "$TMP_DEC"' EXIT
    gcm_decrypt "$DUMP_FILE" "$TMP_DEC"
    RESTORE_SRC="$TMP_DEC"
  fi

  echo "Restoring PostgreSQL backup from $DUMP_FILE ..."
  pg_restore --clean --if-exists --no-owner --dbname="$CLEAN_URL" "$RESTORE_SRC"
  echo "Restore complete. Pre-restore safety snapshot: $SAFETY_DUMP"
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
  TMP_DEC=""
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
    [[ -n "$TMP_DEC" ]] && rm -f "$TMP_DEC" || true
  }
  trap cleanup EXIT

  VERIFY_SRC="$DUMP_FILE"
  ENCRYPTED="false"
  if [[ "$DUMP_FILE" == *.gcm ]]; then
    TMP_DEC="$(mktemp /tmp/pokehunt-verify-dec-XXXXXX.dump)"
    gcm_decrypt "$DUMP_FILE" "$TMP_DEC"
    VERIFY_SRC="$TMP_DEC"
    ENCRYPTED="true"
  fi

  START_MS="$(python3 -c 'import time; print(int(time.time()*1000))')"
  psql "$ADMIN_URL" -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"$TMP_DB\";" >/dev/null
  pg_restore --no-owner --no-privileges --dbname="$VERIFY_URL" "$VERIFY_SRC"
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
  "authenticatedGcm": sys.argv[2] == "true",
  "restoreMs": int(sys.argv[3]),
  "counts": json.loads(sys.argv[4]),
}
with open(sys.argv[5], "w", encoding="utf-8") as f:
  json.dump(data, f, indent=2)
print(json.dumps(data, indent=2))
' "$DUMP_FILE" "$ENCRYPTED" "$RESTORE_MS" "$COUNTS" "$RECOVERY_STATUS_FILE"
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
  if [[ -n "${POKEHUNT_BACKUP_PASSPHRASE:-}" ]]; then
    ENC_OUT="$OFFMACHINE_DIR/$(basename "$OUT_FILE").gcm"
    gcm_encrypt "$OUT_FILE" "$ENC_OUT"
    echo "Copied authenticated AES-256-GCM encrypted backup to off-machine path: $ENC_OUT"
  else
    cp -p "$OUT_FILE" "$OFFMACHINE_DIR/"
    chmod 600 "$OFFMACHINE_DIR/$(basename "$OUT_FILE")" || true
    echo "Copied backup to off-machine path: $OFFMACHINE_DIR/$(basename "$OUT_FILE")"
  fi
fi

# Prune backups older than KEEP_DAYS
find "$BACKUP_DIR" -name "pokehunt-*.dump" -type f -mtime +"$KEEP_DAYS" -delete 2>/dev/null || true
echo "Backup succeeded. Retention policy: ${KEEP_DAYS} days."
