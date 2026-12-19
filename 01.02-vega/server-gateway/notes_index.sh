#!/bin/bash
# 写回落地：B0/notes/*.json -> archive.db items -> 重建 pdlm 索引(desk, 落新文件后原子换入) -> 刷新知识块(root)
set -u
D=<home>/pdlm
L=<home>/Documents/archives/chatgpt/library
Q="$L/B0_待定收件箱/notes"
DB="$L/00_档案馆/_data/archive.db"
IDX="$L/_search/pdlm.sqlite"

[ -d "$Q" ] || exit 0
shopt -s nullglob
pending=("$Q"/*.json)
[ ${#pending[@]} -eq 0 ] && exit 0

python3 - "$Q" "$DB" <<'PY'
import json, sqlite3, sys, os, glob, datetime
q, db = sys.argv[1], sys.argv[2]
applied = 0
today = datetime.date.today().isoformat()
con = sqlite3.connect(db, timeout=20)
try:
    for p in sorted(glob.glob(os.path.join(q, "*.json"))):
        try:
            m = json.load(open(p, encoding="utf-8"))
        except Exception:
            os.remove(p); continue
        did = m["doc_id"]
        row = con.execute("SELECT created FROM items WHERE item_id=?", (did,)).fetchone()
        created = row[0] if row and row[0] else today
        con.execute(
            "INSERT INTO items(item_id,item_type,title,text_path,status,access,tags,created,updated,hash,original_chars,note) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?) "
            "ON CONFLICT(item_id) DO UPDATE SET title=excluded.title,text_path=excluded.text_path,"
            "tags=excluded.tags,updated=excluded.updated,hash=excluded.hash,original_chars=excluded.original_chars",
            (did, "note", m["title"], m["text_path"], "ok", "private", ";".join(m.get("tags") or []),
             created, today, m["content_hash"], str(m.get("chars", 0)), "edge:" + str(m.get("agent", "edge"))[:40]),
        )
        os.remove(p)
        applied += 1
    con.commit()
finally:
    con.close()
print("items upserted: %d" % applied)
PY

# 索引重建不再原地写：先建到同目录临时文件，成功后再 mv 原子换入。
# 原地重建要 40s，这 40s 里网关每来一个查询都可能读到「写了一半」的库；
# 同目录 mv 是原子改名，读端要么看到旧库、要么看到新库，不会看到半成品。
NEW="$IDX.new.$$"
rm -f "$NEW"
if ! runuser -u <user> -- flock -n "$D/.build.lock" python3 "$D/pdlm_index.py" build --db "$NEW"; then
  echo "index busy or build failed"; rm -f "$NEW"; exit 0
fi
if ! python3 - "$NEW" <<'PY'
import sqlite3, sys
con = sqlite3.connect(sys.argv[1])
try:
    ok = con.execute("PRAGMA integrity_check").fetchone()[0]
    n = con.execute("SELECT count(*) FROM chunks").fetchone()[0]
finally:
    con.close()
print("integrity=%s chunks=%d" % (ok, n))
sys.exit(0 if ok == "ok" and n > 0 else 1)
PY
then
  echo "new index rejected, keep old"; rm -f "$NEW"; exit 1
fi
chmod 644 "$NEW"
mv -f "$NEW" "$IDX"
echo "index swapped $(date -Is)"

PDLM_INDEX_DB="$IDX" EI_KNOW_OUT=/var/www/ei-models/know python3 "$D/know_build.py" || { echo "know_build failed"; exit 0; }
echo "done $(date -Is)"