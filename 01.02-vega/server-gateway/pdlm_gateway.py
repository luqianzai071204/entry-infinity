#!/usr/bin/env python3
"""PDLM Gateway v1.

Local-only HTTP service for:
  - read-only archive search/item/read
  - AI draft proposals into B0_待定收件箱/AI
  - reviewer approve/reject staging
  - audit log append

This intentionally does NOT publish into the formal tree in P1.
Set PDLM_ALLOW_FORMAL_PUBLISH=1 only after P2 index/validation is ready.
"""
from __future__ import annotations

import argparse
import csv
import fcntl
import hashlib
import json
import os
import re
import secrets
import shutil
import sqlite3
import statistics
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
import time
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

# 语料检索：本文件同目录的 pdlm_corpus.py，只读 qq-archive.sqlite
from pdlm_corpus import corpus_matches, corpus_count, sealed_presence, sealed_blob, sealed_stats  # noqa: E402

LIB = Path(os.environ.get("PDLM_LIBRARY", "<srv-dir>/library")).resolve()
WRITE_LIB = Path(os.environ.get("PDLM_WRITE_LIBRARY", "<home>/Documents/archives/chatgpt/library")).resolve()
DB = Path(os.environ.get("PDLM_DB", str(LIB / "00_档案馆/_data/archive.db"))).resolve()
INDEX_DB = Path(os.environ.get("PDLM_INDEX_DB", str(LIB / "_search/pdlm.sqlite"))).resolve()

TOKEN_FILE = Path(os.environ.get("PDLM_TOKEN_FILE", "<home>/.pdlm/gateway.token"))
REVIEWER_TOKEN_FILE = Path(os.environ.get("PDLM_REVIEWER_TOKEN_FILE", "<home>/.pdlm/reviewer.token"))
AUDIT_LOG = Path(os.environ.get("PDLM_AUDIT_LOG", "/var/log/archive/write.jsonl"))
QUERY_LOG = Path(os.environ.get("PDLM_QUERY_LOG", "/var/log/archive/query.jsonl"))
ALLOW_FORMAL_PUBLISH = os.environ.get("PDLM_ALLOW_FORMAL_PUBLISH", "0") == "1"
HOST = os.environ.get("PDLM_HOST", "127.0.0.1")
PORT = int(os.environ.get("PDLM_PORT", "8100"))
_RATE_MAX = int(os.environ.get("PDLM_RATE_MAX", "300"))
_RATE_WINDOW = 60.0
_RATE_LOCK = threading.Lock()
_RATE_HITS: dict[str, list[float]] = {}

B0 = WRITE_LIB / "B0_待定收件箱"
AI_DIR = B0 / "AI"
REVIEW_DIR = B0 / "REVIEW"
REVIEW_APPROVED = REVIEW_DIR / "approved"
REJECTED_DIR = B0 / "REJECTED"

_AUDIT_LOCK = threading.Lock()
_ITEMS_LOCK = threading.Lock()
_ITEMS_CACHE = {"mtime": None, "rows": None}
_VERSION = "pdlm-gateway/1.5.0"

# ── 字段加权：标题独立成列 ───────────────────────────────────────────────
# 索引 2.4 起 title 不再拼进正文列，而是单独放在 title_tokens 列，
# 这样 FTS5 的 bm25() 列权重才有落点（列序 = chunk_id,item_id,title,
# title_tokens,tokens）。这一步替代了上一版在 Python 里手写的「标题四档」：
# 精确标题命中本来就是独立一路、大幅加权的做法，现在交给引擎自己算。
TITLE_WEIGHT = float(os.environ.get("PDLM_TITLE_WEIGHT", "3"))
# 老的分档规则保留开关做 A/B；默认关（新索引下由列权重承担）。
USE_TITLE_TIER = os.environ.get("PDLM_TITLE_TIER", "1") == "1"
_FTS_COLS: dict = {}


def _ro(path) -> sqlite3.Connection:
    """所有只读连接统一入口：开 mmap + 页缓存 + 内存临时表。

    为什么要统一：默认连接的页缓存很小，服务刚起来或索引刚换掉时第一串查询
    全部落到磁盘（实测首个查询 7.0s、第二个 3.6s）。256MB mmap 之后冷读变成
    映射页缺失，只把真正用到的页读进来；热路径上的 4 路检索共用同一份页缓存。
    """
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        con.execute("PRAGMA mmap_size=268435456")
        con.execute("PRAGMA cache_size=-32000")
        con.execute("PRAGMA temp_store=MEMORY")
    except sqlite3.Error:
        pass
    return con


def _fts_has_title_col() -> bool:
    """索引里标题是否独立成列（pdlm-index/2.4+）。老索引没有这一列，SQL 不能引用。"""
    if "v" not in _FTS_COLS:
        ok = False
        try:
            con = _ro(INDEX_DB)
            try:
                cols = {str(r[1]) for r in con.execute("PRAGMA table_info(chunk_fts)")}
                ok = "title_tokens" in cols
            finally:
                con.close()
        except sqlite3.Error:
            ok = False
        _FTS_COLS["v"] = ok
    return bool(_FTS_COLS["v"])


def _fts_expr(q: str, joiner: str = " AND ") -> str:
    """FTS 表达式；新索引下把短语限定到 {title_tokens tokens} 两列。

    FTS5 的短语不能跨列匹配，标题拆列之后不加限定就会漏掉「只在标题里出现」
    的条目——所以这里必须显式给列集合，等价于 ES 的 multi-field 查询。
    """
    if pdlm_index is None:
        return ""
    try:
        if _fts_has_title_col():
            return pdlm_index.build_query_expr(q, joiner, scope="{title_tokens tokens}")
        return pdlm_index.build_query_expr(q, joiner)
    except Exception:
        return ""


def _fts_weights_sql() -> str:
    """bm25() 的列权重字面量，顺序与建表一致。"""
    if _fts_has_title_col():
        return "%s, %s, %s, %s, %s" % (0.0, 0.0, 0.0, TITLE_WEIGHT, 1.0)
    return "%s, %s, %s, %s" % (0.0, 0.0, 0.0, 1.0)

try:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import pdlm_index  # noqa: E402
except Exception:
    pdlm_index = None


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def read_token(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def get_items() -> list[dict]:
    """Read items from archive.db, fallback to items.csv."""
    with _ITEMS_LOCK:
        if DB.exists():
            try:
                con = _ro(DB)
                con.row_factory = sqlite3.Row
                rows = [dict(r) for r in con.execute("SELECT * FROM items")]
                con.close()
                return rows
            except Exception:
                pass
        csv_path = LIB / "00_档案馆/_data/items.csv"
        if not csv_path.exists():
            return []
        mtime = csv_path.stat().st_mtime
        if _ITEMS_CACHE["mtime"] != mtime:
            with csv_path.open("r", encoding="utf-8-sig", newline="") as f:
                _ITEMS_CACHE["rows"] = list(csv.DictReader(f))
            _ITEMS_CACHE["mtime"] = mtime
        return list(_ITEMS_CACHE["rows"] or [])


def get_item(item_id: str) -> dict | None:
    for row in get_items():
        if str(row.get("item_id", "")).strip() == item_id:
            return row
    return None


def safe_library_path(rel: str) -> Path | None:
    """Resolve a relative archive path and refuse traversal.

    items.csv paths such as `_content/cards/...` are relative to
    `00_档案馆`, not to the library root. Try that first, then the root.
    """
    if not rel:
        return None
    p = Path(rel)
    candidates = [p] if p.is_absolute() else [LIB / "00_档案馆" / p, LIB / p]
    for candidate in candidates:
        try:
            candidate = candidate.resolve()
            candidate.relative_to(LIB)
            if candidate.is_file():
                return candidate
        except Exception:
            continue
    # Return a non-existent but safe path so callers can report content_not_found.
    try:
        candidate = candidates[0].resolve()
        candidate.relative_to(LIB)
        return candidate
    except Exception:
        return None


def rate_allow(key: str) -> bool:
    """Small in-process sliding window.  The gateway is local-only, so this is
    a guard against accidental loops, not a public DDoS control."""
    now = time.time()
    with _RATE_LOCK:
        hits = _RATE_HITS.setdefault(key, [])
        hits[:] = [t for t in hits if now - t < _RATE_WINDOW]
        if len(hits) >= _RATE_MAX:
            return False
        hits.append(now)
        return True


def append_query_log(record: dict) -> None:
    line = json.dumps(record, ensure_ascii=False) + "\n"
    try:
        QUERY_LOG.parent.mkdir(parents=True, exist_ok=True)
        if QUERY_LOG.exists() and QUERY_LOG.stat().st_size > 10 * 1024 * 1024:
            rotated = QUERY_LOG.with_suffix(".jsonl.1")
            try:
                QUERY_LOG.replace(rotated)
            except OSError:
                pass
        with QUERY_LOG.open("a", encoding="utf-8") as f:
            fcntl.flock(f.fileno(), fcntl.LOCK_EX)
            f.write(line)
            f.flush()
            fcntl.flock(f.fileno(), fcntl.LOCK_UN)
    except OSError:
        pass


def query_stats(max_lines: int = 5000) -> dict:
    rows = []
    if QUERY_LOG.exists():
        try:
            with QUERY_LOG.open("r", encoding="utf-8", errors="replace") as f:
                lines = f.readlines()[-max_lines:]
            for line in lines:
                try:
                    rows.append(json.loads(line))
                except Exception:
                    continue
        except OSError:
            rows = []
    lat = [float(r.get("elapsed_ms", 0)) for r in rows if r.get("ok")]
    modes: dict[str, int] = {}
    for r in rows:
        m = str(r.get("mode", "unknown"))
        modes[m] = modes.get(m, 0) + 1
    def pct(p: float) -> float:
        if not lat:
            return 0.0
        s = sorted(lat)
        return round(s[min(len(s) - 1, int(len(s) * p))], 2)
    return {
        "queries": len(rows),
        "ok": sum(1 for r in rows if r.get("ok")),
        "errors": sum(1 for r in rows if not r.get("ok")),
        "zero_results": sum(1 for r in rows if r.get("ok") and int(r.get("count", 0)) == 0),
        "matches_total": sum(int(r.get("count", 0)) for r in rows if r.get("ok")),
        "unique_queries": len({str(r.get("q", "")) for r in rows}),
        "modes": modes,
        "avg_ms": round(sum(lat) / len(lat), 2) if lat else 0.0,
        "p50_ms": pct(0.50),
        "p95_ms": pct(0.95),
        "p99_ms": pct(0.99),
        "log": str(QUERY_LOG),
    }


def index_cards(item_id: str = "", card_id: str = "", limit: int = 20) -> list[dict]:
    if not INDEX_DB.exists():
        return []
    try:
        con = _ro(INDEX_DB)
        con.row_factory = sqlite3.Row
        if card_id:
            rows = con.execute("SELECT * FROM cards WHERE card_id=? LIMIT 1", (card_id,)).fetchall()
        elif item_id:
            rows = con.execute("SELECT * FROM cards WHERE item_id=? LIMIT ?", (item_id, limit)).fetchall()
        else:
            rows = con.execute("SELECT * FROM cards ORDER BY item_id LIMIT ?", (limit,)).fetchall()
        con.close()
        out = []
        for r in rows:
            d = dict(r)
            for k in ("tags", "entities"):
                try:
                    d[k] = json.loads(d.get(k) or "[]")
                except Exception:
                    d[k] = []
            out.append(d)
        return out
    except Exception:
        return []


def append_audit(record: dict) -> None:
    line = json.dumps(record, ensure_ascii=False) + "\n"
    with _AUDIT_LOCK:
        try:
            AUDIT_LOG.parent.mkdir(parents=True, exist_ok=True)
            with AUDIT_LOG.open("a", encoding="utf-8") as f:
                fcntl.flock(f.fileno(), fcntl.LOCK_EX)
                f.write(line)
                f.flush()
                os.fsync(f.fileno())
                fcntl.flock(f.fileno(), fcntl.LOCK_UN)
        except OSError:
            # Last-resort local audit; never silently drop the event.
            fallback = WRITE_LIB.parent / ".pdlm" / "audit-fallback.jsonl"
            fallback.parent.mkdir(parents=True, exist_ok=True)
            with fallback.open("a", encoding="utf-8") as f:
                f.write(line)


def search_fts(q: str, limit: int) -> tuple[str, list[dict]]:
    if not DB.exists():
        return "missing-db", []
    con = _ro(DB)
    con.row_factory = sqlite3.Row
    try:
        if len(q) >= 3:
            tokens = [t for t in re.split(r"\s+", q.strip()) if t]
            fts_q = " AND ".join('"' + t.replace('"', '""') + '"' for t in tokens)
            sql = """
                SELECT item_id, title,
                       snippet(item_fts, 2, '[', ']', ' … ', 44) AS snip,
                       bm25(item_fts) AS score
                FROM item_fts
                WHERE item_fts MATCH ?
                ORDER BY score ASC
                LIMIT ?
            """
            rows = con.execute(sql, (fts_q, limit)).fetchall()
            return "fts", [dict(r) for r in rows]
        # 2-char fallback: title/id exact substring plus terms index.
        sql = """
            SELECT i.item_id, i.title, substr(i.tags, 1, 180) AS snip, 0.0 AS score
            FROM items i
            WHERE i.title LIKE ? OR i.item_id LIKE ?
               OR i.item_id IN (SELECT item_id FROM terms WHERE term LIKE ?)
            LIMIT ?
        """
        rows = con.execute(sql, (f"%{q}%", f"%{q}%", f"%{q}%", limit)).fetchall()
        return "like", [dict(r) for r in rows]
    finally:
        con.close()


from pdlm_knowledge import (
    MEMORY_DB,
    CHAT_DB,
    cached_search,
    memory_stats,
    search_memory,
    chat_stats,
    search_chat_archive,
)


def index_status() -> dict:
    if not INDEX_DB.exists():
        return {"exists": False, "path": str(INDEX_DB)}
    try:
        con = _ro(INDEX_DB)
        meta = {}
        for k, v in con.execute("SELECT key,value FROM meta"):
            try:
                meta[k] = json.loads(v)
            except Exception:
                meta[k] = v
        # meta 里的 items_indexed 是构建脚本写的口径（793），和 items_meta（797）差 4，
        # 但实测 chunks 里一条不缺——那个数字不代表「哪些条目进了索引」。
        # 页面要拿它当漂移指标，就必须现场数：chunks 里出现的不同 item_id 才是真进了索引的条目。
        try:
            meta["items_indexed"] = con.execute(
                "SELECT count(DISTINCT item_id) FROM chunks"
            ).fetchone()[0] or 0
        except sqlite3.Error:
            pass
        con.close()
        return {"exists": True, "path": str(INDEX_DB), **meta}
    except Exception as e:
        return {"exists": True, "path": str(INDEX_DB), "error": str(e)[:200]}


def search_pdlm(q: str, limit: int) -> dict | None:
    if pdlm_index is None or not INDEX_DB.exists():
        return None
    try:
        res = pdlm_index.search_index(INDEX_DB, q, limit)
    except Exception:
        return None
    if not res.get("ok") or res.get("count", 0) <= 0:
        return None
    res["engine"] = "pdlm"
    res["mode"] = "pdlm-" + str(res.get("mode", "fts"))
    return res


def item_brief(row: dict) -> dict:
    return {
        "item_id": row.get("item_id", ""),
        "item_type": row.get("item_type", ""),
        "title": row.get("title", ""),
        "series_id": row.get("series_id", ""),
        "case_id": row.get("case_id", ""),
        "status": row.get("status", ""),
        "access": row.get("access", "") or "private",
        "tags": row.get("tags", ""),
        "text_path": row.get("text_path", ""),
        "summary_path": row.get("summary_path", "") or row.get("analysis_path", ""),
        "created": row.get("created", ""),
        "updated": row.get("updated", ""),
    }


def read_level(item_id: str, level: str, max_chars: int) -> tuple[int, dict]:
    row = get_item(item_id)
    if not row:
        return 404, {"ok": False, "error": "item_not_found"}
    level = level.lower()
    if level == "l0":
        return 200, {"ok": True, "level": "l0", "item": item_brief(row)}
    rel = row.get("summary_path") or row.get("analysis_path") or ""
    if level == "l1" and rel:
        p = safe_library_path(rel)
        if p and p.is_file():
            text = p.read_text(encoding="utf-8", errors="replace")[:max_chars]
            return 200, {"ok": True, "level": "l1", "item": item_brief(row), "content": text, "path": rel}
    rel = row.get("fulltext_path") or row.get("text_path") or ""
    p = safe_library_path(rel)
    if not p or not p.is_file():
        return 404, {"ok": False, "error": "content_not_found", "item": item_brief(row)}
    text = p.read_text(encoding="utf-8", errors="replace")
    truncated = len(text) > max_chars
    return 200, {
        "ok": True,
        "level": "l2",
        "item": item_brief(row),
        "path": rel,
        "truncated": truncated,
        "content": text[:max_chars],
    }


def slugify(title: str) -> str:
    title = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", title or "")
    title = re.sub(r"\s+", " ", title).strip(" .")
    return (title[:48].rstrip(" .") or "untitled")


def write_draft(payload: dict) -> tuple[int, dict]:
    title = str(payload.get("title", "")).strip()
    body = str(payload.get("body", "")).strip()
    if not title or not body:
        return 400, {"ok": False, "error": "title_and_body_required"}
    if len(body.encode("utf-8")) > 2 * 1024 * 1024:
        return 413, {"ok": False, "error": "body_too_large"}
    agent = str(payload.get("agent", "unknown")).strip()[:80]
    model = str(payload.get("model", "")).strip()[:120]
    session = str(payload.get("session", "")).strip()[:120]
    item_type = str(payload.get("item_type", "draft")).strip()[:40]
    tags = payload.get("tags", [])
    if isinstance(tags, str):
        tags = [t.strip() for t in re.split(r"[;,]", tags) if t.strip()]
    tags = [str(t)[:64] for t in tags][:20]
    source_ids = payload.get("source_ids", [])
    if isinstance(source_ids, str):
        source_ids = [s.strip() for s in source_ids.split(",") if s.strip()]
    source_ids = [str(s)[:64] for s in source_ids][:20]

    draft_id = "AI-" + datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + secrets.token_hex(3)
    d = AI_DIR / draft_id
    d.mkdir(parents=True, exist_ok=False)
    content_hash = "sha256:" + hashlib.sha256(body.encode("utf-8")).hexdigest()
    meta = {
        "draft_id": draft_id,
        "title": title,
        "item_type": item_type,
        "parent_id": str(payload.get("parent_id", "")).strip()[:80],
        "origin": "ai",
        "agent": agent,
        "model": model,
        "session": session,
        "review_status": "pending",
        "reviewer": "",
        "reviewed_at": "",
        "created_at": now_iso(),
        "content_hash": content_hash,
        "tags": tags,
        "source_ids": source_ids,
        "sensitivity": str(payload.get("sensitivity", "private")).strip()[:20],
    }
    front = [
        "---",
        f"draft_id: {draft_id}",
        "origin: ai",
        f"agent: {json.dumps(agent, ensure_ascii=False)}",
        f"model: {json.dumps(model, ensure_ascii=False)}",
        f"session: {json.dumps(session, ensure_ascii=False)}",
        "review_status: pending",
        f"created_at: {meta['created_at']}",
        f"title: {json.dumps(title, ensure_ascii=False)}",
        f"tags: {json.dumps(tags, ensure_ascii=False)}",
        "---",
        "",
    ]
    (d / "content.md").write_text("\n".join(front) + body + "\n", encoding="utf-8")
    (d / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    append_audit({
        "ts": now_iso(),
        "event": "propose",
        "draft_id": draft_id,
        "origin": "ai",
        "agent": agent,
        "model": model,
        "session": session,
        "review_status": "pending",
        "content_hash": content_hash,
        "target": str(d.relative_to(WRITE_LIB)),
        "reason": "gateway propose",
    })
    return 200, {
        "ok": True,
        "draft_id": draft_id,
        "path": str(d.relative_to(WRITE_LIB)),
        "review_status": "pending",
        "formal_publish": False,
    }


NOTES_REL = "B0_待定收件箱/notes"


def publish_note(payload: dict) -> tuple[int, dict]:
    """端侧写回：笔记落 B0/notes，同时留一条 .json 交给批处理入 archive.db。

    网关处在 systemd 沙箱里（ProtectSystem=full + ProtectHome=read-only），
    只被允许写 B0_待定收件箱 / .pdlm / /var/log/archive，
    所以 archive.db 的写入与索引重建交给 ei-notes-index.service 做，
    这里绝不假装已经入库——返回 index_queued 就表示「排上了，还没进检索」。
    """
    title = str(payload.get("title", "")).strip()
    body = str(payload.get("body", "")).strip()
    if not title or not body:
        return 400, {"ok": False, "error": "title_and_body_required"}
    if len(body.encode("utf-8")) > 2 * 1024 * 1024:
        return 413, {"ok": False, "error": "body_too_large"}

    doc_id = str(payload.get("doc_id", "")).strip()[:64]
    if not doc_id:
        doc_id = "NOTE-" + datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + secrets.token_hex(3)
    if not re.fullmatch(r"[A-Za-z0-9._-]{4,64}", doc_id):
        return 400, {"ok": False, "error": "bad_doc_id"}

    agent = str(payload.get("agent", "edge")).strip()[:80]
    tags = payload.get("tags", [])
    if isinstance(tags, str):
        tags = [t.strip() for t in re.split(r"[;,]", tags) if t.strip()]
    tags = [str(t)[:64] for t in tags][:20]
    source_ids = payload.get("source_ids", [])
    if isinstance(source_ids, str):
        source_ids = [s.strip() for s in source_ids.split(",") if s.strip()]
    source_ids = [str(s)[:64] for s in source_ids][:20]

    stamp = now_iso()
    notes_dir = WRITE_LIB / NOTES_REL
    notes_dir.mkdir(parents=True, exist_ok=True)
    text_path = "%s/%s.md" % (NOTES_REL, doc_id)
    head = [
        "---",
        "note_id: %s" % doc_id,
        "origin: edge",
        "agent: %s" % json.dumps(agent, ensure_ascii=False),
        "updated_at: %s" % stamp,
        "title: %s" % json.dumps(title, ensure_ascii=False),
        "tags: %s" % json.dumps(tags, ensure_ascii=False),
        "source_ids: %s" % json.dumps(source_ids, ensure_ascii=False),
        "---",
        "",
    ]
    content = "\n".join(head) + body + "\n"
    try:
        (WRITE_LIB / text_path).write_text(content, encoding="utf-8")
    except OSError as e:
        return 500, {"ok": False, "error": "note_write_failed", "detail": str(e)[:200]}

    content_hash = "sha256:" + hashlib.sha256(content.encode("utf-8")).hexdigest()
    queued = {
        "doc_id": doc_id,
        "title": title,
        "text_path": text_path,
        "tags": tags,
        "source_ids": source_ids,
        "agent": agent,
        "content_hash": content_hash,
        "chars": len(body),
        "queued_at": stamp,
    }
    try:
        (notes_dir / (doc_id + ".json")).write_text(json.dumps(queued, ensure_ascii=False, indent=2), encoding="utf-8")
    except OSError as e:
        return 500, {"ok": False, "error": "queue_write_failed", "detail": str(e)[:200]}

    append_audit({
        "ts": stamp,
        "event": "publish",
        "origin": "edge",
        "agent": agent,
        "doc_id": doc_id,
        "review_status": "self",
        "content_hash": content_hash,
        "target": text_path,
        "reason": "edge write-back",
    })
    return 200, {
        "ok": True,
        "doc_id": doc_id,
        "path": text_path,
        "content_hash": content_hash,
        "title": title,
        "index_queued": True,
    }


def find_draft(draft_id: str) -> Path | None:
    for base in (AI_DIR, REVIEW_DIR, REVIEW_APPROVED, REJECTED_DIR):
        p = base / draft_id / "meta.json"
        if p.is_file():
            return p
    return None


def review_queue() -> list[dict]:
    out = []
    for base in (AI_DIR, REVIEW_DIR, REVIEW_APPROVED):
        if not base.is_dir():
            continue
        for meta in sorted(base.glob("*/meta.json")):
            try:
                data = json.loads(meta.read_text(encoding="utf-8"))
                data["path"] = str(meta.parent.relative_to(WRITE_LIB))
                out.append(data)
            except Exception:
                continue
    out.sort(key=lambda x: x.get("created_at", ""), reverse=True)
    return out


def update_review(payload: dict) -> tuple[int, dict]:
    draft_id = str(payload.get("draft_id", "")).strip()
    action = str(payload.get("action", "")).strip().lower()
    reviewer = str(payload.get("reviewer", "")).strip()
    note = str(payload.get("note", "")).strip()[:2000]
    if action not in {"approve", "reject"}:
        return 400, {"ok": False, "error": "action_must_be_approve_or_reject"}
    if not draft_id:
        return 400, {"ok": False, "error": "draft_id_required"}
    if not reviewer:
        return 400, {"ok": False, "error": "reviewer_required"}
    meta_path = find_draft(draft_id)
    if not meta_path:
        return 404, {"ok": False, "error": "draft_not_found"}
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    if meta.get("review_status") == "approved" and action == "reject":
        return 409, {"ok": False, "error": "already_approved"}
    src = meta_path.parent
    reviewed_at = now_iso()
    meta["reviewed_at"] = reviewed_at
    meta["reviewer"] = reviewer
    meta["review_note"] = note
    if action == "reject":
        dst = REJECTED_DIR / draft_id
        meta["review_status"] = "rejected"
    else:
        if not ALLOW_FORMAL_PUBLISH:
            dst = REVIEW_APPROVED / draft_id
            meta["review_status"] = "approved"
            meta["formal_publish"] = False
        else:
            # P1 guard: formal publishing is intentionally disabled. P2 enables it.
            return 501, {"ok": False, "error": "formal_publish_not_implemented_in_p1"}
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.exists():
        return 409, {"ok": False, "error": "target_exists"}
    shutil.move(str(src), str(dst))
    (dst / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    append_audit({
        "ts": reviewed_at,
        "event": "approve" if action == "approve" else "reject",
        "draft_id": draft_id,
        "origin": meta.get("origin", "ai"),
        "agent": meta.get("agent", ""),
        "model": meta.get("model", ""),
        "session": meta.get("session", ""),
        "reviewer": reviewer,
        "review_status": meta.get("review_status", ""),
        "content_hash": meta.get("content_hash", ""),
        "target": str(dst.relative_to(WRITE_LIB)),
        "reason": note,
    })
    return 200, {
        "ok": True,
        "draft_id": draft_id,
        "review_status": meta.get("review_status"),
        "path": str(dst.relative_to(WRITE_LIB)),
        "formal_publish": False,
    }



# --- unified search (2026-12-07) --------------------------------------------
def _norm_title(t: str) -> str:
    return re.sub(r"[\W_]+", "", (t or "")).lower()[:60]


# 命中总数缓存：短查询在本地 SQLite 全表 instr 扫描约 30-80ms，没必要每次请求都跑。
_TOTAL_TTL = 300.0
_TOTAL_CACHE: dict = {}
_TOTAL_LOCK = threading.Lock()


def _count_hits(kind: str, q: str) -> int:
    """返回该检索源中包含查询词的“片段”总数，用于告诉用户真实规模。"""
    now = time.time()
    key = (kind, q)
    with _TOTAL_LOCK:
        hit = _TOTAL_CACHE.get(key)
        if hit and now - hit[0] < _TOTAL_TTL:
            return hit[1]
    total = 0
    try:
        if kind == "archive":
            con = _ro(INDEX_DB)
            try:
                expr = _fts_expr(q) if kind == "archive" else ""
                if expr:
                    total = con.execute(
                        "SELECT count(*) FROM chunk_fts WHERE chunk_fts MATCH ?", (expr,)
                    ).fetchone()[0]
                else:
                    total = con.execute(
                        "SELECT count(*) FROM chunks WHERE instr(text, ?) > 0", (q,)
                    ).fetchone()[0]
            finally:
                con.close()
        elif kind == "chat":
            con = _ro(CHAT_DB)
            try:
                total = con.execute(
                    "SELECT count(*) FROM archive_docs WHERE instr(text, ?) > 0", (q,)
                ).fetchone()[0]
            finally:
                con.close()
        elif kind == "memory":
            con = _ro(MEMORY_DB)
            try:
                total = con.execute(
                    "SELECT count(*) FROM memories WHERE status='accepted' AND instr(text, ?) > 0",
                    (q,),
                ).fetchone()[0]
            finally:
                con.close()
        elif kind == "corpus":
            total = corpus_count(q)
    except Exception:
        total = 0
    with _TOTAL_LOCK:
        if len(_TOTAL_CACHE) > 512:
            _TOTAL_CACHE.clear()
        _TOTAL_CACHE[key] = (now, total)
    return int(total)


def _readable(text: str, fallback: str = "记忆", width: int = 46) -> str:
    """把 FTS 片段（含 [ ] 标记、空白）整理成可读标题。"""
    t = re.sub(r"\s+", " ", (text or "")).strip()
    t = t.replace("[", "").replace("]", "").lstrip("-—…· ")
    t = re.sub(r"^[^\w\u4e00-\u9fff]+", "", t)
    return (t[:width] or fallback)


_ID_RE = re.compile(r"^[A-Za-z]{2,8}-\d{2,8}$")


def _archive_by_id(iid: str, limit: int = 10) -> list[dict]:
    """按条目标号直查（ATT-0357 / ARC-0001 这种）。

    为什么必须单独走一条路：分块 FTS 会把 `ATT-0357` 断成 `"att" AND "0357"`，
    而条目的 id 只存在 chunks.item_id 列里、正文里没有，所以全文检索永远 0 命中
    （实测 item 存在、312 个块，FTS 命中 0）。M0 金标大量用编号，这条路不通
    就等于判分无据。
    """
    if pdlm_index is None or not INDEX_DB.exists():
        return []
    out: list[dict] = []
    try:
        con = _ro(INDEX_DB)
        con.row_factory = sqlite3.Row
        rows = con.execute(
            """SELECT item_id, title, item_type, path, count(*) AS n
               FROM chunks WHERE upper(item_id) = upper(?)
               GROUP BY item_id LIMIT ?""",
            (iid, max(1, limit)),
        ).fetchall()
        for r in rows:
            first = con.execute(
                "SELECT text FROM chunks WHERE item_id = ? ORDER BY (chunk_index > 0) DESC, chunk_index LIMIT 1",
                (r["item_id"],),
            ).fetchone()
            body = re.sub(r"\s+", " ", (first["text"] if first else "") or "").strip()
            out.append({
                "kind": "archive",
                "id": r["item_id"],
                "title": (r["title"] or "未命名条目")[:160],
                "excerpt": body[:260],
                "meta": (r["item_type"] or "档案")[:24],
                "path": r["path"] or "",
                "score": -1.0,
                "date": "",
                "reason": "id_lookup",
                "hits": int(r["n"] or 1),
            })
    except sqlite3.Error:
        return []
    finally:
        try:
            con.close()
        except Exception:
            pass
    return out


def _archive_matches(q: str, limit: int) -> list[dict]:
    """档案类：在分块索引上直接按条目聚合。

    之前是“先取 N 个 chunk 再在 Python 里合并”，N 小的时候只能覆盖十几个
    条目，看起来就像“只有几条”。改成 SQL 侧 GROUP BY item_id 后，一次就能
    拿到全部命中条目和每条的命中段数。
    """
    if pdlm_index is None or not INDEX_DB.exists():
        return []
    out: list[dict] = []
    try:
        expr = _fts_expr(q)
    except Exception:
        expr = ""
    if not expr:
        return []
    con = _ro(INDEX_DB)
    con.row_factory = sqlite3.Row
    try:
        # bm25() 只能在 FTS 查询的同一层使用，套上 GROUP BY 会被 SQLite 拒绝，
        # 所以先物化（MATERIALIZED）带分数的命中行，再在外层按条目聚合。
        # 先多取一批候选再在 Python 里重排：短条目（书里一个角色卡只有 5–9 块）
        # 命中块数天然少于同族长文，按 bm25 绝对值 ORDER BY ... LIMIT 直接把它们
        # 挤出窗口，连重排的机会都没有。实测 AV-CH-0001《耀夜》6 块、
        # AV-WD-0001《阿瓦隆帝国》9 块，全被同族几十块的长文顶掉。
        scan = min(400, max(60, max(1, limit) * 8))
        rows = list(con.execute(
            f"""
            WITH hits AS MATERIALIZED (
                SELECT c.item_id AS item_id, c.title AS title, c.item_type AS item_type,
                       c.path AS path, bm25(chunk_fts, {_fts_weights_sql()}) AS score
                FROM chunk_fts JOIN chunks c ON c.chunk_id = chunk_fts.chunk_id
                WHERE chunk_fts MATCH ?
            )
            SELECT item_id, title, item_type, path, count(*) AS hits, min(score) AS score
            FROM hits
            GROUP BY item_id
            ORDER BY score ASC
            LIMIT ?
            """,
            (expr, scan),
        ).fetchall())

        # 标题命中的分档：完全等于查询词 > 以查询词开头 > 标题包含 > 仅正文命中。
        # 为什么要分档而不是只看 bm25：书名卡「耀夜」只有 6 块，长文档有几百块，
        # 按块取 min(score) 时短条目永远吃亏（实测 AV-CH-0001 排到第 22）。
        ql = (q or "").strip().lower()

        def _title_tier(t: str) -> int:
            tl = (t or "").strip().lower()
            if not ql or not tl:
                return 3
            if tl == ql:
                return 0
            if tl.startswith(ql):
                return 1
            if ql in tl:
                return 2
            return 3

        # 同档内先按标题长度升序、再按 bm25：专名查询下几乎所有候选标题都以
        # 该专名开头（阿瓦隆海军战力分析 / 阿瓦隆帝国），分档扳不平，
        # 但「标题越短越像条目本身」是可靠的次序——「阿瓦隆帝国」5 字 vs
        # 「阿瓦隆帝国与耀夜·阿瓦隆·完整设定概述.docx」30 字。
        # 只对短查询（≤6 字）启用这条：长句查询下标题长度没有语义，实测会把
        # D3（支付宝流水 → ATT-0357）挤掉，按 bm25 才是对的。
        if USE_TITLE_TIER:
            if len(ql) <= 6:
                rows.sort(key=lambda r: (_title_tier(r["title"]), len((r["title"] or "").strip()), r["score"]))
            else:
                rows.sort(key=lambda r: (_title_tier(r["title"]), r["score"]))
        else:
            # 新路：标题命中已经在 bm25 里按 TITLE_WEIGHT 计过权，这里只按分数排，
            # 平票时用命中块数（真实证据量）和标题长度（同名条目里更短的那个更像本体）。
            rows.sort(key=lambda r: (r["score"], -int(r["hits"] or 1), len((r["title"] or "").strip())))
        rows = rows[:max(1, limit)]
        ids = [r["item_id"] for r in rows]
        snips: dict[str, str] = {}
        if ids:
            marks = ",".join("?" * len(ids))
            # chunk_index=0 是条目的元信息块（文件名、DAT 之类），摘要从那里取
            # 对用户没有信息量，所以优先正文块。
            for r in con.execute(
                f"""SELECT item_id, text FROM chunks
                    WHERE item_id IN ({marks}) AND instr(text, ?) > 0
                    ORDER BY item_id, (chunk_index > 0) DESC, chunk_index""",
                (*ids, q),
            ):
                snips.setdefault(r["item_id"], r["text"] or "")
        out_title_seen: dict[str, dict] = {}
        for r in rows:
            text = snips.get(r["item_id"], "")
            try:
                snippet = pdlm_index.make_snippet(text, q) if text else ""
            except Exception:
                snippet = text[:200]
            title = (r["title"] or "未命名条目")[:160]
            row = {
                "kind": "archive",
                "id": r["item_id"],
                "title": title,
                "excerpt": re.sub(r"\s+", " ", snippet).strip()[:260],
                "meta": (r["item_type"] or "档案")[:24],
                "path": r["path"] or "",
                "score": r["score"],
                "date": "",
                "reason": "chunk_fts_grouped",
                "hits": int(r["hits"] or 1),
            }
            # 同名文档多次导入（如 ATT-0010 / ATT-0011）合并成一条，避免看起来在刷屏。
            # 但只合并「同类」：书里的角色卡和一段同名会话是不同的东西，
            # 之前只按标题去重，REL-PRO-0001《林靖》直接被 C095《林靖》吞掉。
            dup_key = (title, (r["item_type"] or ""))
            dup = out_title_seen.get(dup_key)
            if dup is not None:
                if row["hits"] > dup["hits"]:
                    dup["hits"] = row["hits"]
                dup["dupes"] = int(dup.get("dupes", 1)) + 1
                continue
            out_title_seen[dup_key] = row
            out.append(row)
    except sqlite3.Error:
        return []
    finally:
        con.close()
    return out


def _memory_matches(q: str, limit: int) -> list[dict]:
    """记忆：只保留正文真的含有查询词的条目，摘要锚定在命中位置。"""
    if not MEMORY_DB.exists():
        return []
    con = _ro(MEMORY_DB)
    con.row_factory = sqlite3.Row
    out: list[dict] = []
    try:
        rows = con.execute(
            """
            SELECT id, category, updated_at,
                   substr(text, max(1, instr(lower(text), lower(?)) - 60), 260) AS snip
            FROM memories
            WHERE status = 'accepted' AND instr(lower(text), lower(?)) > 0
            ORDER BY updated_at DESC
            LIMIT ?
            """,
            (q, q, max(1, limit)),
        ).fetchall()
        for r in rows:
            excerpt = re.sub(r"\s+", " ", r["snip"] or "").strip()[:260]
            ts = r["updated_at"] or 0
            out.append({
                "kind": "memory",
                "id": str(r["id"]),
                "title": _readable(excerpt, r["category"] or "记忆"),
                "excerpt": excerpt,
                "meta": (r["category"] or "记忆")[:24],
                "path": "",
                "score": None,
                "date": datetime.fromtimestamp(ts / 1000).isoformat() if ts else "",
                "reason": "",
                "hits": 1,
            })
    except sqlite3.Error:
        return []
    finally:
        con.close()
    return out


def _chat_matches(q: str, limit: int) -> list[dict]:
    """会话档案：按会话标题聚合，一次返回所有命中会话及各自的命中段数。"""
    if not CHAT_DB.exists():
        return []
    con = _ro(CHAT_DB)
    con.row_factory = sqlite3.Row
    out: list[dict] = []
    try:
        rows = con.execute(
            """
            SELECT title, doc_type, count(*) AS hits, max(doc_date) AS dt,
                   min(substr(text, max(1, instr(lower(text), lower(?)) - 60), 260)) AS snip
            FROM archive_docs
            WHERE instr(lower(text), lower(?)) > 0
            GROUP BY title
            ORDER BY hits DESC, dt DESC
            LIMIT ?
            """,
            (q, q, max(1, limit)),
        ).fetchall()
        for r in rows:
            excerpt = re.sub(r"\s+", " ", r["snip"] or "").strip()[:260]
            out.append({
                "kind": "chat",
                "id": _norm_title(r["title"] or ""),
                "title": (r["title"] or "未命名")[:160],
                "excerpt": excerpt,
                "meta": (r["doc_type"] or "会话档案")[:24],
                "path": "",
                "score": None,
                "date": str(r["dt"] or ""),
                "reason": "",
                "hits": int(r["hits"] or 1),
            })
    except sqlite3.Error:
        return []
    finally:
        con.close()
    return out


def _rrf_fuse(ranked: dict, k: float = 60.0) -> list:
    """倒数排名融合（RRF）。ranked = {kind: [item...]}，各组已按自身相关度排好序。

    **为什么必须融合、而不能直接比分数**：四路的"分数"根本不是一回事——
    archive 是 bm25（有负值、量级 1e-3），corpus 是另一个库上的 bm25，chat 是
    按命中次数 DESC，memory 走 instr 根本没有分。硬比会把某一路永远顶到前面。

    **为什么是等权、不给源权重**：试过给语料 1.1、记忆 0.8，结果语料把前 7 名
    全占了——因为 k=60 时衰减很慢，10% 的权重差相当于往前挪 6 个名次，等于用
    一个没有依据的常数换掉了原来那个没有依据的配额。所以退回等权：等权 RRF
    的实际语义是"按排名档位轮转"——各源第 1 名一档、第 2 名一档……某个源命中
    少就自然掉队，不会有人硬凑数顶上来。这是能在没有分数标定的情况下说清楚
    的唯一排法。

    **同档并列怎么破**：同一档内四条来源融合分完全相同，用 hits（该条命中片段
    数）降序破平——这是真实证据量，不是拍的；再同才按标题稳定排序。
    """
    acc: dict = {}
    for kind, items in ranked.items():
        for i, it in enumerate(items):
            key = kind + ":" + str(it.get("id") or _norm_title(it.get("title") or ""))
            w = 1.0 / (k + i + 1)
            try:
                hits = int(it.get("hits") or 1)
            except (TypeError, ValueError):
                hits = 1
            rec = acc.get(key)
            if rec is None:
                acc[key] = {"w": w, "item": it, "ranks": {kind: i + 1}, "hits": hits}
            else:
                rec["w"] += w
                rec["ranks"][kind] = i + 1
                if hits > rec["hits"]:
                    rec["hits"] = hits
    return sorted(
        acc.items(),
        key=lambda kv: (-kv[1]["w"], -kv[1]["hits"], str(kv[1]["item"].get("title") or "")),
    )


_STOP_CJK = [
    # 疑问 / 语气 / 询问句式：这些词一旦留在语义段里，段就永远匹配不到
    "是什么关系", "是什么", "什么时候", "为什么", "怎么样", "怎么", "如何", "什么",
    "哪些", "哪个", "哪里", "多少", "是否", "有没有", "是不是", "请问", "告诉",
    "能不能", "可不可以", "帮我", "给我", "一下", "记得", "知道", "说说", "讲讲",
    "之间", "还有", "以及", "那次", "这次", "一次", "一个", "一门", "相关",
    "记录", "方案", "区别", "关系", "影响", "关于", "查询", "内容", "资料",
    "聊了什么", "聊了", "聊", "说了", "说", "提到", "提过",
    # 单字虚词：留一个就足以把整段话毁掉
    "跟", "和", "与", "的", "了", "在", "有", "我", "你", "他", "她", "它",
    "那", "这", "次", "里", "吗", "呢", "吧", "到", "是", "用", "过", "把", "被",
    "都", "也", "还", "就", "去", "来", "对", "从", "给", "做", "要", "会", "能",
]


def match_plan(q: str, max_terms: int = 8) -> dict:
    """把一句自然语言拆成「词项 + 语义段」，供检索与判覆盖用。

    为什么必须拆：四路检索（archive/chat/memory/corpus）底层都是
    `instr(text, q)` 子串匹配。把整句当子串，「耀夜与黎星熠是什么关系」
    永远 0 命中——这不是排序问题，是根本没有候选（M0 基线 21 条问句全空）。

    规则：
      · 短词（≤6 字且无空格）原样返回，完全不走新路径，单词/单字语义不变；
      · 拉丁词、型号、数字各成一段（Switch、Codex、ATT-0357、2027）；
      · 中文按停用词/虚词切成语义段；段长 ≥4 时拆成 2-gram 作「次要词」，
        用于「债务清偿顺序」被「清偿」「顺序」召回；
      · 句子里出现 关系/区别/对比/影响/不同 时判为 or_mode（任一语义段命中即可），
        否则要求所有语义段都命中（防止「太原柳巷拍照」被「太原」带偏）。
    """
    s = (q or "").strip()
    if not s:
        return {"terms": [], "seg_of": [], "primary": [], "or_mode": False}
    if len(s) <= 3 and " " not in s:
        return {"terms": [s], "seg_of": [0], "primary": [True], "or_mode": False,
                "thin": False}

    terms: list[str] = []
    seg_of: list[int] = []
    primary: list[bool] = []

    def add(t: str, seg: int, prim: bool) -> None:
        t = t.strip()
        if not t or t in terms:
            return
        terms.append(t)
        seg_of.append(seg)
        primary.append(prim)

    seg = -1
    latin_spans = []
    for m in re.finditer(r"[A-Za-z][A-Za-z0-9_.+\-]{1,}", s):
        seg += 1
        latin_spans.append((m.start(), m.end()))
        add(m.group(0), seg, True)

    # 纯数字段只在没被上面的型号/编号吸收时才单独成段：
    # 否则 ATT-0357 会裂成「ATT-0357 + 0357」两段，AND 语义直接把它判空。
    for m in re.finditer(r"\d{4}", s):
        if any(a <= m.start() and m.end() <= b for a, b in latin_spans):
            continue
        seg += 1
        add(m.group(0), seg, True)

    # 中文按「连续中文段」分别切，不能把所有中文 run 拼成一条再切：
    # 「支付宝 2025 年 10 月到 2026 年 10 月的流水」拼起来会切出
    # 「支付宝年月」这种库里根本不存在的假词，真正的专名「支付宝」反而被吃掉，
    # 于是 D3 只能用「2026」「年月」去撞，撞回来一堆无关文件。
    cjk_runs = re.findall(r"[\u4e00-\u9fff]+", s)
    cjk_all = "".join(cjk_runs)
    if cjk_all:
        pattern = "|".join(re.escape(w) for w in sorted(_STOP_CJK, key=len, reverse=True))
        for run in cjk_runs:
            for part in re.split(pattern, run):
                part = part.strip()
                if len(part) < 2:
                    continue
                seg += 1
                add(part, seg, True)
                if len(part) >= 4:
                    # 试过再加 3-gram（想让「支付宝流水」里长出「支付宝」），实测
                    # 峰值从 1.5s 涨到 2.8–3.3s，而那一类查询的排序没有改善
                    # （单段查询下每条命中 cover 都是 1.0，排序退化成比融合分），
                    # 所以只保留 2-gram。
                    for i in range(len(part) - 1):
                        add(part[i:i + 2], seg, False)

    if not terms:
        return {"terms": [s], "seg_of": [0], "primary": [True], "or_mode": False}

    # 4–6 字的纯中文短词，整句本身往往就是条目标题：把「转专业方案」拆成
    # 「转专业」+「专业」+「方案」，「方案」被停用词吃掉后 archive 只能靠
    # 「转专业」这个碎片排序，命中的是别的学院的同族文件（ARC-0015/0017），
    # 真正的 ARC-0001/0005《…转专业方案.pdf》反而进不了前十。
    # 所以整句再作为一个主要词项补回第一段（不加段，覆盖度口径不变）。
    if 4 <= len(s) <= 6 and " " not in s and s == cjk_all and s not in terms:
        terms.insert(0, s)
        seg_of.insert(0, seg_of[0] if seg_of else 0)
        primary.insert(0, True)

    # 截断时保住主要词：先收 primary，再补 secondary
    if len(terms) > max_terms:
        keep = [i for i, p in enumerate(primary) if p][:max_terms]
        for i, p in enumerate(primary):
            if not p and len(keep) < max_terms + 4:
                keep.append(i)
        keep = sorted(set(keep))
        terms = [terms[i] for i in keep]
        seg_of = [seg_of[i] for i in keep]
        primary = [primary[i] for i in keep]
        remap = {old: new for new, old in enumerate(sorted(set(seg_of)))}
        seg_of = [remap[s_] for s_ in seg_of]

    or_mode = bool(re.search(r"关系|区别|对比|影响|不同|差异|区别是", cjk_all)) and len({*seg_of}) > 1
    # thin：一整句问话被停用词啃到只剩一个词（「我没学过的一门课」→「没学」）。
    # 这种查询必然靠一个碎片乱撞，结果不可信，标出来。
    thin = len(terms) == 1 and len(s) > 6
    return {"terms": terms, "seg_of": seg_of, "primary": primary, "or_mode": or_mode, "thin": thin}


def _qualify(items: list[dict], plan: dict, min_ratio: float | None = None) -> list[dict]:
    """按语义段覆盖度过滤 + 重排。

    fused 结果里每条都带 ranks（来源→名次，键形如 `chat|3`），由此可以还原
    「这条命中了哪几个词项」，进而算它覆盖了几个语义段。这样既能用 2-gram
    把「清偿」捞出来，又不会让只沾到「深圳」两个字的结果冒充「深圳实习」。
    """
    seg_terms: dict[int, list[tuple[int, bool]]] = {}
    for i, seg in enumerate(plan["seg_of"]):
        seg_terms.setdefault(seg, []).append((i, plan["primary"][i]))
    total_segs = max(1, len(seg_terms))
    # 默认不做丢弃（need=0），只算覆盖度用于排序与置信度。为什么不做硬门槛：
    # 「债务清偿顺序怎么定」拆成单段后，库里「清偿」命中 0 条，段级覆盖永远不成立，
    # 硬门槛会把这个真有会话的查询判空；而放宽又会让 F 组（应空）混进结果。
    # 两个诉求没法用一个阈值同时满足——所以召回不砍，用 top_cover/weak 把「不敢保证」
    # 显式告诉调用方，由 UI 决定是显示「未找到记录」还是列候选。
    need = min_ratio if min_ratio is not None else 0.0

    out = []
    for it in items:
        matched = set()
        for key in (it.get("ranks") or {}):
            try:
                matched.add(int(str(key).split("|")[1]))
            except (IndexError, ValueError):
                continue
        covered = 0
        for seg, lst in seg_terms.items():
            exact = any(i in matched for i, p in lst if p)
            grams = sum(1 for i, p in lst if not p and i in matched)
            if exact or grams >= 2:
                covered += 1
        if covered / total_segs >= need - 1e-9:
            it["cover"] = round(covered / total_segs, 2)
            # RRF 平票二级排序：一条长句拆 8 个词项、4 路来源就有 32 个 rank1，
            # 每个 rank1 都是 1/61，融合分完全相同，谁进 top10 取决于插入顺序。
            # 实测 D3（支付宝流水）在同一份代码的两次跑分里，ATT-0357 一次第 4、
            # 一次直接掉出前十——不是排序偏好问题，是没有次序定义。
            # 这里补「标题与查询的最长公共中文子串」作为平票加分：2 字起算、
            # 每个字 0.0002（1/61−1/62≈0.00026，约等于 1 个名次），只拆平票不改大局。
            cj = re.sub(r"[^\u4e00-\u9fff]", "", plan.get("q") or "")
            best = 0
            if cj:
                tl = it.get("title") or ""
                for L in range(min(6, len(cj)), 1, -1):
                    if any(cj[i:i + L] in tl for i in range(len(cj) - L + 1)):
                        best = L
                        break
            bonus = 0.0002 * best
            it["title_bonus"] = round(bonus, 6)
            out.append(it)
    out.sort(key=lambda x: (-x.get("cover", 0), -(x.get("fused", 0) + x.get("title_bonus", 0))))
    return out


def unified_search(q: str, mode: str = "all", limit: int = 40, offset: int = 0) -> dict:
    """mode: all | archive | memory | chat | corpus。

    2026-12-10 改造（P1）：
      · 跨组不再按「档案2 会话1 记忆1 语料1」的配额轮转，改为 RRF 融合后统一排序
      · 支持 offset 翻页，返回 next_offset
      · 每条结果带 fused（融合分）与 ranks（在各组内的名次），可解释
    """
    t0 = time.perf_counter()
    limit = max(1, min(int(limit or 40), 200))
    offset = max(0, int(offset or 0))
    # 融合池：要覆盖 offset+limit，否则翻到第 2 页就空了；上限 200 防止扫太深。
    depth = min(200, max(limit + offset, 30))

    plan = match_plan(q)
    plan["q"] = q
    terms = plan["terms"] or [q]
    multi = len(terms) > 1

    groups = {"archive": 0, "memory": 0, "chat": 0, "corpus": 0}
    totals = {"archive": 0, "memory": 0, "chat": 0, "corpus": 0}
    pools: dict = {}
    jobs = []

    single_char = len(q) == 1
    # 单字：档案路 chunk_fts 是 trigram 表达式，1 字构造不出 expr，本来也返回空，
    # 跳过可省一次 152MB 库的连接；语料 / 会话 / 记忆三路走 instr，单字有效。
    if mode in ("all", "archive") and not single_char:
        jobs.append(("archive", _archive_matches))
    if mode in ("all", "memory"):
        jobs.append(("memory", _memory_matches))
    if mode in ("all", "chat"):
        jobs.append(("chat", _chat_matches))
    if mode in ("all", "corpus"):
        jobs.append(("corpus", corpus_matches))

    if len(jobs) == 1:
        k, fn = jobs[0]
        try:
            pools[k] = fn(q, depth) or []
        except Exception:
            pools[k] = []
        groups[k] = min(len(pools[k]), limit)
    elif jobs:
        # 每个「词项 × 来源」跑一次，再统一融合：
        # 命中多个词的条目会因为出现在多张榜上而自然上浮，
        # 这正是「耀夜与黎星熠是什么关系」应得的排序，而不是靠任何手工权重。
        runs = []
        for k, fn in jobs:
            for ti, t in enumerate(terms):
                runs.append((f"{k}|{ti}", k, fn, t))

        def _safe(fn, t):
            try:
                return fn(t, depth) or []
            except Exception:
                return []

        with ThreadPoolExecutor(max_workers=min(8, max(1, len(runs)))) as pool:
            futs = [(key, k, pool.submit(_safe, fn, t)) for key, k, fn, t in runs]
            for key, k, fut in futs:
                try:
                    lst = fut.result(timeout=20)
                except Exception:
                    lst = []
                pools[key] = lst
                if not key.endswith("|0"):
                    continue
                groups[k] = min(len(lst), limit)

        # 计数只按主词项（第一个词）算，多词之间会重叠，相加必然虚高。
        if not multi:
            with ThreadPoolExecutor(max_workers=len(jobs)) as pool:
                count_futs = {pool.submit(_count_hits, k, q): k
                              for k, _ in jobs if not (single_char and k == "archive")}
                for fut, k in count_futs.items():
                    try:
                        totals[k] = fut.result(timeout=20)
                    except Exception:
                        totals[k] = 0
        else:
            with ThreadPoolExecutor(max_workers=len(jobs)) as pool:
                count_futs = {pool.submit(_count_hits, k, terms[0]): k
                              for k, _ in jobs if not (single_char and k == "archive")}
                for fut, k in count_futs.items():
                    try:
                        totals[k] = fut.result(timeout=20)
                    except Exception:
                        totals[k] = 0

    if mode == "all":
        ordered = []
        for key, rec in _rrf_fuse(pools):
            it = dict(rec["item"])
            it["fused"] = round(rec["w"], 6)
            it["ranks"] = rec["ranks"]
            ordered.append(it)
    else:
        sub = {k: v for k, v in pools.items() if k.split("|")[0] == mode}
        if multi:
            ordered = []
            for key, rec in _rrf_fuse(sub):
                it = dict(rec["item"])
                it["fused"] = round(rec["w"], 6)
                it["ranks"] = rec["ranks"]
                ordered.append(it)
        else:
            ordered = [dict(it) for it in (sub.get(mode + "|0") or pools.get(mode) or [])]

    # 多词查询按「语义段覆盖」过滤：只沾到一个 2-gram 的结果不算命中整句。
    # 严格（全覆盖）先来，判空再按 2/3、1/2 逐级放宽，最后一档才是 OR——
    # 问句里常有「关系/区别」以外的软约束，一次放到 OR 会把不该有的都捞上来。
    id_rows: list[dict] = []
    for t in terms:
        if _ID_RE.match(t):
            id_rows.extend(_archive_by_id(t))

    # 覆盖度过滤 + 排序：段级 OR（一条只命中一个语义段也算候选），但排序按
    # 「覆盖了几个段」优先。为什么不做段级 AND：实测「汤娟什么时候去的云南」
    # 池里有 123 条命中，却没有一条同时含「汤娟」和「云南」——AND 会把它判空，
    # 而「汤娟去云南」这件事恰恰是要回答的。是否可信由 top_cover 交给调用方判断。
    top_cover = None
    filtered = 0
    if multi:
        before = len(ordered)
        ordered = _qualify(ordered, plan)
        filtered = before - len(ordered)
        top_cover = ordered[0].get("cover") if ordered else 0.0

    if id_rows and mode in ("all", "archive"):
        seen_ids = {it.get("id") for it in ordered}
        head = [r for r in id_rows if r.get("id") not in seen_ids]
        ordered = head + ordered

    window = ordered[offset:offset + limit]
    reached_end = offset + len(window) >= len(ordered)
    if mode != "all":
        totals[mode] = _count_hits(mode, terms[0] if multi else q)

    return {
        "ok": True,
        "mode": mode,
        "count": len(window),
        "groups": groups,
        "totals": totals,
        "terms": terms,
        "or_mode": bool(plan.get("or_mode")) if multi else False,
        "filtered": filtered,
        "top_cover": top_cover,
        # weak：多段查询里最相关的一条也只覆盖了不到 6 成语义段。
        # 这不是「没结果」，而是「结果不敢保证对」——UI 应显示"未找到确信记录，
        # 以下是可能相关"，M0 里 F 组（应空）就按 weak=true 判正确。
        "weak": bool((multi and (top_cover or 0) < 0.6) or plan.get("thin")),
        "offset": offset,
        "next_offset": None if reached_end else offset + len(window),
        "pool": len(ordered),
        "elapsed_ms": round((time.perf_counter() - t0) * 1000, 1),
        "results": window,
    }


class Handler(BaseHTTPRequestHandler):
    server_version = _VERSION
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def _send(self, code: int, obj: dict):
        body = json.dumps(obj, ensure_ascii=False, indent=2).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _auth(self, reviewer: bool = False) -> bool:
        header = self.headers.get("Authorization", "")
        token = header[7:].strip() if header.startswith("Bearer ") else ""
        expected = read_token(REVIEWER_TOKEN_FILE if reviewer else TOKEN_FILE)
        if not expected or not token or not secrets.compare_digest(token, expected):
            self._send(401, {"ok": False, "error": "unauthorized"})
            return False
        return True

    def _json_body(self) -> dict | None:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0 or length > 2 * 1024 * 1024:
            self._send(413, {"ok": False, "error": "invalid_body_size"})
            return None
        try:
            return json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception:
            self._send(400, {"ok": False, "error": "invalid_json"})
            return None

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        if path == "/health":
            counts = {}
            try:
                counts["items"] = len(get_items())
            except Exception:
                counts["items"] = -1
            self._send(200, {
                "ok": True,
                "version": _VERSION,
                "library": str(LIB),
                "write_library": str(WRITE_LIB),
                "db": str(DB),
                "items": counts.get("items"),
                "index": index_status(),
                "allow_formal_publish": ALLOW_FORMAL_PUBLISH,
                "time": now_iso(),
            })
            return
        if path == "/v1/cards":
            if not self._auth():
                return
            qs = parse_qs(parsed.query)
            item_id = (qs.get("item_id", [""])[0] or "").strip()
            card_id = (qs.get("card_id", [""])[0] or "").strip()
            try:
                limit = min(max(int(qs.get("limit", ["20"])[0]), 1), 50)
            except Exception:
                limit = 20
            cards = index_cards(item_id=item_id, card_id=card_id, limit=limit)
            self._send(200, {"ok": True, "count": len(cards), "cards": cards})
            return
        if path == "/v1/unified/stats":
            if not self._auth():
                return
            idx = index_status() or {}
            items_total = idx.get("items_total") or idx.get("items_meta") or 0
            items_indexed = idx.get("items_indexed") or 0
            self._send(200, {
                "ok": True,
                "archive": {
                    "items": items_total,
                    "chunks": idx.get("chunks") or 0,
                    "cards": idx.get("cards") or 0,
                    "version": idx.get("index_version") or "",
                    # 页面要能回答「这份索引是什么时候的、有没有落后于条目表」。
                    # 写回链路是「笔记落盘 → 定时批处理 → 重建索引」，中间存在滞后窗口，
                    # 不暴露 built_at 和差值，用户看到条数对不上会以为丢数据。
                    "built_at": idx.get("built_at") or "",
                    "items_indexed": items_indexed,
                    "pending": max(items_total - items_indexed, 0) if items_indexed else 0,
                },
                "memory": memory_stats(),
                "chat": chat_stats(),
                "time": now_iso(),
            })
            return
        if path == "/v1/unified/search":
            if not self._auth():
                return
            if not rate_allow(self.client_address[0]):
                self._send(429, {"ok": False, "error": "rate_limited", "retry_after": int(_RATE_WINDOW)})
                return
            qs = parse_qs(parsed.query)
            q = (qs.get("q", [""])[0] or "").strip()[:80]
            mode = (qs.get("mode", ["all"])[0] or "all").lower()
            if mode not in ("all", "archive", "memory", "chat", "corpus"):
                mode = "all"
            if not q:
                self._send(400, {"ok": False, "error": "query_empty"})
                return
            try:
                limit = min(max(int(qs.get("limit", ["40"])[0]), 1), 200)
            except Exception:
                limit = 40
            try:
                offset = max(int(qs.get("offset", ["0"])[0]), 0)
            except Exception:
                offset = 0
            try:
                obj = unified_search(q, mode, limit, offset)
            except Exception as e:
                self._send(500, {"ok": False, "error": "unified_search_failed", "detail": str(e)[:200]})
                return
            obj["query"] = q
            obj["engine"] = "unified"
            obj["sealed"] = sealed_stats()
            self._send(200, obj)
            return
        # ---- 分层封存区：只有存在性元数据与密文，永远没有明文 ----
        if path == "/v1/sealed/presence":
            if not self._auth():
                return
            if not rate_allow(self.client_address[0]):
                self._send(429, {"ok": False, "error": "rate_limited", "retry_after": int(_RATE_WINDOW)})
                return
            qs = parse_qs(parsed.query)
            try:
                limit = int(qs.get("limit", ["50"])[0])
            except Exception:
                limit = 50
            obj = sealed_presence(
                conv=(qs.get("conv", [""])[0] or "").strip()[:120],
                level=(qs.get("level", [""])[0] or "").strip().upper(),
                day_from=(qs.get("from", [""])[0] or "").strip(),
                day_to=(qs.get("to", [""])[0] or "").strip(),
                limit=limit,
            )
            self._send(200 if obj.get("ok") else 500, obj)
            return
        if path.startswith("/v1/sealed/"):
            if not self._auth():
                return
            if not rate_allow(self.client_address[0]):
                self._send(429, {"ok": False, "error": "rate_limited", "retry_after": int(_RATE_WINDOW)})
                return
            cid = unquote(path[len("/v1/sealed/"):]).strip()
            obj = sealed_blob(cid)
            if not obj.get("ok"):
                err = obj.get("error")
                code = 404 if err == "not_found" else (400 if err == "bad_chunk_id" else 503)
                self._send(code, obj)
                return
            self._send(200, obj)
            return
        if path == "/v1/stats":
            if not self._auth():
                return
            self._send(200, {
                "ok": True,
                "version": _VERSION,
                "index": index_status(),
                "query": query_stats(max_lines=20000),
                "time": now_iso(),
            })
            return
        if path == "/v1/query-log":
            if not self._auth():
                return
            qs = parse_qs(parsed.query)
            try:
                limit = min(max(int(qs.get("limit", ["50"])[0]), 1), 200)
            except Exception:
                limit = 50
            rows = []
            if QUERY_LOG.exists():
                with QUERY_LOG.open("r", encoding="utf-8", errors="replace") as f:
                    for line in f.readlines()[-limit:]:
                        try:
                            rows.append(json.loads(line))
                        except Exception:
                            continue
            self._send(200, {"ok": True, "count": len(rows), "items": rows})
            return
        if path == "/v1/search":
            if not self._auth():
                return
            if not rate_allow(self.client_address[0]):
                self._send(429, {"ok": False, "error": "rate_limited", "retry_after": int(_RATE_WINDOW)})
                return
            q = (parse_qs(parsed.query).get("q", [""])[0] or "").strip()
            if len(q) < 2:
                self._send(400, {"ok": False, "error": "query_too_short"})
                return
            try:
                limit = min(max(int(parse_qs(parsed.query).get("limit", ["20"])[0]), 1), 50)
            except Exception:
                limit = 20
            t0 = time.perf_counter()
            query_id = "q-" + secrets.token_hex(6)
            try:
                pdlm_res = search_pdlm(q, limit)
                if pdlm_res:
                    elapsed = round((time.perf_counter() - t0) * 1000, 2)
                    obj = {
                        "ok": True,
                        "query": q,
                        "query_id": query_id,
                        "elapsed_ms": elapsed,
                        "engine": "pdlm",
                        "mode": pdlm_res["mode"],
                        "count": pdlm_res["count"],
                        "matches": pdlm_res["matches"],
                    }
                    append_query_log({
                        "ts": now_iso(), "query_id": query_id, "q": q, "limit": limit,
                        "engine": "pdlm", "mode": pdlm_res["mode"],
                        "count": pdlm_res["count"], "ok": True,
                        "elapsed_ms": elapsed, "actor": self.client_address[0],
                    })
                    self._send(200, obj)
                    return
                mode, rows = search_fts(q, limit)
                matches = []
                for r in rows:
                    item = get_item(str(r.get("item_id", ""))) or {}
                    matches.append({
                        "item_id": r.get("item_id", ""),
                        "title": r.get("title", ""),
                        "snippet": r.get("snip", ""),
                        "score": r.get("score", 0),
                        "path": item.get("text_path", ""),
                        "item_type": item.get("item_type", ""),
                        "match_reason": "legacy_" + str(mode),
                        "card_id": "",
                    })
                elapsed = round((time.perf_counter() - t0) * 1000, 2)
                obj = {
                    "ok": True, "query": q, "query_id": query_id, "elapsed_ms": elapsed,
                    "engine": "legacy", "mode": mode, "count": len(matches), "matches": matches,
                }
                append_query_log({
                    "ts": now_iso(), "query_id": query_id, "q": q, "limit": limit,
                    "engine": "legacy", "mode": mode, "count": len(matches), "ok": True,
                    "elapsed_ms": elapsed, "actor": self.client_address[0],
                })
                self._send(200, obj)
            except Exception as e:
                elapsed = round((time.perf_counter() - t0) * 1000, 2)
                append_query_log({
                    "ts": now_iso(), "query_id": query_id, "q": q, "limit": limit,
                    "engine": "error", "mode": "error", "count": 0, "ok": False,
                    "elapsed_ms": elapsed, "actor": self.client_address[0],
                    "error": str(e)[:200],
                })
                self._send(500, {"ok": False, "error": "search_failed", "detail": str(e)[:300]})
            return
        if path == "/v1/memory/stats":
            if not self._auth():
                return
            try:
                n = memory_stats()
            except Exception:
                n = 0
            self._send(200, {"ok": True, "memory": n, "time": now_iso()})
            return
        if path == "/v1/memory/search":
            if not self._auth():
                return
            qs = parse_qs(parsed.query)
            q = (qs.get("q", [""])[0] or "").strip()[:80]
            if not q:
                self._send(400, {"ok": False, "error": "missing_query"})
                return
            try:
                limit = min(max(int(qs.get("limit", ["20"])[0]), 1), 50)
            except Exception:
                limit = 20
            t0 = time.perf_counter()
            try:
                results = cached_search(("memory", q, limit), lambda: search_memory(q, limit))
            except Exception as e:
                self._send(500, {"ok": False, "error": "memory_search_failed", "detail": str(e)[:120]})
                return
            self._send(200, {
                "ok": True,
                "query": q,
                "count": len(results),
                "elapsed_ms": round((time.perf_counter() - t0) * 1000, 1),
                "results": results,
            })
            return
        if path == "/v1/chat/stats":
            if not self._auth():
                return
            try:
                n = chat_stats()
            except Exception:
                n = 0
            self._send(200, {"ok": True, "docs": n, "time": now_iso()})
            return
        if path == "/v1/chat/search":
            # 2026-12-10（P2）：原来直接 410，但 nginx 仍把 /api/pdlm/chat/search rewrite
            # 到这里，客户端把 410 当成"服务坏了"。改成接口正常、能力已并线：回空结果 +
            # retired 标记，指向真正能查会话的地方。
            if not self._auth():
                return
            self._send(200, {
                "ok": True, "count": 0, "results": [], "retired": True,
                "use": "/v1/knowledge/search (会话片段) 或 /v1/unified/search?mode=chat",
            })
            return
        if path == "/v1/chat/search_legacy":
            if not self._auth():
                return
            qs = parse_qs(parsed.query)
            q = (qs.get("q", [""])[0] or "").strip()[:80]
            if not q:
                self._send(400, {"ok": False, "error": "missing_query"})
                return
            try:
                limit = min(max(int(qs.get("limit", ["20"])[0]), 1), 50)
            except Exception:
                limit = 20
            t0 = time.perf_counter()
            try:
                results = cached_search(("chat", q, limit), lambda: search_chat_archive(q, limit))
            except Exception as e:
                self._send(500, {"ok": False, "error": "chat_search_failed", "detail": str(e)[:120]})
                return
            self._send(200, {
                "ok": True,
                "query": q,
                "count": len(results),
                "elapsed_ms": round((time.perf_counter() - t0) * 1000, 1),
                "results": results,
            })
            return
        if path == "/v1/knowledge/search":
            if not self._auth():
                return
            qs = parse_qs(parsed.query)
            q = (qs.get("q", [""])[0] or "").strip()[:80]
            if not q:
                self._send(400, {"ok": False, "error": "missing_query"})
                return
            try:
                limit = min(max(int(qs.get("limit", ["30"])[0]), 1), 50)
            except Exception:
                limit = 30
            t0 = time.perf_counter()
            formal = []
            chat_n = 0
            try:
                formal_res = search_pdlm(q, limit) or {}
                for m in (formal_res.get("matches") or []):
                    formal.append({
                        "id": m.get("item_id") or m.get("id") or "",
                        "title": (m.get("title") or "未命名")[:120],
                        "excerpt": re.sub(r"\s+", " ", (m.get("snippet") or m.get("excerpt") or "")).strip()[:240],
                        "updatedAt": str(m.get("updated_at") or m.get("date") or ""),
                        "meta": (m.get("item_type") or "")[:24],
                        "source": "pdlm",
                    })
                chat_n = len(cached_search(("chat", q, limit), lambda: search_chat_archive(q, limit)))
            except Exception as e:
                self._send(500, {"ok": False, "error": "knowledge_search_failed", "detail": str(e)[:160]})
                return
            chat = cached_search(("chat", q, limit), lambda: search_chat_archive(q, limit))
            norm = lambda t: re.sub(r"[\W_]+", "", (t or "")).lower()[:60]
            seen = {norm(x["title"]) for x in formal}
            merged = list(formal)
            for c in chat:
                k = norm(c.get("title"))
                if k and k in seen:
                    continue
                seen.add(k)
                merged.append({
                    "id": c.get("id"),
                    "title": c.get("title") or "未命名",
                    "excerpt": c.get("excerpt") or "",
                    "updatedAt": c.get("updatedAt") or "",
                    "meta": c.get("meta") or "",
                    "source": "chat-archive",
                })
            self._send(200, {
                "ok": True,
                "query": q,
                "count": len(merged),
                "formal": len(formal),
                "chat": chat_n,
                "elapsed_ms": round((time.perf_counter() - t0) * 1000, 1),
                "results": merged[:limit + 20],
            })
            return
        if path.startswith("/v1/item/"):
            if not self._auth():
                return
            item_id = unquote(path[len("/v1/item/"):])
            row = get_item(item_id)
            if not row:
                self._send(404, {"ok": False, "error": "item_not_found"})
                return
            self._send(200, {"ok": True, "item": item_brief(row)})
            return
        if path.startswith("/v1/read/"):
            if not self._auth():
                return
            item_id = unquote(path[len("/v1/read/"):])
            qs = parse_qs(parsed.query)
            level = (qs.get("level", ["l0"])[0] or "l0").lower()
            try:
                max_chars = min(max(int(qs.get("max_chars", ["200000"])[0]), 200), 500000)
            except Exception:
                max_chars = 200000
            code, obj = read_level(item_id, level, max_chars)
            self._send(code, obj)
            return
        if path == "/v1/review/queue":
            if not self._auth(reviewer=True):
                return
            self._send(200, {"ok": True, "items": review_queue()})
            return
        self._send(404, {"ok": False, "error": "not_found"})

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path
        if path == "/v1/propose":
            if not self._auth():
                return
            if not rate_allow(self.client_address[0]):
                self._send(429, {"ok": False, "error": "rate_limited", "retry_after": int(_RATE_WINDOW)})
                return
            payload = self._json_body()
            if payload is None:
                return
            code, obj = write_draft(payload)
            self._send(code, obj)
            return
        if path == "/v1/publish":
            if not self._auth(reviewer=True):
                return
            payload = self._json_body()
            if payload is None:
                return
            code, obj = publish_note(payload)
            self._send(code, obj)
            return
        if path == "/v1/review":
            if not self._auth(reviewer=True):
                return
            payload = self._json_body()
            if payload is None:
                return
            code, obj = update_review(payload)
            self._send(code, obj)
            return
        self._send(404, {"ok": False, "error": "not_found"})


def _warm_up() -> None:
    """启动后先跑几条代表性查询，把四路索引的热页提前拉进来。

    不预热的话，服务重启后第一个查询要 7s（A1「耀」实测 7038ms）、第二个 3.6s，
    因为索引文件 166MB 全在磁盘上。预热放在后台线程里，不阻塞监听端口，
    也不影响已经起来的请求——最坏情况是并发抢一点 IO。
    """
    for q in ("耀夜", "阿瓦隆", "支付宝 2025 年 10 月的流水", "汤娟什么时候去的云南"):
        try:
            unified_search(q, "all", 20, 0)
        except Exception:
            pass


def main():
    for d in (AI_DIR, REVIEW_DIR, REVIEW_APPROVED, REJECTED_DIR):
        d.mkdir(parents=True, exist_ok=True)
    threading.Thread(target=_warm_up, daemon=True).start()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.daemon_threads = True
    print(f"{_VERSION} listening on http://{HOST}:{PORT} library={LIB}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
