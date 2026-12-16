#!/usr/bin/env python3
# -*- coding: utf-8 -*-
import sqlite3, json, sys
p='<data-dir>/archive.sqlite'
c=sqlite3.connect('file:%s?mode=ro'%p, uri=True)
def q(sql):
    try:
        cur=c.execute(sql)
        cols=[d[0] for d in cur.description]
        out=[dict(zip(cols,r)) for r in cur.fetchall()]
        print(json.dumps({'sql':sql,'rows':out},ensure_ascii=False), flush=True)
        return out
    except Exception as e:
        print(json.dumps({'sql':sql,'error':str(e)},ensure_ascii=False), flush=True)
        return []
print('STEP schema', flush=True)
q("SELECT name,sql FROM sqlite_master WHERE name IN ('archive_items','archive_docs','archive_chunks','archive_fts')")
print('STEP stat', flush=True)
q("SELECT tbl,idx,stat FROM sqlite_stat1 WHERE tbl IN ('archive_items','archive_docs','archive_chunks','archive_fts')")
print('STEP counts', flush=True)
for t in ['archive_items','archive_docs','archive_chunks','archive_fts']:
    q("SELECT count(*) c FROM %s" % t)
print('STEP titles', flush=True)
q("SELECT item_id,title,authority FROM archive_items WHERE instr(title,'阿瓦隆')>0 ORDER BY item_id LIMIT 20")
print('STEP authority', flush=True)
q("SELECT authority,count(*) c FROM archive_docs GROUP BY authority ORDER BY c DESC")
print('STEP role', flush=True)
q("SELECT role,count(*) c FROM archive_docs GROUP BY role ORDER BY c DESC")
print('DONE', flush=True)
