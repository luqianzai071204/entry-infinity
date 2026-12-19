#!/bin/bash
set -Eeuo pipefail

SERVICE=chat-infinity-v2
BASE="<srv-dir>"/chat-infinity-v2
SERVER=$BASE/server
DATA="<data-dir>"
DB=$DATA/memory.sqlite
STAGE="<home>"/chat-v3/stage
WORK="<home>"/chat-v3
TS=$(date +%Y%m%d-%H%M%S)
BACKUP=/var/backups/chat-infinity
CODE_BACKUP=$BACKUP/server-pre-v3-$TS
DB_BACKUP=$BACKUP/memory-pre-v3-$TS.sqlite
REPORT=$DATA/migration-v3-report.json

restore() {
  echo "!! maintenance failed, restoring pre-v3 code and database" >&2
  systemctl stop "$SERVICE" || true
  if [ -d "$CODE_BACKUP" ]; then
    cp -a "$CODE_BACKUP/." "$SERVER/"
  fi
  if [ -f "$DB_BACKUP" ]; then
    cp "$DB_BACKUP" "$DB"
    rm -f "$DB-wal" "$DB-shm"
  fi
  chown ei-web:ei-web "$DB" 2>/dev/null || true
  systemctl start "$SERVICE" || true
  systemctl status "$SERVICE" --no-pager -n 20 || true
}
trap restore ERR

mkdir -p "$BACKUP"
echo "[1/8] stop service"
systemctl stop "$SERVICE"

echo "[2/8] backup code and database"
cp -a "$SERVER" "$CODE_BACKUP"
python3 "$WORK/backup_db.py" "$DB_BACKUP" > "$DB_BACKUP.stdout.json"
cat "$DB_BACKUP.stdout.json"

echo "[3/8] run P1 migration as ei-web"
runuser -u ei-web -- env \
  MEMORY_DB_PATH="$DB" \
  SESSION_TITLE_MAP="$WORK/session_titles.json" \
  MIGRATION_REPORT="$REPORT" \
  python3 "$WORK/migrate_memory_v3.py" > "$WORK/migration_stdout.json"

echo "[4/8] rebuild FTS"
runuser -u ei-web -- env MEMORY_DB_PATH="$DB" python3 "$WORK/rebuild_fts.py" > "$WORK/rebuild_fts.json"

echo "[5/8] deploy code"
install -o ei-web -g ei-web -m 0644 "$STAGE/memory-intent.mjs" "$SERVER/memory-intent.mjs"
install -o ei-web -g ei-web -m 0644 "$STAGE/memory.mjs" "$SERVER/memory.mjs"
install -o ei-web -g ei-web -m 0644 "$STAGE/gateway.mjs" "$SERVER/gateway.mjs"

echo "[6/8] start service"
systemctl start "$SERVICE"
sleep 2
systemctl is-active "$SERVICE"

echo "[7/8] verify db"
python3 - "$DB" <<'PY'
import json, sqlite3, sys
db = sqlite3.connect(sys.argv[1], timeout=30)
print("integrity", db.execute("PRAGMA integrity_check").fetchone()[0])
for table in ("events", "memories", "profile_facts", "summary_points"):
    print(table, db.execute(f"SELECT count(*) FROM {table}").fetchone()[0])
print("memory_status", db.execute("SELECT status, count(*) FROM memories GROUP BY status").fetchall())
print("fact_status", db.execute("SELECT status, count(*) FROM profile_facts GROUP BY status").fetchall())
print("event_sources", db.execute("SELECT source_type, count(*) FROM events GROUP BY source_type ORDER BY 2 DESC").fetchall())
db.close()
PY

echo "[8/8] service log tail"
journalctl -u "$SERVICE" -n 20 --no-pager || true
echo "OK $TS"
