#!/usr/bin/env python3
"""PDLM chunk index (P2).

Rebuildable SQLite index:
  - chunk-level text
  - FTS5 over pre-tokenized Chinese bigrams + ASCII words
  - title fuzzy fallback (stdlib difflib, no external dependency)
  - alias table sourced from archive.db.terms

The index is a derived artifact. The archive tree remains the source of truth.
"""
from __future__ import annotations

import argparse
import difflib
import hashlib
import json
import os
import re
import sqlite3
import sys
import time
import unicodedata
from collections import OrderedDict
from pathlib import Path

CJK_RUN = re.compile(r"[\u3400-\u9fff]+")
WORD_RUN = re.compile(r"[A-Za-z0-9_]+")
TOKEN_RUN = re.compile(r"[\u3400-\u9fff]+|[A-Za-z0-9_]+")
CHUNK_SIZE = 700
CHUNK_OVERLAP = 120
INDEX_VERSION = "pdlm-index/2.4"
_FUZZY_CACHE = {"key": None, "rows": []}
_CARD_CACHE = {"key": None, "map": {}}
_RESULT_CACHE = OrderedDict()
_RESULT_CACHE_MAX = 128
_RESULT_CACHE_TTL = 30.0

PII_PATTERNS = [
    ("邮箱", re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")),
    ("身份证", re.compile(r"(?<![0-9A-Za-z])\d{17}[\dXx](?![0-9A-Za-z])")),
    ("银行卡", re.compile(r"(?<![0-9A-Za-z])\d{16,19}(?![0-9A-Za-z])")),
    ("手机", re.compile(r"(?<![0-9A-Za-z])(?:\+?86[- ]?)?1[3-9]\d{9}(?![0-9A-Za-z])")),
]


def redact_sensitive(text: str) -> str:
    text = text or ""
    for label, pat in PII_PATTERNS:
        text = pat.sub(f"[{label}]", text)
    return text


def norm(s: str) -> str:
    return unicodedata.normalize("NFKC", s or "").lower()


def tokenize(text: str) -> str:
    text = norm(text)
    out: list[str] = []
    for m in TOKEN_RUN.finditer(text):
        s = m.group(0)
        if CJK_RUN.fullmatch(s):
            if len(s) == 1:
                out.append(s)
            else:
                out.extend(s[i:i + 2] for i in range(len(s) - 1))
        else:
            out.append(s)
    return " ".join(out)


def query_groups(q: str) -> list[list[str]]:
    q = norm(q)
    groups: list[list[str]] = []
    for m in TOKEN_RUN.finditer(q):
        s = m.group(0)
        if CJK_RUN.fullmatch(s):
            if len(s) == 1:
                groups.append([s])
            elif len(s) == 2:
                groups.append([s])
            else:
                groups.append([s[i:i + 2] for i in range(len(s) - 1)])
        else:
            groups.append([s])
    return groups


def build_query_expr(q: str, joiner: str = " AND ", scope: str | None = None) -> str:
    """scope 形如 `{title_tokens tokens}`：把每个短语限定到这些列。

    为什么需要列限定：FTS5 的一条短语（`"体测 测数 数据"`）不能跨列匹配。
    索引 2.4 把标题从正文列里拆出去之后，不限定列的表达式只会去正文里找，
    "只在标题里出现"的查询就会整条判空——这是 2.3 版本踩过的坑。
    加上 `{title_tokens tokens} :` 之后，语义是"这两列里任意一列命中即可"，
    列权重仍然按实际命中的列分别计分，正好是字段加权要的效果。
    """
    groups = query_groups(q)
    if not groups:
        return ""
    pre = f"{scope} : " if scope else ""
    if joiner == " OR ":
        # OR is the partial-evidence fallback: individual bigrams, not the
        # strict consecutive phrase used by AND.
        return " OR ".join(
            pre + '"' + t.replace('"', '""') + '"'
            for g in groups for t in g
        )
    parts = []
    for g in groups:
        if len(g) == 1:
            parts.append(pre + '"' + g[0].replace('"', '""') + '"')
        else:
            # phrase = consecutive bigrams; avoids matching scattered characters
            parts.append(pre + '"' + " ".join(t.replace('"', '""') for t in g) + '"')
    return joiner.join(parts)


def make_snippet(text: str, q: str, width: int = 80) -> str:
    text = text or ""
    qn = norm(q)
    pos = text.lower().find(qn) if qn else -1
    if pos < 0:
        groups = query_groups(q)
        for g in groups:
            t = g[0] if g else ""
            pos = text.lower().find(t)
            if pos >= 0:
                break
    if pos < 0:
        return redact_sensitive(text[: width * 2].replace("\n", " ").strip())
    start = max(0, pos - width)
    end = min(len(text), pos + len(qn or "") + width)
    core = text[start:end].replace("\n", " ")
    rel_pos = pos - start
    rel_end = rel_pos + len(qn or "")
    snip = ("…" if start else "") + core[:rel_pos] + "[" + core[rel_pos:rel_end] + "]" + core[rel_end:] + ("…" if end < len(text) else "")
    return redact_sensitive(snip)


def resolve_path(lib: Path, rel: str) -> Path | None:
    if not rel:
        return None
    p = Path(rel)
    candidates = [p] if p.is_absolute() else [lib / "00_档案馆" / p, lib / p]
    for c in candidates:
        try:
            c = c.resolve()
            c.relative_to(lib)
        except Exception:
            continue
        if c.is_file():
            return c
    return None


def chunk_text(text: str) -> list[tuple[int, int, str]]:
    text = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not text:
        return []
    n = len(text)
    if n <= CHUNK_SIZE:
        return [(0, n, text)]
    out = []
    start = 0
    while start < n:
        end = min(n, start + CHUNK_SIZE)
        # prefer a paragraph or sentence boundary in the last 25%
        if end < n:
            window = text[start + int(CHUNK_SIZE * 0.62):end]
            for sep in ("\n\n", "\n", "。", "！", "？", ". ", "! ", "? "):
                idx = window.rfind(sep)
                if idx > 0:
                    end = start + int(CHUNK_SIZE * 0.62) + idx + len(sep)
                    break
        piece = text[start:end].strip()
        if piece:
            out.append((start, end, piece))
        if end >= n:
            break
        start = max(start + 1, end - CHUNK_OVERLAP)
    return out


def build(args) -> int:
    lib = Path(args.library).resolve()
    archive_db = Path(args.archive_db).resolve()
    out = Path(args.db).resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(out.suffix + ".tmp")
    for p in (tmp, Path(str(tmp) + "-wal"), Path(str(tmp) + "-shm")):
        try:
            p.unlink()
        except FileNotFoundError:
            pass

    t0 = time.time()
    src = sqlite3.connect(f"file:{archive_db}?mode=ro", uri=True)
    src.row_factory = sqlite3.Row
    con = sqlite3.connect(str(tmp))
    con.execute("PRAGMA journal_mode=OFF")
    con.execute("PRAGMA synchronous=OFF")
    con.execute("PRAGMA temp_store=MEMORY")
    con.execute("PRAGMA cache_size=-80000")
    cur = con.cursor()
    cur.executescript(
        """
        CREATE TABLE items_meta(
            item_id TEXT PRIMARY KEY,
            item_type TEXT,
            title TEXT,
            tags TEXT,
            series_id TEXT,
            case_id TEXT,
            status TEXT,
            access TEXT,
            text_path TEXT,
            summary_path TEXT,
            created TEXT,
            updated TEXT
        );
        CREATE TABLE chunks(
            chunk_id INTEGER PRIMARY KEY,
            item_id TEXT NOT NULL,
            item_type TEXT,
            title TEXT,
            chunk_index INTEGER,
            start_char INTEGER,
            end_char INTEGER,
            text TEXT,
            path TEXT,
            content_hash TEXT
        );
        CREATE VIRTUAL TABLE chunk_fts USING fts5(
            chunk_id UNINDEXED,
            item_id UNINDEXED,
            title UNINDEXED,
            title_tokens,
            tokens,
            tokenize='unicode61 remove_diacritics 2'
        );
        CREATE TABLE aliases(
            alias TEXT,
            canonical_item_id TEXT,
            canonical_title TEXT,
            kind TEXT,
            weight REAL
        );
        CREATE TABLE cards(
            card_id TEXT PRIMARY KEY,
            item_id TEXT NOT NULL,
            title TEXT,
            abstract TEXT,
            tags TEXT,
            entities TEXT,
            event_date TEXT,
            canonical_path TEXT,
            summary_path TEXT,
            source_hash TEXT,
            confidence REAL,
            review_status TEXT
        );
        CREATE TABLE summaries(
            item_id TEXT PRIMARY KEY,
            one_sentence TEXT,
            points TEXT,
            tags TEXT,
            source_chunks TEXT,
            method TEXT,
            confidence REAL,
            review_required INTEGER
        );
        CREATE INDEX idx_chunks_item ON chunks(item_id);
        CREATE INDEX idx_aliases_alias ON aliases(alias);
        CREATE INDEX idx_cards_item ON cards(item_id);
        CREATE INDEX idx_cards_title ON cards(title);
        """
    )
    items = src.execute(
        """
        SELECT item_id, item_type, title, tags, series_id, case_id, status, access,
               text_path, fulltext_path, analysis_path, created, updated
        FROM items
        ORDER BY item_id
        """
    ).fetchall()
    if args.limit:
        items = items[: args.limit]

    indexed = 0
    chunks = 0
    text_bytes = 0
    missing = []
    MEDIA_EXT = {
        ".mp4", ".mkv", ".mov", ".avi", ".webm", ".flv",
        ".mp3", ".wav", ".flac", ".m4a", ".aac", ".ogg", ".ncm",
        ".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp",
        ".zip", ".rar", ".7z", ".tar", ".gz", ".iso",
    }

    def _is_media(*values):
        for v in values:
            if v and os.path.splitext(str(v))[1].lower() in MEDIA_EXT:
                return True
        return False

    for i, r in enumerate(items, 1):
        cur.execute(
            """
            INSERT OR REPLACE INTO items_meta
            (item_id,item_type,title,tags,series_id,case_id,status,access,text_path,summary_path,created,updated)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
            """,
            (
                r["item_id"], r["item_type"], r["title"], r["tags"], r["series_id"],
                r["case_id"], r["status"], r["access"] or "private",
                r["text_path"], r["fulltext_path"] or r["analysis_path"],
                r["created"], r["updated"],
            ),
        )
        rel = r["fulltext_path"] or r["text_path"]
        p = resolve_path(lib, rel or "")
        if not p:
            # P3 OCR sidecar fallback.  This is a derived text layer, not a
            # formal-tree write; filenames are item-id based by convention.
            for cand in (
                lib / "_derived" / "ocr" / (r["item_id"] + ".ocr.txt"),
                lib / "_derived" / "ocr" / (r["item_id"] + ".txt"),
            ):
                if cand.is_file():
                    p = cand
                    rel = str(cand.relative_to(lib))
                    break
        if not p:
            if not _is_media(r["title"], r["text_path"], r["fulltext_path"]):
                missing.append(r["item_id"])
            meta_text = ((r["title"] or "") + "\n" + (r["tags"] or "")).strip()
            if meta_text:
                h = "sha256:" + hashlib.sha256(meta_text.encode("utf-8")).hexdigest()
                cur.execute(
                    """
                    INSERT INTO chunks(item_id,item_type,title,chunk_index,start_char,end_char,text,path,content_hash)
                    VALUES (?,?,?,?,?,?,?,?,?)
                    """,
                    (r["item_id"], r["item_type"], r["title"], 0, 0, len(meta_text), meta_text, "", h),
                )
                cid = cur.lastrowid
                cur.execute(
                    "INSERT INTO chunk_fts(chunk_id,item_id,title,title_tokens,tokens) VALUES (?,?,?,?,?)",
                    (cid, r["item_id"], "", tokenize(r["title"]), tokenize(meta_text)),
                )
                chunks += 1
            continue
        try:
            text = p.read_text(encoding="utf-8", errors="replace")
        except OSError:
            missing.append(r["item_id"])
            continue
        text_bytes += len(text.encode("utf-8"))
        for idx, (start, end, piece) in enumerate(chunk_text(text)):
            h = "sha256:" + hashlib.sha256(piece.encode("utf-8")).hexdigest()
            cur.execute(
                """
                INSERT INTO chunks(item_id,item_type,title,chunk_index,start_char,end_char,text,path,content_hash)
                VALUES (?,?,?,?,?,?,?,?,?)
                """,
                (r["item_id"], r["item_type"], r["title"], idx, start, end, piece, str(p.relative_to(lib)), h),
            )
            cid = cur.lastrowid
            cur.execute(
                "INSERT INTO chunk_fts(chunk_id,item_id,title,title_tokens,tokens) VALUES (?,?,?,?,?)",
                (cid, r["item_id"], "", tokenize(r["title"]), tokenize(piece)),
            )
            chunks += 1
        indexed += 1
        if i % 200 == 0:
            con.commit()
            print(f"  {i}/{len(items)} items, {chunks} chunks", flush=True)
    con.commit()

    # P4 cards and P3 summaries are derived tables.  Missing files are legal:
    # the index remains buildable before P4 has ever run.
    cards_path = lib / "_derived" / "cards" / "cards.jsonl"
    cards_loaded = 0
    if cards_path.is_file():
        for line in cards_path.read_text(encoding="utf-8").splitlines():
            try:
                c = json.loads(line)
            except Exception:
                continue
            cur.execute(
                """INSERT OR REPLACE INTO cards
                (card_id,item_id,title,abstract,tags,entities,event_date,canonical_path,
                 summary_path,source_hash,confidence,review_status)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    c.get("card_id", ""), c.get("item_id", ""), c.get("title", ""),
                    c.get("abstract", ""), json.dumps(c.get("tags", []), ensure_ascii=False),
                    json.dumps(c.get("entities", []), ensure_ascii=False), c.get("event_date", ""),
                    c.get("canonical_path", ""), c.get("summary_path", ""), c.get("source_hash", ""),
                    float(c.get("confidence", 0.75)), c.get("review_status", "legacy"),
                ),
            )
            cards_loaded += 1
        con.commit()

    summaries_loaded = 0
    summary_dir = lib / "_derived" / "summary"
    if summary_dir.is_dir():
        for sp in sorted(summary_dir.glob("*.json")):
            try:
                s = json.loads(sp.read_text(encoding="utf-8"))
            except Exception:
                continue
            if not s.get("item_id"):
                continue
            cur.execute(
                """INSERT OR REPLACE INTO summaries
                (item_id,one_sentence,points,tags,source_chunks,method,confidence,review_required)
                VALUES (?,?,?,?,?,?,?,?)""",
                (
                    s.get("item_id", ""), s.get("one_sentence", ""),
                    json.dumps(s.get("points", []), ensure_ascii=False),
                    json.dumps(s.get("tags", []), ensure_ascii=False),
                    json.dumps(s.get("source_chunks", []), ensure_ascii=False),
                    s.get("method", ""), float(s.get("confidence", 0.0)),
                    1 if s.get("review_required") else 0,
                ),
            )
            summaries_loaded += 1
        con.commit()

    # aliases from terms + titles
    term_rows = src.execute("SELECT term, item_id, weight, term_type FROM terms").fetchall()
    title_map = {r["item_id"]: r["title"] for r in items}
    for t in term_rows:
        term = (t["term"] or "").strip()
        if len(term) < 2:
            continue
        try:
            w = float(t["weight"] or 0)
        except ValueError:
            w = 0.0
        cur.execute(
            "INSERT INTO aliases(alias,canonical_item_id,canonical_title,kind,weight) VALUES (?,?,?,?,?)",
            (term, t["item_id"], title_map.get(t["item_id"], ""), t["term_type"] or "term", w),
        )
    for r in items:
        if r["title"]:
            cur.execute(
                "INSERT INTO aliases(alias,canonical_item_id,canonical_title,kind,weight) VALUES (?,?,?,?,?)",
                (r["title"], r["item_id"], r["title"], "title", 1.0),
            )
    con.commit()

    meta = {
        "index_version": INDEX_VERSION,
        "built_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "source_archive_db": str(archive_db),
        "source_library": str(lib),
        "items_total": len(items),
        "items_meta": len(items),
        "items_indexed": indexed,
        "items_missing_text": missing,
        "chunks": chunks,
        "text_bytes": text_bytes,
        "aliases": con.execute("SELECT count(*) FROM aliases").fetchone()[0],
        "cards": cards_loaded,
        "summaries": summaries_loaded,
    }
    # 词项文档频次表：fts5vocab 直接读 FTS5 倒排索引，给出 (term, df, cnt)。
    # 用途是查询侧按 IDF 给词项加权（BM25 的标准 idf 定义），不必外挂分词库、
    # 也不必在每次检索时重算 count(*) —— 一个 15 万行的普通表，按主键取一次
    # 就是一次索引查找。见 https://www.sqlite.org/fts5.html#the_fts5vocab_module
    try:
        cur.execute("CREATE TABLE term_df(term TEXT PRIMARY KEY, df INTEGER, cnt INTEGER)")
        cur.execute("CREATE VIRTUAL TABLE vocab USING fts5vocab('chunk_fts', 'row')")
        cur.execute("INSERT INTO term_df(term,df,cnt) SELECT term,doc,cnt FROM vocab")
        cur.execute("DROP TABLE vocab")
        con.commit()
        meta["term_df"] = con.execute("SELECT count(*) FROM term_df").fetchone()[0]
    except Exception as e:  # 词频表是增强项，失败不影响主索引可用
        meta["term_df"] = f"failed: {e}"
    cur.execute("CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT)")
    for k, v in meta.items():
        cur.execute("INSERT INTO meta(key,value) VALUES (?,?)", (k, json.dumps(v, ensure_ascii=False)))
    con.commit()
    # FTS optimize helps query latency after bulk insert
    try:
        cur.execute("INSERT INTO chunk_fts(chunk_fts) VALUES('optimize')")
        con.commit()
    except Exception:
        pass
    integrity = con.execute("PRAGMA integrity_check").fetchone()[0]
    con.close()
    src.close()
    if integrity != "ok":
        print(f"integrity_check failed: {integrity}", file=sys.stderr)
        return 1
    os.replace(tmp, out)
    meta["db_bytes"] = out.stat().st_size
    meta["elapsed_sec"] = round(time.time() - t0, 1)
    meta["integrity"] = integrity
    print(json.dumps(meta, ensure_ascii=False, indent=2))
    return 0


def open_index(db: Path):
    return sqlite3.connect(f"file:{db}?mode=ro", uri=True)


def fuzzy_candidates(con, db: Path, q: str, limit: int) -> list:
    """Typo-tolerant title/alias candidates.  Runs before the expensive
    full-text LIKE fallback so short Chinese typos do not scan every chunk."""
    qn = norm(q)
    key = (str(db), db.stat().st_mtime)
    if _FUZZY_CACHE.get("key") != key:
        titles = [
            (norm(r["title"]), r["item_id"], r["title"], r["tags"], r["status"])
            for r in con.execute("SELECT item_id,title,tags,status FROM items_meta")
        ]
        aliases = [
            (norm(r["alias"]), r["canonical_item_id"], r["canonical_title"])
            for r in con.execute(
                "SELECT alias,canonical_item_id,canonical_title FROM aliases WHERE length(alias)>=2"
            )
        ]
        _FUZZY_CACHE["titles"] = titles
        _FUZZY_CACHE["aliases"] = aliases
        _FUZZY_CACHE["key"] = key

    qchars = set(qn)
    min_score = 0.38 if len(qn) <= 2 else 0.45
    scored = []
    for ntitle, item_id, title, tags, status in _FUZZY_CACHE["titles"]:
        char_recall = len(qchars & set(ntitle)) / max(1, len(qchars))
        if char_recall < 0.40:
            continue
        ratio = difflib.SequenceMatcher(None, qn, ntitle).ratio()
        score = max(ratio, char_recall * 0.85)
        if score >= min_score:
            scored.append((score, item_id, title, tags, status))
    seen = {x[1] for x in scored}
    for nalias, item_id, title in _FUZZY_CACHE["aliases"]:
        char_recall = len(qchars & set(nalias)) / max(1, len(qchars))
        if char_recall < 0.45 or item_id in seen:
            continue
        ratio = difflib.SequenceMatcher(None, qn, nalias).ratio()
        score = max(ratio, char_recall * 0.85)
        if score >= 0.52:
            scored.append((score, item_id, title, "", ""))
            seen.add(item_id)
    scored.sort(key=lambda x: x[0], reverse=True)
    rows = []
    for score, item_id, title, tags, status in scored[:limit]:
        rows.append({
            "chunk_id": None,
            "item_id": item_id,
            "title": title,
            "chunk_index": None,
            "text": (title or "") + " " + (tags or ""),
            "path": "",
            "item_type": "",
            "score": -score,
        })
    return rows


def search_index(db: Path, q: str, limit: int = 10) -> dict:
    db = Path(db).resolve()
    q = (q or "").strip()
    limit = max(1, min(int(limit), 200))
    if not db.exists():
        return {"ok": False, "error": "index_missing", "db": str(db)}
    if len(q) < 2:
        return {"ok": False, "error": "query_too_short"}
    try:
        st = db.stat()
        db_key = (str(db), st.st_mtime, st.st_size)
    except OSError:
        st = None
        db_key = (str(db), 0, 0)
    cache_key = (db_key, q, limit)
    cached = _RESULT_CACHE.get(cache_key)
    if cached is not None and (time.time() - cached[0]) < _RESULT_CACHE_TTL:
        _RESULT_CACHE.move_to_end(cache_key)
        return cached[1]
    con = open_index(db)
    con.row_factory = sqlite3.Row
    card_map = {}
    try:
        cards_key = (str(db), st.st_mtime if st else 0)
        if _CARD_CACHE.get("key") != cards_key:
            _CARD_CACHE["map"] = {
                r["item_id"]: r["card_id"]
                for r in con.execute("SELECT item_id,card_id FROM cards")
            }
            _CARD_CACHE["key"] = cards_key
        card_map = _CARD_CACHE["map"]
    except (sqlite3.Error, OSError):
        card_map = {}
    exact = con.execute(
        """
        SELECT item_id,item_type,title,tags,text_path,status,access
        FROM items_meta
        WHERE item_id = ? COLLATE NOCASE OR title = ? COLLATE NOCASE
        LIMIT 1
        """,
        (q, q),
    ).fetchone()
    exact_match = None
    if exact:
        # An exact title is a strong signal, not a reason to stop searching:
        # a work such as "耀夜" also appears in many chunks and related items.
        text = ((exact["title"] or "") + "\n" + (exact["tags"] or "")).strip()
        exact_match = {
            "chunk_id": None,
            "item_id": exact["item_id"],
            "title": exact["title"],
            "chunk_index": None,
            "snippet": redact_sensitive(text),
            "score": 0.0,
            "path": exact["text_path"] or "",
            "item_type": exact["item_type"] or "",
            "match_reason": "exact_id_or_title",
            "card_id": card_map.get(exact["item_id"], ""),
        }
    expr = build_query_expr(q)
    mode = "fts"
    rows = []
    if expr:
        try:
            rows = con.execute(
                """
                SELECT c.chunk_id,c.item_id,c.title,c.chunk_index,c.text,c.path,c.item_type,
                       bm25(chunk_fts, 0.0,0.0,0.0,10.0,1.0) AS score
                FROM chunk_fts JOIN chunks c ON c.chunk_id = chunk_fts.chunk_id
                WHERE chunk_fts MATCH ?
                ORDER BY score ASC
                LIMIT ?
                """,
                (expr, limit * 3),
            ).fetchall()
        except sqlite3.OperationalError:
            rows = []
    if not rows:
        # A multi-concept query should still return partial evidence instead
        # of collapsing to zero when one term is absent.  This is a lower-
        # precision fallback, so it runs only after strict AND finds nothing.
        expr_or = build_query_expr(q, " OR ")
        if expr_or and expr_or != expr:
            try:
                rows = con.execute(
                    """
                    SELECT c.chunk_id,c.item_id,c.title,c.chunk_index,c.text,c.path,c.item_type,
                           bm25(chunk_fts, 0.0,0.0,0.0,10.0,1.0) AS score
                    FROM chunk_fts JOIN chunks c ON c.chunk_id = chunk_fts.chunk_id
                    WHERE chunk_fts MATCH ?
                    ORDER BY score ASC
                    LIMIT ?
                    """,
                    (expr_or, limit * 3),
                ).fetchall()
                if rows:
                    mode = "fts_or"
            except sqlite3.OperationalError:
                rows = []
    if not rows:
        # Typo tolerance is cheaper than scanning all chunks with LIKE, so
        # try title/alias fuzzy candidates first for short misspellings.
        rows = fuzzy_candidates(con, db, q, limit)
        if rows:
            mode = "fuzzy"
    if not rows:
        mode = "like"
        like_q = q.replace("%", "\\%").replace("_", "\\_")
        rows = con.execute(
            "SELECT chunk_id,item_id,title,chunk_index,text,path,item_type,0.0 AS score FROM chunks WHERE text LIKE ? ESCAPE '\\' LIMIT ?",
            (f"%{like_q}%", limit * 3),
        ).fetchall()

    # dedupe: max 2 chunks per item; keep the exact-hit item as the first row.
    out = []
    per_item = {}
    if exact_match:
        out.append(exact_match)
        per_item[exact_match["item_id"]] = 1
    for r in rows:
        iid = r["item_id"]
        if per_item.get(iid, 0) >= 2:
            continue
        per_item[iid] = per_item.get(iid, 0) + 1
        out.append({
            "chunk_id": r["chunk_id"],
            "item_id": iid,
            "title": r["title"],
            "chunk_index": r["chunk_index"],
            "snippet": make_snippet(r["text"] or "", q),
            "score": r["score"],
            "path": r["path"],
            "item_type": r["item_type"],
            "match_reason": {
                "exact": "exact_id_or_title",
                "fts": "fts_bm25",
                "fts_or": "fts_or_fallback",
                "like": "like_fallback",
                "fuzzy": "fuzzy_title",
            }.get(mode, mode),
            "card_id": card_map.get(iid, ""),
        })
        if len(out) >= limit:
            break
    con.close()
    if not out and exact_match:
        out.append(exact_match)
        mode = "exact"
    result = {"ok": True, "query": q, "mode": mode, "count": len(out), "matches": out}
    _RESULT_CACHE[cache_key] = (time.time(), result)
    _RESULT_CACHE.move_to_end(cache_key)
    while len(_RESULT_CACHE) > _RESULT_CACHE_MAX:
        _RESULT_CACHE.popitem(last=False)
    return result


def search(args) -> int:
    res = search_index(Path(args.db), args.query, args.limit)
    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0 if res.get("ok") else 1


def stats(args) -> int:
    archive_db = Path(args.archive_db).resolve()
    library_db = Path(args.library_db).resolve()
    index_db = Path(args.db).resolve()
    out = {"archive_db": str(archive_db), "library_db": str(library_db), "index_db": str(index_db)}
    if archive_db.exists():
        con = sqlite3.connect(f"file:{archive_db}?mode=ro", uri=True)
        for label, sql in (
            ("items", "SELECT count(*) FROM items"),
            ("sources", "SELECT count(*) FROM sources"),
            ("cases", "SELECT count(*) FROM cases"),
            ("series", "SELECT count(*) FROM series"),
            ("terms", "SELECT count(*) FROM terms"),
            ("item_source_ids", "SELECT count(DISTINCT source_id) FROM items WHERE source_id IS NOT NULL AND source_id != ''"),
            ("source_dats", "SELECT count(DISTINCT source_dat) FROM sources WHERE source_dat IS NOT NULL AND source_dat != ''"),
            ("text_files", "SELECT count(*) FROM items WHERE text_path IS NOT NULL AND text_path != ''"),
            ("fulltext_files", "SELECT count(*) FROM items WHERE fulltext_path IS NOT NULL AND fulltext_path != ''"),
            ("items_without_text", "SELECT count(*) FROM items WHERE (text_path IS NULL OR text_path = '') AND (fulltext_path IS NULL OR fulltext_path = '')"),
        ):
            try:
                out[label] = con.execute(sql).fetchone()[0]
            except sqlite3.Error as e:
                out[label] = f"error: {e}"
        out["sources_item_ids"] = con.execute("SELECT count(DISTINCT item_id) FROM sources").fetchone()[0]
        out["source_dat_matches"] = con.execute(
            "SELECT count(*) FROM items i WHERE i.source_dat IS NOT NULL AND i.source_dat != '' AND EXISTS (SELECT 1 FROM sources s WHERE s.source_dat=i.source_dat)"
        ).fetchone()[0]
        con.close()
    if library_db.exists():
        try:
            con = sqlite3.connect(f"file:{library_db}?mode=ro", uri=True)
            out["library_docs"] = con.execute("SELECT count(*) FROM docs").fetchone()[0]
            out["library_fts_rows"] = con.execute("SELECT count(*) FROM docs_fts").fetchone()[0]
            out["library_entities"] = con.execute("SELECT count(*) FROM entities").fetchone()[0]
            out["library_integrity"] = con.execute("PRAGMA integrity_check").fetchone()[0]
            con.close()
        except sqlite3.Error as e:
            out["library_error"] = str(e)
    if index_db.exists():
        try:
            con = sqlite3.connect(f"file:{index_db}?mode=ro", uri=True)
            out["index_meta"] = {k: json.loads(v) for k, v in con.execute("SELECT key,value FROM meta")}
            out["index_items_meta"] = con.execute("SELECT count(*) FROM items_meta").fetchone()[0]
            out["index_chunks"] = con.execute("SELECT count(*) FROM chunks").fetchone()[0]
            out["index_fts_rows"] = con.execute("SELECT count(*) FROM chunk_fts").fetchone()[0]
            out["index_aliases"] = con.execute("SELECT count(*) FROM aliases").fetchone()[0]
            out["index_cards"] = con.execute("SELECT count(*) FROM cards").fetchone()[0]
            out["index_summaries"] = con.execute("SELECT count(*) FROM summaries").fetchone()[0]
            out["index_integrity"] = con.execute("PRAGMA integrity_check").fetchone()[0]
            con.close()
        except sqlite3.Error as e:
            out["index_error"] = str(e)
    print(json.dumps(out, ensure_ascii=False, indent=2))
    return 0


def main():
    ap = argparse.ArgumentParser(description="PDLM chunk index")
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build")
    b.add_argument("--library", default="<home>/Documents/archives/chatgpt/library")
    b.add_argument("--archive-db", default="<home>/Documents/archives/chatgpt/library/00_档案馆/_data/archive.db")
    b.add_argument("--db", default="<home>/Documents/archives/chatgpt/library/_search/pdlm.sqlite")
    b.add_argument("--limit", type=int, default=0)
    b.set_defaults(func=build)
    s = sub.add_parser("search")
    s.add_argument("query")
    s.add_argument("--db", default="<home>/Documents/archives/chatgpt/library/_search/pdlm.sqlite")
    s.add_argument("--limit", type=int, default=10)
    s.set_defaults(func=search)
    st = sub.add_parser("stats")
    st.add_argument("--library", default="<home>/Documents/archives/chatgpt/library")
    st.add_argument("--archive-db", default="<home>/Documents/archives/chatgpt/library/00_档案馆/_data/archive.db")
    st.add_argument("--library-db", default="<home>/Documents/archives/chatgpt/library/_search/library.sqlite")
    st.add_argument("--db", default="<home>/Documents/archives/chatgpt/library/_search/pdlm.sqlite")
    st.set_defaults(func=stats)
    args = ap.parse_args()
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
