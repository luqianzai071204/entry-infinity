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
print('ITEMS_NO_DOCS',flush=True)
q("SELECT count(*) items, sum(CASE WHEN d.item_id IS NULL THEN 1 ELSE 0 END) no_docs FROM archive_items i LEFT JOIN (SELECT DISTINCT item_id FROM archive_docs) d ON d.item_id=i.item_id")
print('ATT_PATHS',flush=True)
q("SELECT item_id,title,status,source_path,text_path,fulltext_path,original_chars,note,pending_reason FROM archive_items WHERE item_id IN ('ATT-0005','ATT-0006','ATT-0007','ATT-0008')")
print('DOCS_TITLE',flush=True)
q("SELECT id,item_id,doc_type,authority,role,title,length(text) len,substr(text,1,200) text FROM archive_docs WHERE instr(title,'阿瓦隆帝国与耀夜')>0 OR instr(title,'A.E.U.I')>0 LIMIT 10")
print('DOCS_NULL_ITEM',flush=True)
q("SELECT count(*) c FROM archive_docs WHERE item_id IS NULL OR item_id=''")
print('DOCS_NO_CHUNKS',flush=True)
q("SELECT count(*) c FROM archive_docs d LEFT JOIN archive_chunks c ON c.doc_id=d.id WHERE c.id IS NULL")
print('DONE',flush=True)
