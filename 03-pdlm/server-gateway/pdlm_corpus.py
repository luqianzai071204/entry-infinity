#!/usr/bin/env python3
"""QQ 语料检索适配层（PDLM Gateway 用）。

为什么需要这个文件：文档库页面（PDLM）的检索入口是
/api/pdlm/unified/search -> nginx 重写 -> 127.0.0.1:8100 pdlm_gateway.py，
与 web-entryinfinity 的 /api/search 是两套代码。语料要出现在这个页面上，
只能从 pdlm_gateway 的 unified_search 里接，本模块就是那一块的实现。

只读打开 qq-archive.sqlite，不写任何库。
语料库范围：只取 QQ 新库。PDLM 的「会话补遗」已经是 archive.sqlite 的
archive_docs（4,748 篇），再把 GPT 旧库并进来会重复。

唯一硬过滤：只检索 L1。L2/L3 正文已从 qq_chunks/qq_fts 物理移除，
不存在于本库，只能在端侧用 DEK 解开 qq-sealed.sqlite 才看得到；
云端只保留 qq_sealed_meta 的「存在位图」（有会话、时间、字数，没有正文）。
"""
from __future__ import annotations

import re
import sqlite3
import threading
import time
from datetime import datetime, timedelta, timezone

QQ_DB = "<data-dir>/knowledge/qq/qq-archive.sqlite"
SEALED_DB = "<data-dir>/knowledge/qq/qq-sealed.sqlite"
TZ = timezone(timedelta(hours=8))
TRACK_LABEL = {"A": "我说的", "B": "对方说的"}
ALLOW_LEVEL = "L1"          # 线上可检索的唯一级别
SEALED_LEVELS = ("L2", "L3")

_TOTAL_TTL = 300.0
_TOTAL_CACHE: dict = {}
_TOTAL_LOCK = threading.Lock()


def _day(ms) -> str:
    try:
        n = float(ms)
    except (TypeError, ValueError):
        return ""
    if n <= 0:
        return ""
    return datetime.fromtimestamp(n / 1000, TZ).strftime("%Y-%m-%d")


def _bigrams(text: str) -> list[str]:
    chars = list(text)
    return [chars[i] + chars[i + 1] for i in range(len(chars) - 1)]


def _match_expr(q: str) -> str:
    """qq_fts 的 seg 列是入库时切好的 2-gram，查询也要切成同样的 2-gram 再 AND。

    单字没有 2-gram，返回空串，调用方退回 instr 全表扫描（17,020 片，可接受）。
    """
    grams = _bigrams(q)
    if not grams:
        return ""
    return " AND ".join('"' + g.replace('"', '""') + '"' for g in grams)


def _excerpt(text: str, needle: str, width: int = 240) -> str:
    """qq_fts 的 snippet() 会返回 2-gram 碎片（“耀 夜 A 阿瓦”），所以摘录从原文取。"""
    body = re.sub(r"\s+", " ", text or "").strip()
    if not body:
        return ""
    at = body.find(needle) if needle else -1
    if at < 0:
        return body[:width]
    start = max(0, at - 60)
    piece = body[start:start + width]
    return ("… " if start > 0 else "") + piece + " …"


def _connect(path: str):
    return sqlite3.connect(f"file:{path}?mode=ro", uri=True)


def corpus_count(q: str) -> int:
    """该查询在语料库中的命中片段总数，用于页面上的“全库命中 N 段”。"""
    q = (q or "").strip()
    if not q:
        return 0
    now = time.time()
    with _TOTAL_LOCK:
        hit = _TOTAL_CACHE.get(q)
        if hit and now - hit[0] < _TOTAL_TTL:
            return hit[1]
    total = 0
    try:
        con = _connect(QQ_DB)
        try:
            expr = _match_expr(q)
            if expr:
                total = con.execute(
                    "SELECT count(*) FROM qq_fts WHERE qq_fts MATCH ? AND level = ?",
                    (expr, ALLOW_LEVEL),
                ).fetchone()[0]
            else:
                total = con.execute(
                    "SELECT count(*) FROM qq_chunks WHERE instr(text, ?) > 0 AND level = ?",
                    (q, ALLOW_LEVEL),
                ).fetchone()[0]
        finally:
            con.close()
    except Exception:
        total = 0
    with _TOTAL_LOCK:
        if len(_TOTAL_CACHE) > 512:
            _TOTAL_CACHE.clear()
        _TOTAL_CACHE[q] = (now, total)
    return int(total)


