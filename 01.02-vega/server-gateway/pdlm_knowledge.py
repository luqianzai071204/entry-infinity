"""PDLM knowledge: read-only chat memory + chat archive search (merged into PDLM).

Extracted from pdlm_gateway.py to keep archive / draft / knowledge concerns separable.
Schema follows the chat-infinity databases restored into <data-dir>/knowledge.
"""
import os
import re
import sqlite3
import threading
import time
from datetime import datetime
from pathlib import Path

MEMORY_DB = Path(os.environ.get("PDLM_MEMORY_DB", "<data-dir>/knowledge/memory.sqlite")).resolve()
CHAT_DB = Path(os.environ.get("PDLM_CHAT_DB", "<data-dir>/knowledge/archive.sqlite")).resolve()

_SEARCH_CACHE: dict = {}
_SEARCH_LOCK = threading.Lock()
_SEARCH_TTL = 300


def cached_search(key, fn):
    now = time.time()
    with _SEARCH_LOCK:
        hit = _SEARCH_CACHE.get(key)
        if hit and now - hit[0] < _SEARCH_TTL:
            return hit[1]
    value = fn()
    with _SEARCH_LOCK:
        if len(_SEARCH_CACHE) > 256:
            _SEARCH_CACHE.clear()
        _SEARCH_CACHE[key] = (now, value)
    return value


def memory_stats() -> int:
    if not MEMORY_DB.exists():
        return 0
    try:
        con = sqlite3.connect(f"file:{MEMORY_DB}?mode=ro", uri=True)
        n = con.execute("SELECT count(*) FROM memories WHERE status='accepted'").fetchone()[0]
        con.close()
        return int(n)
    except Exception:
        return 0


def _memory_terms(q: str) -> list[str]:
    terms: list[str] = []
    for run in re.findall(r"[\u4e00-\u9fff]+|[A-Za-z0-9]+", q):
        if run.isascii():
            if len(run) >= 3:
                terms.append(run.lower())
        else:
            terms.extend(run[i:i + 3] for i in range(max(0, len(run) - 2)))
    return list(dict.fromkeys(terms))[:16]


def search_memory(q: str, limit: int) -> list[dict]:
    q = (q or "").strip()[:80]
    if not q or not MEMORY_DB.exists():
        return []
    con = sqlite3.connect(f"file:{MEMORY_DB}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    try:
        base = ("SELECT m.id AS id, m.category AS category, m.updated_at AS updated_at, "
                "snippet(memory_fts, 0, '[', ']', ' … ', 40) AS snip "
                "FROM memory_fts JOIN memories m ON m.id = memory_fts.memory_id "
                "WHERE memory_fts MATCH ? AND m.status = 'accepted' "
                "ORDER BY bm25(memory_fts) LIMIT ?")
        rows = []
        if len(q) >= 3:
            rows = con.execute(base, ('"' + q.replace('"', '""') + '"', limit)).fetchall()
            if not rows:
                terms = _memory_terms(q)
                if terms:
                    fts_q = " OR ".join('"' + t.replace('"', '""') + '"' for t in terms)
                    rows = con.execute(base, (fts_q, limit)).fetchall()
        if not rows:
            rows = con.execute(
                "SELECT id, category, updated_at, "
                "substr(text, max(1, instr(lower(text), lower(?)) - 40), 220) AS snip "
                "FROM memories WHERE status = 'accepted' AND instr(lower(text), lower(?)) > 0 "
                "LIMIT ?", (q, q, limit)).fetchall()
        out = []
        for r in rows:
            ts = r["updated_at"] or 0
            out.append({
                "id": str(r["id"]),
                "title": (r["category"] or "memory")[:24],
                "excerpt": re.sub(r"\s+", " ", r["snip"] or "").strip()[:240],
                "updatedAt": datetime.fromtimestamp(ts / 1000).isoformat() if ts else "",
            })
        return out
    finally:
        con.close()


def chat_stats() -> int:
    if not CHAT_DB.exists():
        return 0
    try:
        con = sqlite3.connect(f"file:{CHAT_DB}?mode=ro", uri=True)
        n = con.execute("SELECT count(*) FROM archive_docs").fetchone()[0]
        con.close()
        return int(n)
    except Exception:
        return 0


def search_chat_archive(q: str, limit: int) -> list[dict]:
    q = (q or "").strip()[:80]
    if not q or not CHAT_DB.exists():
        return []
    con = sqlite3.connect(f"file:{CHAT_DB}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    try:
        # Trigram FTS cannot match 2-character Chinese queries (it needs >=3
        # characters), and a title-only FTS hit can return an unrelated chunk
        # from the same conversation.  Search the document body first so every
        # result contains the query and the snippet is anchored at the hit.
        body_sql = (
            "SELECT id AS doc_id, title, doc_type, doc_date, "
            "substr(text, max(1, instr(lower(text), lower(?)) - 60), 260) AS snip "
            "FROM archive_docs WHERE instr(lower(text), lower(?)) > 0 "
            "ORDER BY (instr(lower(title), lower(?)) > 0) DESC, doc_date DESC LIMIT ?"
        )
        rows = con.execute(body_sql, (q, q, q, limit * 4)).fetchall()
        base = ("SELECT d.id AS doc_id, d.title AS title, d.doc_type AS doc_type, d.doc_date AS doc_date, "
                "snippet(archive_fts, 0, '[', ']', ' … ', 50) AS snip "
                "FROM archive_fts JOIN archive_docs d ON d.id = archive_fts.doc_id "
                "WHERE archive_fts MATCH ? ORDER BY bm25(archive_fts) LIMIT ?")
        if len(rows) < limit and len(q) >= 3:
            # Multi-word / longer queries can still benefit from tokenized
            # recall; body hits stay first because they are exact.
            fts_rows = con.execute(base, ('"' + q.replace('"', '""') + '"', limit * 4)).fetchall()
            if not fts_rows:
                terms = _memory_terms(q)
                if terms:
                    fts_q = " OR ".join('"' + t.replace('"', '""') + '"' for t in terms)
                    fts_rows = con.execute(base, (fts_q, limit * 4)).fetchall()
            seen_ids = {str(r["doc_id"]) for r in rows}
            for r in fts_rows:
                if str(r["doc_id"]) not in seen_ids:
                    rows.append(r)
                    seen_ids.add(str(r["doc_id"]))
        if not rows:
            rows = con.execute(
                "SELECT id AS doc_id, title, doc_type, doc_date, substr(text, 1, 200) AS snip "
                "FROM archive_docs WHERE instr(lower(title), lower(?)) > 0 LIMIT ?",
                (q, limit * 4)).fetchall()
        seen = set()
        out = []
        for r in rows:
            key = str(r["doc_id"])
            if key in seen:
                continue
            seen.add(key)
            out.append({
                "id": key,
                "title": (r["title"] or "未命名")[:120],
                "excerpt": re.sub(r"\s+", " ", r["snip"] or "").strip()[:240],
                "meta": (r["doc_type"] or "")[:24],
                "updatedAt": str(r["doc_date"] or ""),
                "source": "chat-archive",
            })
            if len(out) >= limit:
                break
        return out
    finally:
        con.close()


