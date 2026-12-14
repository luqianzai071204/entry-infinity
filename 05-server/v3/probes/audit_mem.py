#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Fast read-only structural audit: memory.sqlite only (archive schema separate)."""
import json
import os
import sqlite3

DB = "<data-dir>/memory.sqlite"


def ro(path):
    return sqlite3.connect(f"file:{path}?mode=ro", uri=True)


def one(c, sql, *p):
    try:
        row = c.execute(sql, p).fetchone()
        return row[0] if row else None
    except Exception as e:
        return "ERROR: %s" % e


def many(c, sql, *p):
    try:
        cur = c.execute(sql, p)
        cols = [d[0] for d in cur.description]
        return [dict(zip(cols, r)) for r in cur.fetchall()]
    except Exception as e:
        return [{"error": str(e)}]


def idx(c, t):
    out = []
    for i in many(c, "PRAGMA index_list(%s)" % t):
        ii = many(c, "PRAGMA index_info(%s)" % i["name"])
        out.append({"name": i["name"], "unique": i["unique"], "origin": i["origin"], "columns": [x["name"] for x in ii]})
    return out


def plan(c, sql, *p):
    return many(c, "EXPLAIN QUERY PLAN " + sql, *p)


def main():
    c = ro(DB)
    tables = many(c, "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE type IN ('table','view','index','trigger') ORDER BY type,name")
    names = [t["name"] for t in tables if t["type"] == "table"]
    counts = {n: one(c, "SELECT count(*) FROM %s" % n) for n in names}
    rep = {
        "file": {"path": DB, "bytes": os.path.getsize(DB), "walBytes": os.path.getsize(DB + "-wal") if os.path.exists(DB + "-wal") else 0},
        "sqlite": sqlite3.sqlite_version,
        "journal": one(c, "PRAGMA journal_mode"),
        "pageSize": one(c, "PRAGMA page_size"),
        "pageCount": one(c, "PRAGMA page_count"),
        "freelist": one(c, "PRAGMA freelist_count"),
        "counts": counts,
        "indexes": {t: idx(c, t) for t in ["events", "memories", "profile_facts", "summary_points", "topics", "topic_members"]},
        "schema": [t for t in tables if t["type"] in ("table", "index", "trigger")],
        "dist": {
            "memories_status": many(c, "SELECT status,count(*) c FROM memories GROUP BY status ORDER BY c DESC"),
            "memories_source": many(c, "SELECT source_type,count(*) c FROM memories GROUP BY source_type ORDER BY c DESC"),
            "events_source": many(c, "SELECT role,source_type,count(*) c FROM events GROUP BY role,source_type ORDER BY c DESC"),
            "profile": many(c, "SELECT status,source_type,count(*) c FROM profile_facts GROUP BY status,source_type ORDER BY c DESC"),
            "summaries": many(c, "SELECT status,count(*) c FROM summaries GROUP BY status ORDER BY c DESC"),
        },
        "quality": {
            "memory_event_missing": one(c, "SELECT count(*) FROM memories x LEFT JOIN events e ON e.id=x.event_id WHERE x.event_id IS NOT NULL AND x.event_id!='' AND e.id IS NULL"),
            "memory_event_null": one(c, "SELECT count(*) FROM memories WHERE event_id IS NULL OR event_id=''"),
            "memory_dup_groups": one(c, "SELECT count(*) FROM (SELECT text,count(*) c FROM memories GROUP BY text HAVING c>1)"),
            "memory_dup_rows": one(c, "SELECT count(*) FROM memories WHERE text IN (SELECT text FROM memories GROUP BY text HAVING count(*)>1)"),
            "memory_short": one(c, "SELECT count(*) FROM memories WHERE length(trim(text))<4"),
            "accepted_assistant": one(c, "SELECT count(*) FROM memories WHERE status='accepted' AND source_type='assistant_output'"),
            "accepted_question": one(c, "SELECT count(*) FROM memories WHERE status='accepted' AND source_type='owner_question'"),
            "profile_ev_missing": one(c, "SELECT count(*) FROM profile_facts x LEFT JOIN events e ON e.id=x.evidence_event_id WHERE x.evidence_event_id IS NOT NULL AND x.evidence_event_id!='' AND e.id IS NULL"),
            "profile_ev_null": one(c, "SELECT count(*) FROM profile_facts WHERE evidence_event_id IS NULL OR evidence_event_id=''"),
            "summary_points_orphan": one(c, "SELECT count(*) FROM summary_points x LEFT JOIN summaries s ON s.id=x.summary_id WHERE s.id IS NULL"),
            "fts_memory_rows": one(c, "SELECT count(*) FROM memory_fts"),
            "fts_event_rows": one(c, "SELECT count(*) FROM event_fts"),
            "fts_summary_rows": one(c, "SELECT count(*) FROM summary_fts"),
            "fts_memory_missing": one(c, "SELECT count(*) FROM memories x LEFT JOIN memory_fts f ON f.memory_id=x.id WHERE f.memory_id IS NULL"),
            "fts_memory_orphan": one(c, "SELECT count(*) FROM memory_fts f LEFT JOIN memories x ON x.id=f.memory_id WHERE x.id IS NULL"),
            "avalon_mem": one(c, "SELECT count(*) FROM memories WHERE text LIKE '%阿瓦隆%' OR quote LIKE '%阿瓦隆%'"),
            "avalon_evt": one(c, "SELECT count(*) FROM events WHERE body LIKE '%阿瓦隆%' OR quote LIKE '%阿瓦隆%'"),
        },
        "avalon_memories": many(c, "SELECT id,status,source_type,profile_eligible,length(text) len,substr(text,1,110) text FROM memories WHERE text LIKE '%阿瓦隆%' OR quote LIKE '%阿瓦隆%' ORDER BY updated_at DESC LIMIT 10"),
        "avalon_events": many(c, "SELECT id,role,source_type,profile_eligible,length(body) len,substr(body,1,110) body FROM events WHERE body LIKE '%阿瓦隆%' OR quote LIKE '%阿瓦隆%' ORDER BY created_at DESC LIMIT 10"),
        "plans": {
            "memory_fts": plan(c, "SELECT m.id,m.text,bm25(memory_fts) rank FROM memory_fts JOIN memories m ON m.id=memory_fts.memory_id WHERE memory_fts MATCH ? AND m.status='accepted' AND m.source_type!='assistant_output' ORDER BY rank LIMIT 8", '"阿瓦隆"'),
            "event_fts": plan(c, "SELECT e.id,e.body,bm25(event_fts) rank FROM event_fts JOIN events e ON e.id=event_fts.event_id WHERE event_fts MATCH ? AND e.role='user' AND e.source_type!='assistant_output' ORDER BY rank LIMIT 8", '"阿瓦隆"'),
            "memory_like": plan(c, "SELECT id,text FROM memories WHERE status='accepted' AND source_type!='assistant_output' AND (text LIKE ? OR quote LIKE ?) ORDER BY updated_at DESC LIMIT 8", "%阿瓦隆%", "%阿瓦隆%"),
            "profile": plan(c, "SELECT id,key,value FROM profile_facts WHERE status='accepted' ORDER BY updated_at DESC LIMIT 16"),
        },
    }
    print(json.dumps(rep, ensure_ascii=False, indent=2, default=str))


if __name__ == "__main__":
    main()
