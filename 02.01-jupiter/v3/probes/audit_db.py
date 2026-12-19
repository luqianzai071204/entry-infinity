#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Read-only structural audit of Chat Infinity memory + archive SQLite."""
import json
import os
import sqlite3

MEM = "<data-dir>/memory.sqlite"
ARC = "<data-dir>/archive.sqlite"


def ro(path):
    return sqlite3.connect(f"file:{path}?mode=ro", uri=True)


def scalar(conn, sql, params=()):
    try:
        row = conn.execute(sql, params).fetchone()
        return row[0] if row else None
    except Exception as exc:
        return f"ERROR: {exc}"


def rows(conn, sql, params=()):
    try:
        return [dict(zip([d[0] for d in conn.execute(sql, params).description], r)) for r in conn.execute(sql, params).fetchall()]
    except Exception as exc:
        return [{"error": str(exc)}]


def index_info(conn, table):
    result = []
    for idx in rows(conn, f"PRAGMA index_list({table})"):
        cols = rows(conn, f"PRAGMA index_info({idx['name']})")
        result.append({"name": idx["name"], "unique": idx["unique"], "origin": idx["origin"], "partial": idx["partial"], "columns": [c["name"] for c in cols]})
    return result


def plan(conn, sql, params=()):
    return rows(conn, "EXPLAIN QUERY PLAN " + sql, params)


def audit_db(path):
    c = ro(path)
    tables = rows(c, "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE type IN ('table','view','index','trigger') ORDER BY type,name")
    names = [t["name"] for t in tables if t["type"] == "table"]
    counts = {}
    for n in names:
        counts[n] = scalar(c, f"SELECT count(*) FROM {n}")
    return c, tables, counts


