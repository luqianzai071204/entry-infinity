#!/usr/bin/env python3
# -*- coding: utf-8 -*-
import sqlite3, json
p='<data-dir>/archive.sqlite'
c=sqlite3.connect('file:%s?mode=ro'%p, uri=True)
def q(sql,*params):
    try:
        cur=c.execute(sql,params); cols=[d[0] for d in cur.description]
        out=[dict(zip(cols,r)) for r in cur.fetchall()]
        print(json.dumps({'sql':sql,'rows':out},ensure_ascii=False),flush=True)
    except Exception as e: print(json.dumps({'sql':sql,'error':str(e)},ensure_ascii=False),flush=True)
print('ITEMS',flush=True)
q("SELECT item_id,title,authority,status,duplicate_of,substr(hash,1,12) hash,original_chars FROM archive_items WHERE instr(title,'阿瓦隆帝国与耀夜')>0 OR instr(title,'A.E.U.I')>0 OR item_id='C033' ORDER BY item_id")
print('DUP GROUPS',flush=True)
q("SELECT count(*) groups, sum(c) rows FROM (SELECT hash,count(*) c FROM archive_items WHERE hash IS NOT NULL AND trim(hash)!='' GROUP BY hash HAVING c>1)")
q("SELECT substr(hash,1,12) hash,count(*) c,group_concat(item_id) ids FROM archive_items WHERE hash IS NOT NULL AND trim(hash)!='' GROUP BY hash HAVING c>1 ORDER BY c DESC LIMIT 10")
print('DOCS',flush=True)
q("SELECT item_id,doc_type,authority,role,length(text) len,substr(text,1,700) text FROM archive_docs WHERE item_id IN ('ATT-0005','ATT-0007','C033','AV-WD-0001') ORDER BY item_id,seq")
print('CHUNK COUNTS',flush=True)
q("SELECT item_id,count(*) chunks,sum(length(text)) chars FROM archive_chunks WHERE item_id IN ('ATT-0005','ATT-0007','C033','AV-WD-0001') GROUP BY item_id")
print('DONE',flush=True)
