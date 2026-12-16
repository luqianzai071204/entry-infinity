import sqlite3, sys
db = "<data-dir>/knowledge/archive.sqlite"
con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
for q in ['text:"耀夜"', '"耀夜"']:
    try:
        rows = con.execute("select count(*) from archive_fts where archive_fts match ?", (q,)).fetchone()[0]
        print(q, "count", rows)
        for row in con.execute("select d.id,d.title,substr(f.text,1,70) from archive_fts f join archive_docs d on d.id=f.doc_id where f match ? order by bm25(f) limit 3", (q,)):
            print("  ", row[0], repr(row[1])[:40], repr(row[2])[:90])
    except Exception as e:
        print(q, "ERR", e)
con.close()
