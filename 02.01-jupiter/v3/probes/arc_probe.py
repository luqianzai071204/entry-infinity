#!/usr/bin/env python3
# -*- coding: utf-8 -*-
import sqlite3, json, sys
p='<data-dir>/archive.sqlite'
c=sqlite3.connect('file:%s?mode=ro'%p, uri=True)
terms=['多尔多鲁加','红龙血','147940','147,940','180万','25.5','前107','英雄王','群岛王国','圣杯','布尼塔','克拉克','德梵特','A.E.U.I','AvalonOS']
for t in terms:
    print('TERM',t,flush=True)
    try:
        rows=c.execute("""SELECT c.item_id, d.title, d.authority, d.role, substr(c.text,1,160) text, length(c.text) chars
                          FROM archive_fts JOIN archive_chunks c ON c.id=archive_fts.chunk_id
                          JOIN archive_docs d ON d.id=c.doc_id
                          WHERE archive_fts MATCH ? LIMIT 6""", ('"%s"'%t.replace('"','""'),)).fetchall()
        for r in rows:
            print(json.dumps({'item':r[0],'title':r[1],'authority':r[2],'role':r[3],'text':r[4],'chars':r[5]},ensure_ascii=False),flush=True)
        if not rows: print('NO_HIT',flush=True)
    except Exception as e:
        print('ERR',e,flush=True)
print('DONE',flush=True)