def corpus_matches(q: str, limit: int) -> list[dict]:
    """返回语料命中，字段对齐 pdlm_gateway 里 archive/chat/memory 三路的行结构。"""
    q = (q or "").strip()
    if not q:
        return []
    out: list[dict] = []
    seen: set[str] = set()
    try:
        con = _connect(QQ_DB)
        con.row_factory = sqlite3.Row
        try:
            expr = _match_expr(q)
            if expr:
                rows = con.execute(
                    """
                    SELECT c.id, c.conv_key, c.conv_name, c.track, c.level, c.text, c.ts_start,
                           bm25(qq_fts, 1.0) AS score
                    FROM qq_fts JOIN qq_chunks c ON c.id = qq_fts.chunk_id
                    WHERE qq_fts MATCH ? AND qq_fts.level = ?
                    ORDER BY score ASC
                    LIMIT ?
                    """,
                    (expr, ALLOW_LEVEL, max(1, limit) * 4),
                ).fetchall()
                reason = "qq_fts"
            else:
                rows = con.execute(
                    """
                    SELECT id, conv_key, conv_name, track, level, text, ts_start, 0.0 AS score
                    FROM qq_chunks
                    WHERE instr(text, ?) > 0 AND level = ?
                    ORDER BY length(text) ASC
                    LIMIT ?
                    """,
                    (q, ALLOW_LEVEL, max(1, limit) * 4),
                ).fetchall()
                reason = "qq_instr"
        finally:
            con.close()
    except Exception:
        return []

    sealed_cache: dict[str, int] = {}
    for r in rows:
        day = _day(r["ts_start"])
        conv = r["conv_name"] or ""
        ck = r["conv_key"] or ""
        track = r["track"] or ""
        key = f"{conv}|{day}|{track}"
        if key in seen:          # 同一会话同一天只留最靠前的一片
            continue
        seen.add(key)
        if ck and ck not in sealed_cache:
            sealed_cache[ck] = sealed_in_conv(ck)
        out.append({
            "kind": "corpus",
            "id": "qq:" + str(r["id"]),
            "chunk_id": str(r["id"]),
            "conv_key": ck,
            "title": f"{conv or '会话'} · {day}"[:160],
            "excerpt": _excerpt(r["text"], q)[:260],
            "meta": TRACK_LABEL.get(track) or track or "语料",
            "path": conv,
            "score": r["score"],
            "date": day,
            "reason": reason,
            "hits": 1,
            "track": track,
            "level": r["level"] or "",
            "sealed_in_conv": sealed_cache.get(ck, 0),
        })
    return out[:max(1, limit)]


_SEALED_TOTAL: dict = {"t": 0.0, "n": 0}


def sealed_stats() -> dict:
    """封存池总量（不含正文），供页面显示“另有 N 片封存内容，解锁可见”。"""
    now = time.time()
    if now - _SEALED_TOTAL["t"] < 300 and _SEALED_TOTAL["n"]:
        return {"chunks": _SEALED_TOTAL["n"], "levels": list(SEALED_LEVELS)}
    n = 0
    try:
        con = _connect(QQ_DB)
        try:
            n = con.execute("SELECT count(*) FROM qq_sealed_meta").fetchone()[0]
        finally:
            con.close()
    except Exception:
        n = 0
    _SEALED_TOTAL.update(t=now, n=int(n))
    return {"chunks": int(n), "levels": list(SEALED_LEVELS)}


