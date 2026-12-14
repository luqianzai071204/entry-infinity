#!/usr/bin/env python3
import os
import sqlite3

SRC = "<data-dir>/memory.sqlite"
DST = "<home>/chat-v3/test/memory-test.sqlite"
os.makedirs(os.path.dirname(DST), exist_ok=True)
if os.path.exists(DST):
    os.remove(DST)
src = sqlite3.connect(SRC, timeout=30)
dst = sqlite3.connect(DST)
src.backup(dst)
dst.execute("PRAGMA wal_checkpoint(TRUNCATE)")
dst.close()
src.close()
print(DST, os.path.getsize(DST))
