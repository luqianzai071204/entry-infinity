#!/usr/bin/env python3
# -*- coding: utf-8 -*-
import sqlite3, json
p='<data-dir>/archive.sqlite'
c=sqlite3.connect('file:%s?mode=ro'%p, uri=True)
def q(sql):
    try:
        cur=c.execute(sql); cols=[d[0] for d in cur.description]
        print(json.dumps([dict(zip(cols,r)) for r in cur.fetchall()],ensure_ascii=False),flush=True)
    except Exception as e: print(json.dumps({'error':str(e)},ensure_ascii=False),flush=True)
print('SCHEMA',flush=True)
q("SELECT name,sql FROM sqlite_master WHERE name IN ('archive_items','archive_docs','archive_chunks','archive_fts')")
print('INDEXES',flush=True)
for t in ('archive_items','archive_docs','archive_chunks'):
    print(t,flush=True)
    q("PRAGMA index_list(%s)"%t)
    for i in c.execute("PRAGMA index_list(%s)"%t).fetchall():
        print(i[1],flush=True); q("PRAGMA index_info(%s)"%i[1])
print('DONE',flush=True)