def sealed_in_conv(conv_key: str) -> int:
    """某个会话里有多少片被封存（只有数量，没有内容）。"""
    if not conv_key:
        return 0
    try:
        con = _connect(QQ_DB)
        try:
            return int(con.execute(
                "SELECT count(*) FROM qq_sealed_meta WHERE conv_key = ?", (conv_key,)
            ).fetchone()[0])
        finally:
            con.close()
    except Exception:
        return 0


def sealed_presence(conv: str = "", level: str = "", day_from: str = "", day_to: str = "", limit: int = 50) -> dict:
    """存在位图查询：只回“哪段对话、哪天、多长、什么级别”，永不回正文。

    这是分层后的替代能力：不能按内容搜封存区（那等于没封），
    但可以按会话 / 时间 / 级别问“这里有没有东西”，再决定要不要在端侧解锁。
    """
    where, args = [], []
    if conv:
        where.append("(conv_key = ? OR conv_name = ?)")
        args += [conv, conv]
    if level in SEALED_LEVELS:
        where.append("level = ?")
        args.append(level)
    if day_from:
        where.append("ts_start >= ?")
        args.append(int(datetime.strptime(day_from, "%Y-%m-%d").replace(tzinfo=TZ).timestamp() * 1000))
    if day_to:
        where.append("ts_start <= ?")
        args.append(int((datetime.strptime(day_to, "%Y-%m-%d").replace(tzinfo=TZ)
                         + timedelta(days=1)).timestamp() * 1000))
    sql_where = ("WHERE " + " AND ".join(where)) if where else ""
    try:
        con = _connect(QQ_DB)
        con.row_factory = sqlite3.Row
        try:
            total = con.execute(f"SELECT count(*) FROM qq_sealed_meta {sql_where}", args).fetchone()[0]
            rows = con.execute(
                f"SELECT chunk_id, conv_key, conv_name, track, ordinal, ts_start, ts_end,"
                f"       chars, level FROM qq_sealed_meta {sql_where} ORDER BY ts_start DESC LIMIT ?",
                args + [max(1, min(int(limit), 200))],
            ).fetchall()
        finally:
            con.close()
    except Exception as e:
        return {"ok": False, "error": "presence_failed", "detail": str(e)[:120]}

    groups: dict = {}
    items = []
    for r in rows:
        d = dict(r)
        d["date"] = _day(d.get("ts_start"))
        d["sealed"] = True
        items.append(d)
        groups[d.get("level") or "?"] = groups.get(d.get("level") or "?", 0) + 1
    return {
        "ok": True,
        "total": int(total),
        "returned": len(items),
        "by_level": groups,
        "note": "只有存在性元数据；正文需端侧用 DEK 解锁",
        "items": items,
    }


def sealed_blob(chunk_id: str) -> dict:
    """取一片密文。服务器只转发密文，解不开。"""
    if not chunk_id or len(chunk_id) > 160:
        return {"ok": False, "error": "bad_chunk_id"}
    try:
        con = sqlite3.connect(f"file:{SEALED_DB}?mode=ro", uri=True)
        con.row_factory = sqlite3.Row
        try:
            r = con.execute(
                "SELECT chunk_id, conv_key, conv_name, track, ordinal, ts_start, ts_end, level,"
                " chars, nonce, ct, kid, alg FROM sealed WHERE chunk_id = ?", (chunk_id,)
            ).fetchone()
        finally:
            con.close()
    except Exception as e:
        return {"ok": False, "error": "sealed_db_unavailable", "detail": str(e)[:120]}
    if not r:
        return {"ok": False, "error": "not_found"}
    import base64
    return {
        "ok": True,
        "chunk_id": r["chunk_id"],
        "conv_key": r["conv_key"],
        "conv_name": r["conv_name"],
        "track": r["track"],
        "ordinal": r["ordinal"],
        "ts_start": r["ts_start"],
        "ts_end": r["ts_end"],
        "level": r["level"],
        "chars": r["chars"],
        "kid": r["kid"],
        "alg": r["alg"],
        "nonce": base64.b64encode(r["nonce"]).decode(),
        "ct": base64.b64encode(r["ct"]).decode(),
        "aad": r["chunk_id"],
    }
