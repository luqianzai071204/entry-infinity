#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Read-only memory.sqlite schema/index/quality audit, avoiding FTS shadow-table counts."""
import json, os, sqlite3, sys

DB = "<data-dir>/memory.sqlite"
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


def step(name, fn):
    print("STEP", name, file=sys.stderr, flush=True)
    return fn()


print("STEP start", file=sys.stderr, flush=True)
tables = many("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE type IN ('table','index','trigger') AND (name NOT LIKE '%_fts_%' OR name IN ('memory_fts','event_fts','summary_fts','archive_fts')) ORDER BY type,name")
base = [t["name"] for t in tables if t["type"] == "table" and not t["name"].startswith("sqlite_")]
counts = {n: one("SELECT count(*) FROM %s" % n) for n in base}

rep = {
    "file": {"path": DB, "bytes": os.path.getsize(DB),
             "walBytes": os.path.getsize(DB + "-wal") if os.path.exists(DB + "-wal") else 0},
    "sqlite": sqlite3.sqlite_version,
    "journal": one("PRAGMA journal_mode"),
    "pageSize": one("PRAGMA page_size"),
    "pageCount": one("PRAGMA page_count"),
    "freelist": one("PRAGMA freelist_count"),
    "counts": counts,
    "indexes": {t: idx(t) for t in ["events", "memories", "profile_facts", "summary_points", "topics", "topic_members"]},
    "schema": tables,
    "dist": {
        "memories_status": many("SELECT status,count(*) c FROM memories GROUP BY status ORDER BY c DESC"),
        "memories_source": many("SELECT source_type,count(*) c FROM memories GROUP BY source_type ORDER BY c DESC"),
        "events_source": many("SELECT role,source_type,count(*) c FROM events GROUP BY role,source_type ORDER BY c DESC"),
        "profile": many("SELECT status,source_type,count(*) c FROM profile_facts GROUP BY status,source_type ORDER BY c DESC"),
        "summary_status": many("SELECT status,count(*) c FROM summaries GROUP BY status ORDER BY c DESC"),
    },
    "quality": {
        "memory_event_missing": one("SELECT count(*) FROM memories x LEFT JOIN events e ON e.id=x.event_id WHERE x.event_id IS NOT NULL AND x.event_id!='' AND e.id IS NULL"),
        "memory_event_null": one("SELECT count(*) FROM memories WHERE event_id IS NULL OR event_id=''"),
        "memory_dup_groups": one("SELECT count(*) FROM (SELECT text,count(*) c FROM memories GROUP BY text HAVING c>1)"),
        "memory_dup_rows": one("SELECT count(*) FROM memories WHERE text IN (SELECT text FROM memories GROUP BY text HAVING count(*)>1)"),
        "memory_short": one("SELECT count(*) FROM memories WHERE length(trim(text))<4"),
        "accepted_assistant": one("SELECT count(*) FROM memories WHERE status='accepted' AND source_type='assistant_output'"),
        "accepted_question": one("SELECT count(*) FROM memories WHERE status='accepted' AND source_type='owner_question'"),
        "profile_ev_missing": one("SELECT count(*) FROM profile_facts x LEFT JOIN events e ON e.id=x.evidence_event_id WHERE x.evidence_event_id IS NOT NULL AND x.evidence_event_id!='' AND e.id IS NULL"),
        "profile_ev_null": one("SELECT count(*) FROM profile_facts WHERE evidence_event_id IS NULL OR evidence_event_id=''"),
        "summary_points_orphan": one("SELECT count(*) FROM summary_points x LEFT JOIN summaries s ON s.id=x.summary_id WHERE s.id IS NULL"),
        "fts_memory_rows": one("SELECT count(*) FROM memory_fts"),
        "fts_event_rows": one("SELECT count(*) FROM event_fts"),
        "fts_summary_rows": one("SELECT count(*) FROM summary_fts"),
        "avalon_mem": one("SELECT count(*) FROM memories WHERE instr(text,'阿瓦隆')>0 OR instr(quote,'阿瓦隆')>0"),
        "avalon_evt": one("SELECT count(*) FROM events WHERE instr(body,'阿瓦隆')>0 OR instr(quote,'阿瓦隆')>0"),
    },
    "avalon_memories": many("SELECT id,status,source_type,profile_eligible,length(text) len,substr(text,1,100) text FROM memories WHERE instr(text,'阿瓦隆')>0 OR instr(quote,'阿瓦隆')>0 ORDER BY updated_at DESC LIMIT 8"),
    "avalon_events": many("SELECT id,role,source_type,profile_eligible,length(body) len,substr(body,1,100) body FROM events WHERE instr(body,'阿瓦隆')>0 OR instr(quote,'阿瓦隆')>0 ORDER BY created_at DESC LIMIT 8"),
}
print("STEP plans", file=sys.stderr, flush=True)
rep["plans"] = {
    "memory_fts": many("EXPLAIN QUERY PLAN SELECT m.id,m.text,bm25(memory_fts) rank FROM memory_fts JOIN memories m ON m.id=memory_fts.memory_id WHERE memory_fts MATCH ? AND m.status='accepted' AND m.source_type!='assistant_output' ORDER BY rank LIMIT 8", '"阿瓦隆"'),
    "event_fts": many("EXPLAIN QUERY PLAN SELECT e.id,e.body,bm25(event_fts) rank FROM event_fts JOIN events e ON e.id=event_fts.event_id WHERE event_fts MATCH ? AND e.role='user' AND e.source_type!='assistant_output' ORDER BY rank LIMIT 8", '"阿瓦隆"'),
    "memory_like": many("EXPLAIN QUERY PLAN SELECT id,text FROM memories WHERE status='accepted' AND source_type!='assistant_output' AND (text LIKE ? OR quote LIKE ?) ORDER BY updated_at DESC LIMIT 8", "%阿瓦隆%", "%阿瓦隆%"),
    "profile": many("EXPLAIN QUERY PLAN SELECT id,key,value FROM profile_facts WHERE status='accepted' ORDER BY updated_at DESC LIMIT 16"),
}
print("STEP output", file=sys.stderr, flush=True)
print(json.dumps(rep, ensure_ascii=False, indent=2, default=str))
print("STEP done", file=sys.stderr, flush=True)
