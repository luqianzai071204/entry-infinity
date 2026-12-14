#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Read-only archive.sqlite schema/index/provenance audit (targeted counts only)."""
import json, os, sqlite3

DB = "<data-dir>/archive.sqlite"
c = sqlite3.connect("file:%s?mode=ro" % DB, uri=True)


def one(sql, *p):
    try:
        r = c.execute(sql, p).fetchone()
        return r[0] if r else None
    except Exception as e:
        return "ERROR: %s" % e


def many(sql, *p):
    try:
        cur = c.execute(sql, p)
        cols = [d[0] for d in cur.description]
        return [dict(zip(cols, r)) for r in cur.fetchall()]
    except Exception as e:
        return [{"error": str(e)}]


def idx(t):
    out = []
    for i in many("PRAGMA index_list(%s)" % t):
        out.append({"name": i["name"], "unique": i["unique"], "origin": i["origin"],
                    "columns": [x["name"] for x in many("PRAGMA index_info(%s)" % i["name"])]})
    return out


base = ["archive_items", "archive_docs", "archive_chunks", "archive_assets", "archive_terms", "archive_links", "archive_sources", "archive_series", "archive_cases", "archive_ft"]
# correct fts name is archive_fts
base = [b for b in base if b != "archive_ft"] + ["archive_fts"]
counts = {b: one("SELECT count(*) FROM %s" % b) for b in base}
rep = {
    "file": {"path": DB, "bytes": os.path.getsize(DB),
             "walBytes": os.path.getsize(DB + "-wal") if os.path.exists(DB + "-wal") else 0},
    "journal": one("PRAGMA journal_mode"),
    "pageSize": one("PRAGMA page_size"),
    "pageCount": one("PRAGMA page_count"),
    "freelist": one("PRAGMA freelist_count"),
    "counts": counts,
    "indexes": {t: idx(t) for t in ["archive_items", "archive_docs", "archive_chunks", "archive_fts"]},
    "schema": many("SELECT type,name,sql FROM sqlite_master WHERE type IN ('table','index','trigger') AND name NOT LIKE 'archive_fts_%' ORDER BY type,name"),
    "authority": many("SELECT authority,count(*) c FROM archive_docs GROUP BY authority ORDER BY c DESC"),
    "roles": many("SELECT role,count(*) c FROM archive_docs GROUP BY role ORDER BY c DESC"),
    "doc_type": many("SELECT doc_type,count(*) c FROM archive_docs GROUP BY doc_type ORDER BY c DESC"),
    "quality": {
        "docs_missing_item": one("SELECT count(*) FROM archive_docs WHERE item_id IS NULL OR item_id=''"),
        "chunks_missing_item": one("SELECT count(*) FROM archive_chunks WHERE item_id IS NULL OR item_id=''"),
        "chunks_missing_doc": one("SELECT count(*) FROM archive_chunks c LEFT JOIN archive_docs d ON d.id=c.doc_id WHERE d.id IS NULL"),
        "fts_rows": one("SELECT count(*) FROM archive_fts"),
        "fts_orphan": one("SELECT count(*) FROM archive_fts f LEFT JOIN archive_chunks c ON c.id=f.chunk_id WHERE c.id IS NULL"),
        "fts_missing": one("SELECT count(*) FROM archive_chunks c LEFT JOIN archive_fts f ON f.chunk_id=c.id WHERE f.chunk_id IS NULL"),
        "items_without_docs": one("SELECT count(*) FROM archive_items i LEFT JOIN (SELECT DISTINCT item_id FROM archive_docs) d ON d.item_id=i.item_id WHERE d.item_id IS NULL"),
        "duplicate_hash_groups": one("SELECT count(*) FROM (SELECT hash,count(*) c FROM archive_docs GROUP BY hash HAVING c>1)"),
        "avalon_docs": one("SELECT count(*) FROM archive_docs WHERE instr(text,'阿瓦隆')>0 OR instr(title,'阿瓦隆')>0"),
        "avalon_items": one("SELECT count(*) FROM archive_items WHERE instr(title,'阿瓦隆')>0 OR instr(description,'阿瓦隆')>0"),
        "assistant_docs": one("SELECT count(*) FROM archive_docs WHERE authority='assistant_output' OR role='assistant'"),
        "assistant_avalon_docs": one("SELECT count(*) FROM archive_docs WHERE (authority='assistant_output' OR role='assistant') AND (instr(text,'阿瓦隆')>0 OR instr(title,'阿瓦隆')>0)"),
    },
    "avalon_items": many("SELECT item_id,title,authority,substr(description,1,120) description FROM archive_items WHERE instr(title,'阿瓦隆')>0 OR instr(description,'阿瓦隆')>0 ORDER BY item_id LIMIT 12"),
    "avalon_docs": many("SELECT item_id,authority,role,substr(title,1,80) title,length(text) len,substr(text,1,100) text FROM archive_docs WHERE instr(text,'阿瓦隆')>0 OR instr(title,'阿瓦隆')>0 ORDER BY chars DESC LIMIT 12"),
    "plans": {
        "fts": many("EXPLAIN QUERY PLAN SELECT c.id,c.item_id,bm25(archive_fts) rank FROM archive_fts JOIN archive_chunks c ON c.id=archive_fts.chunk_id WHERE archive_fts MATCH ? AND c.item_id IS NOT NULL AND c.item_id!='' ORDER BY rank LIMIT 6", '"阿瓦隆"'),
        "like": many("EXPLAIN QUERY PLAN SELECT c.id,c.item_id FROM archive_chunks c WHERE c.text LIKE ? AND c.item_id IS NOT NULL ORDER BY c.created_at DESC LIMIT 6", "%阿瓦隆%"),
        "item": many("EXPLAIN QUERY PLAN SELECT item_id,title FROM archive_items WHERE item_id LIKE ? LIMIT 6", "%ATT%"),
    },
}
print(json.dumps(rep, ensure_ascii=False, indent=2, default=str))
