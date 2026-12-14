import sqlite3, re
db = "<data-dir>/knowledge/archive.sqlite"
con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
con.row_factory = sqlite3.Row
q = "耀夜"
rows = con.execute("select id,title,doc_type,doc_date,text from archive_docs where instr(text, ?) > 0 limit 20", (q,)).fetchall()
print("body hits", len(rows))
for r in rows[:5]:
    i = r["text"].find(q)
    s = max(0, i-40); e = min(len(r["text"]), i+80)
    snip = re.sub(r"\s+", " ", r["text"][s:e]).strip()
    print(r["id"], repr(r["title"])[:50], repr(snip)[:140])
con.close()
