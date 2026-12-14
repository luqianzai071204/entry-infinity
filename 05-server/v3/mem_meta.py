#!/usr/bin/env python3
# -*- coding: utf-8 -*-
import sqlite3, json
p='<data-dir>/memory.sqlite'
c=sqlite3.connect('file:%s?mode=ro'%p, uri=True)
def dump(sql,*params):
    try:
        cur=c.execute(sql,params); cols=[d[0] for d in cur.description]
        rows=[dict(zip(cols,r)) for r in cur.fetchall()]
        print(json.dumps({'sql':sql,'rows':rows},ensure_ascii=False,default=str),flush=True)
    except Exception as e: print(json.dumps({'sql':sql,'error':str(e)},ensure_ascii=False),flush=True)
print('EVENT_INFO',flush=True)
dump("SELECT id,role,source_type,profile_eligible,session_id,created_at,substr(body,1,60) body,substr(metadata,1,500) metadata FROM events WHERE id IN ('evt_d91b48d51ba87e8a3dda','evt_c8484a43dc6652fc08d6')")
print('EVENT_COLS',flush=True)
dump("PRAGMA table_info(events)")
print('ASSISTANT_TURNS',flush=True)
dump("SELECT id,created_at,length(body) len,substr(body,1,80) body FROM events WHERE role='assistant' AND instr(body,'红龙血')>0 LIMIT 5")
print('DONE',flush=True)
