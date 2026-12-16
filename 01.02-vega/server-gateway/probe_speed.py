import sqlite3, time, re
db="<data-dir>/knowledge/archive.sqlite"
con=sqlite3.connect(f"file:{db}?mode=ro",uri=True); con.row_factory=sqlite3.Row
q="耀夜"
for sql in [
 "select d.id,d.title,substr(c.text,1,80) from archive_chunks c join archive_docs d on d.id=c.doc_id where instr(c.text,?)>0 limit 30",
 "select d.id,d.title,substr(d.text,1,80) from archive_docs d where instr(d.text,?)>0 limit 30",
]:
 t=time.time(); rows=con.execute(sql,(q,)).fetchall(); print(round(time.time()-t,3), len(rows)); print([r[0] for r in rows[:6]])
con.close()
