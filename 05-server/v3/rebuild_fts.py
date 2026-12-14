#!/usr/bin/env python3
import json
import os
import sqlite3

db = sqlite3.connect(os.environ.get("MEMORY_DB_PATH", "<data-dir>/memory.sqlite"), timeout=30)
db.execute("PRAGMA busy_timeout = 30000")
db.execute("INSERT INTO event_fts(event_fts) VALUES('rebuild')")
db.execute("INSERT INTO memory_fts(memory_fts) VALUES('rebuild')")
db.execute("INSERT INTO summary_fts(summary_fts) VALUES('rebuild')")
db.commit()
counts = {
    "events": db.execute("SELECT count(*) FROM event_fts").fetchone()[0],
    "memories": db.execute("SELECT count(*) FROM memory_fts").fetchone()[0],
    "summaries": db.execute("SELECT count(*) FROM summary_fts").fetchone()[0],
}
db.close()
print(json.dumps(counts, ensure_ascii=False))