def main():
    report = {"paths": {"memory": MEM, "archive": ARC}, "files": {}}
    for key, path in (("memory", MEM), ("archive", ARC)):
        report["files"][key] = {
            "exists": os.path.exists(path),
            "bytes": os.path.getsize(path) if os.path.exists(path) else 0,
            "walBytes": os.path.getsize(path + "-wal") if os.path.exists(path + "-wal") else 0,
            "shmBytes": os.path.getsize(path + "-shm") if os.path.exists(path + "-shm") else 0,
        }

    m, mtables, mcounts = audit_db(MEM)
    report["memory"] = {
        "sqliteVersion": sqlite3.sqlite_version,
        "integrity": "skipped (too slow on production DB)",
        "journalMode": scalar(m, "PRAGMA journal_mode"),
        "pageSize": scalar(m, "PRAGMA page_size"),
        "pageCount": scalar(m, "PRAGMA page_count"),
        "freelistCount": scalar(m, "PRAGMA freelist_count"),
        "counts": mcounts,
        "indexes": {t: index_info(m, t) for t in ["events", "memories", "profile_facts", "summary_points", "topics", "topic_members"]},
    }
    report["memory"]["distributions"] = {
        "memories_status": rows(m, "SELECT status,count(*) c FROM memories GROUP BY status"),
        "memories_source": rows(m, "SELECT source_type,count(*) c FROM memories GROUP BY source_type ORDER BY c DESC"),
        "memories_category": rows(m, "SELECT category,count(*) c FROM memories GROUP BY category ORDER BY c DESC"),
        "memories_policy": rows(m, "SELECT status,profile_eligible,source_type,count(*) c FROM memories GROUP BY status,profile_eligible,source_type ORDER BY c DESC"),
        "events_source": rows(m, "SELECT role,source_type,count(*) c FROM events GROUP BY role,source_type ORDER BY c DESC"),
        "profile_status": rows(m, "SELECT status,source_type,count(*) c FROM profile_facts GROUP BY status,source_type ORDER BY c DESC"),
    }
    report["memory"]["quality"] = {
        "memory_event_missing": scalar(m, "SELECT count(*) FROM memories x LEFT JOIN events e ON e.id=x.event_id WHERE x.event_id IS NOT NULL AND x.event_id!='' AND e.id IS NULL"),
        "memory_event_null": scalar(m, "SELECT count(*) FROM memories WHERE event_id IS NULL OR event_id=''"),
        "memory_text_duplicate_groups": scalar(m, "SELECT count(*) FROM (SELECT text,count(*) c FROM memories GROUP BY text HAVING c>1)"),
        "memory_text_duplicate_rows": scalar(m, "SELECT count(*) FROM memories WHERE text IN (SELECT text FROM memories GROUP BY text HAVING count(*)>1)"),
        "memory_short_text": scalar(m, "SELECT count(*) FROM memories WHERE length(trim(text))<4"),
        "accepted_assistant_memories": scalar(m, "SELECT count(*) FROM memories WHERE status='accepted' AND source_type='assistant_output'"),
        "accepted_question_memories": scalar(m, "SELECT count(*) FROM memories WHERE status='accepted' AND source_type='owner_question'"),
        "profile_evidence_missing": scalar(m, "SELECT count(*) FROM profile_facts x LEFT JOIN events e ON e.id=x.evidence_event_id WHERE x.evidence_event_id IS NOT NULL AND x.evidence_event_id!='' AND e.id IS NULL"),
        "profile_evidence_null": scalar(m, "SELECT count(*) FROM profile_facts WHERE evidence_event_id IS NULL OR evidence_event_id=''"),
        "profile_accepted_not_eligible": scalar(m, "SELECT count(*) FROM profile_facts WHERE status='accepted' AND profile_eligible=0"),
        "summary_points_orphan": scalar(m, "SELECT count(*) FROM summary_points x LEFT JOIN summaries s ON s.id=x.summary_id WHERE s.id IS NULL"),
        "fts_memory_rows": scalar(m, "SELECT count(*) FROM memory_fts"),
        "fts_event_rows": scalar(m, "SELECT count(*) FROM event_fts"),
        "fts_summary_rows": scalar(m, "SELECT count(*) FROM summary_fts"),
        "fts_memory_missing": scalar(m, "SELECT count(*) FROM memories x LEFT JOIN memory_fts f ON f.memory_id=x.id WHERE f.memory_id IS NULL"),
        "fts_memory_orphan": scalar(m, "SELECT count(*) FROM memory_fts f LEFT JOIN memories x ON x.id=f.memory_id WHERE x.id IS NULL"),
        "fts_event_missing": scalar(m, "SELECT count(*) FROM events x LEFT JOIN event_fts f ON f.event_id=x.id WHERE f.event_id IS NULL"),
        "fts_event_orphan": scalar(m, "SELECT count(*) FROM event_fts f LEFT JOIN events x ON x.id=f.event_id WHERE x.id IS NULL"),
        "avalon_memory_like": scalar(m, "SELECT count(*) FROM memories WHERE text LIKE '%阿瓦隆%' OR quote LIKE '%阿瓦隆%'"),
        "avalon_event_like": scalar(m, "SELECT count(*) FROM events WHERE body LIKE '%阿瓦隆%' OR quote LIKE '%阿瓦隆%'"),
    }
    report["memory"]["avalon_top_memories"] = rows(m, "SELECT id,status,source_type,profile_eligible,substr(text,1,120) text,length(text) len FROM memories WHERE text LIKE '%阿瓦隆%' OR quote LIKE '%阿瓦隆%' ORDER BY updated_at DESC LIMIT 12")
    report["memory"]["avalon_top_events"] = rows(m, "SELECT id,role,source_type,profile_eligible,substr(body,1,120) body,length(body) len FROM events WHERE body LIKE '%阿瓦隆%' OR quote LIKE '%阿瓦隆%' ORDER BY created_at DESC LIMIT 12")
    report["memory"]["plans"] = {
        "memory_fts": plan(m, "SELECT m.id,m.text,bm25(memory_fts) rank FROM memory_fts JOIN memories m ON m.id=memory_fts.memory_id WHERE memory_fts MATCH ? AND m.status='accepted' AND m.source_type!='assistant_output' ORDER BY rank LIMIT 8", ('"阿瓦隆"',)),
        "event_fts": plan(m, "SELECT e.id,e.body,bm25(event_fts) rank FROM event_fts JOIN events e ON e.id=event_fts.event_id WHERE event_fts MATCH ? AND e.role='user' AND e.source_type!='assistant_output' ORDER BY rank LIMIT 8", ('"阿瓦隆"',)),
        "memory_like": plan(m, "SELECT id,text FROM memories WHERE status='accepted' AND source_type!='assistant_output' AND (text LIKE ? OR quote LIKE ?) ORDER BY updated_at DESC LIMIT 8", ('%阿瓦隆%','%阿瓦隆%')),
        "profile": plan(m, "SELECT id,key,value,status,profile_eligible,evidence_event_id FROM profile_facts WHERE status='accepted' ORDER BY updated_at DESC LIMIT 16"),
    }

    a, atables, acounts = audit_db(ARC)
    report["archive"] = {
        "integrity": "skipped (too slow on production DB)",
        "journalMode": scalar(a, "PRAGMA journal_mode"),
        "pageSize": scalar(a, "PRAGMA page_size"),
        "pageCount": scalar(a, "PRAGMA page_count"),
        "freelistCount": scalar(a, "PRAGMA freelist_count"),
        "counts": acounts,
        "indexes": {t: index_info(a, t) for t in ["archive_items", "archive_docs", "archive_chunks", "archive_fts"]},
        "quality": {
            "docs_missing_item": scalar(a, "SELECT count(*) FROM archive_docs WHERE item_id IS NULL OR item_id=''"),
            "chunks_missing_item": scalar(a, "SELECT count(*) FROM archive_chunks WHERE item_id IS NULL OR item_id=''"),
            "chunks_missing_doc": scalar(a, "SELECT count(*) FROM archive_chunks c LEFT JOIN archive_docs d ON d.id=c.doc_id WHERE d.id IS NULL"),
            "ft_rows": scalar(a, "SELECT count(*) FROM archive_fts"),
            "ft_orphan": scalar(a, "SELECT count(*) FROM archive_fts f LEFT JOIN archive_chunks c ON c.id=f.chunk_id WHERE c.id IS NULL"),
            "ft_missing": scalar(a, "SELECT count(*) FROM archive_chunks c LEFT JOIN archive_fts f ON f.chunk_id=c.id WHERE f.chunk_id IS NULL"),
            "item_without_docs": scalar(a, "SELECT count(*) FROM archive_items i LEFT JOIN (SELECT DISTINCT item_id FROM archive_docs) d ON d.item_id=i.item_id WHERE d.item_id IS NULL"),
            "duplicate_doc_hash_groups": scalar(a, "SELECT count(*) FROM (SELECT hash,count(*) c FROM archive_docs GROUP BY hash HAVING c>1)"),
            "avalon_docs": scalar(a, "SELECT count(*) FROM archive_docs WHERE text LIKE '%阿瓦隆%' OR title LIKE '%阿瓦隆%'"),
            "avalon_items": scalar(a, "SELECT count(*) FROM archive_items WHERE title LIKE '%阿瓦隆%'"),
        },
        "authority": rows(a, "SELECT authority,count(*) c FROM archive_docs GROUP BY authority ORDER BY c DESC"),
        "sensitivity": rows(a, "SELECT sensitivity,count(*) c FROM archive_chunks GROUP BY sensitivity ORDER BY c DESC"),
        "avalon_top_items": rows(a, "SELECT item_id,title,authority,substr(description,1,160) description FROM archive_items WHERE title LIKE '%阿瓦隆%' OR description LIKE '%阿瓦隆%' ORDER BY item_id LIMIT 10"),
        "avalon_top_docs": rows(a, "SELECT item_id,authority,role,substr(title,1,80) title,substr(text,1,160) text FROM archive_docs WHERE text LIKE '%阿瓦隆%' OR title LIKE '%阿瓦隆%' ORDER BY chars DESC LIMIT 12"),
        "plans": {
            "archive_fts": plan(a, "SELECT c.id,c.item_id,bm25(archive_fts) rank FROM archive_fts JOIN archive_chunks c ON c.id=archive_fts.chunk_id WHERE archive_fts MATCH ? AND c.item_id IS NOT NULL AND c.item_id!='' ORDER BY rank LIMIT 6", ('"阿瓦隆"',)),
            "archive_like": plan(a, "SELECT c.id,c.item_id FROM archive_chunks c WHERE c.text LIKE ? AND c.item_id IS NOT NULL ORDER BY c.created_at DESC LIMIT 6", ('%阿瓦隆%',)),
        },
    }
    report["schema"] = {"memory": [t for t in mtables if t["type"] in ("table","index","trigger") and t["name"] in ("events","memories","profile_facts","event_fts","memory_fts","summary_fts") or t["name"].startswith("events_") or t["name"].startswith("memories_") or t["name"].startswith("profile_facts_")], "archive": [t for t in atables if t["type"] in ("table","index","trigger") and (t["name"].startswith("archive_") or t["name"] in ("archive_items","archive_docs","archive_chunks","archive_fts"))]}
    print(json.dumps(report, ensure_ascii=False, indent=2, default=str))


if __name__ == "__main__":
    main()

