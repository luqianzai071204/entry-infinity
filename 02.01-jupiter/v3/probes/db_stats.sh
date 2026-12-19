#!/bin/bash
set -euo pipefail
ls -lh "<data-dir>"/memory.sqlite* "<data-dir>"/archive.sqlite* 2>&1
echo '---'
python3 - <<'PY'
import sqlite3, time
p='"<data-dir>"/memory.sqlite'
t=time.time(); c=sqlite3.connect('file:%s?mode=ro'%p, uri=True)
print('connect', time.time()-t)
for q in ["select count(*) from memories", "select count(*) from events", "select count(*) from memory_fts", "select count(*) from event_fts", "select count(*) from summaries"]:
    t=time.time(); print(q, c.execute(q).fetchone()[0], round(time.time()-t,3))
PY