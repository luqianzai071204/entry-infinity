import sqlite3, json, re, sys
from pathlib import Path
sys.path.insert(0, '<home>/pdlm')
import pdlm_index
DB = Path('<srv-dir>/library/_search/pdlm.sqlite')
con = sqlite3.connect(f'file:{DB}?mode=ro', uri=True)
con.row_factory = sqlite3.Row
print('db', DB, DB.stat().st_size)
for t in ('items_meta','chunks','chunk_fts','cards','aliases'):
    try:
        print(t, con.execute(f'SELECT count(*) FROM {t}').fetchone()[0])
    except Exception as e:
        print(t, 'ERR', e)

q = '耀夜'
print('\n--- search_index ---')
res = pdlm_index.search_index(DB, q, 20)
print(json.dumps(res, ensure_ascii=False, indent=2)[:6000])

print('\n--- LIKE chunks ---')
rows = con.execute("SELECT chunk_id,item_id,title,chunk_index,path,item_type,length(text) n, text FROM chunks WHERE text LIKE ? LIMIT 100", (f'%{q}%',)).fetchall()
print('rows', len(rows))
for r in rows[:30]:
    txt = (r['text'] or '').replace('\n',' ')
    p = txt.find(q)
    print(r['item_id'], '|', r['title'], '| chunk', r['chunk_index'], '|', r['path'], '|', txt[max(0,p-40):p+60])

print('\n--- items title/tags LIKE ---')
rows2 = con.execute("SELECT item_id,title,tags,text_path,summary_path FROM items_meta WHERE title LIKE ? OR tags LIKE ? OR text_path LIKE ? LIMIT 100", (f'%{q}%',f'%{q}%',f'%{q}%')).fetchall()
print('rows', len(rows2))
for r in rows2[:30]:
    print(r['item_id'], '|', r['title'], '|', r['tags'], '|', r['text_path'])

print('\n--- fts phrase query ---')
for expr in ['"耀夜"', '"耀" OR "夜"']:
    try:
        rows3 = con.execute("SELECT c.item_id,c.title,c.chunk_index, bm25(chunk_fts,0.0,0.0,0.0,1.0) score FROM chunk_fts JOIN chunks c ON c.chunk_id=chunk_fts.chunk_id WHERE chunk_fts MATCH ? ORDER BY score ASC LIMIT 30", (expr,)).fetchall()
        print(expr, len(rows3))
        for r in rows3[:10]: print(' ', r['item_id'], r['title'], r['chunk_index'], round(r['score'],4))
    except Exception as e:
        print(expr, 'ERR', e)

print('\n--- archive terms ---')
adb = Path('<srv-dir>/library/00_档案馆/_data/archive.db')
if adb.exists():
    ac = sqlite3.connect(f'file:{adb}?mode=ro', uri=True)
    ac.row_factory = sqlite3.Row
    try:
        tr = ac.execute("SELECT term,item_id,weight,term_type FROM terms WHERE term LIKE ? LIMIT 60", (f'%{q}%',)).fetchall()
        print('terms', len(tr))
        for r in tr[:30]: print(dict(r))
    except Exception as e: print('terms ERR', e)
    try:
        print('items count', ac.execute('SELECT count(*) FROM items').fetchone()[0])
    except Exception as e: print('items ERR', e)
con.close()
