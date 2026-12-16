#!/usr/bin/env python3
import json
import os
import sqlite3
import sys

src_path = "<data-dir>/memory.sqlite"
dst_path = sys.argv[1]
if os.path.exists(dst_path):
    os.remove(dst_path)
src = sqlite3.connect(src_path, timeout=30)
dst = sqlite3.connect(dst_path)
src.backup(dst)
dst.execute("PRAGMA wal_checkpoint(TRUNCATE)")
counts = {}
for table in ("events", "memories", "summaries", "summary_points", "profile_facts", "topics", "topic_members"):
    counts[table] = dst.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
integrity = dst.execute("PRAGMA integrity_check").fetchone()[0]
dst.close()
src.close()
report = {"path": dst_path, "size": os.path.getsize(dst_path), "counts": counts, "integrity": integrity}
with open(dst_path + ".json", "w", encoding="utf-8") as fh:
    json.dump(report, fh, ensure_ascii=False, indent=2)
print(json.dumps(report, ensure_ascii=False, indent=2))
