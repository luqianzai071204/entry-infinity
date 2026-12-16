#!/bin/bash
set -euo pipefail
cd "<home>"/chat-v3
mkdir -p test
rm -f test/rollback-drill.sqlite
start=$(date +%s%N)
cp /var/backups/chat-infinity/memory-pre-v3-20261203-163446.sqlite test/rollback-drill.sqlite
end=$(date +%s%N)
elapsed_ms=$(( (end - start) / 1000000 ))
chown "<user>":"<user>" test/rollback-drill.sqlite
python3 - "$elapsed_ms" <<'PY'
import json, sqlite3, sys
ms = int(sys.argv[1])
db = sqlite3.connect('"<home>"/chat-v3/test/rollback-drill.sqlite')
cur = db.cursor()
cur.execute('PRAGMA integrity_check')
integrity = cur.fetchone()[0]
tables = ['events','memories','summaries','summary_points','profile_facts','topics','topic_members']
counts = {}
for t in tables:
    try:
        cur.execute(f'SELECT count(*) FROM {t}')
        counts[t] = cur.fetchone()[0]
    except Exception as exc:
        counts[t] = str(exc)
print(json.dumps({'copyMs': ms, 'integrity': integrity, 'counts': counts}, ensure_ascii=False, indent=2))
PY
sha256sum "<srv-dir>"/chat-infinity-v2/server/gateway.mjs /var/backups/chat-infinity/server-pre-v3-20261203-163446/gateway.mjs 2>/dev/null || true
