#!/usr/bin/env python3
"""PDLM summarizer (P3-3).

Only summaries with explicit source_chunks are accepted.  The DeepSeek path is
optional; the extractive path is always available so the archive does not
depend on one API being up.  Outputs go to `_derived/summary`, never the formal
tree.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
import sys
import urllib.request
from pathlib import Path

LIB = Path("<home>/Documents/archives/chatgpt/library")
DB = LIB / "00_档案馆" / "_data" / "archive.db"
INDEX = LIB / "_search" / "pdlm.sqlite"
OUT = LIB / "_derived" / "summary"


def get_chunks(item_id: str, limit: int = 4) -> list[dict]:
    if not INDEX.exists():
        return []
    con = sqlite3.connect(f"file:{INDEX}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    rows = con.execute(
        "SELECT chunk_id,item_id,title,chunk_index,text,path FROM chunks WHERE item_id=? ORDER BY chunk_index LIMIT ?",
        (item_id, limit),
    ).fetchall()
    con.close()
    return [dict(r) for r in rows]


def extractive(chunks: list[dict]) -> dict:
    text = "\n".join(c["text"] for c in chunks)
    sentences = [s.strip() for s in re.split(r"[。！？\n]+", text) if len(s.strip()) >= 20]
    points = sentences[:5]
    tags = []
    for term in ("服务器", "记忆", "财务", "学业", "转专业", "DSH", "索引", "图书馆", "备份", "OCR"):
        if term in text:
            tags.append(term)
    return {
        "one_sentence": (points[0][:120] if points else "该条目缺少可摘要正文"),
        "points": [p[:160] for p in points[:5]],
        "tags": tags[:10],
        "source_chunks": [f"{c['item_id']}:{c['chunk_index']}" for c in chunks[:4]],
        "confidence": 0.35 if not points else 0.55,
        "method": "extractive",
        "review_required": True,
    }


def deepseek(chunks: list[dict], model: str) -> dict:
    key = os.environ.get("DEEPSEEK_API_KEY") or os.environ.get("EI_DEEPSEEK_API_KEY") or ""
    if not key:
        raise RuntimeError("no_deepseek_key")
    payload = "\n\n".join(
        f"[{c['item_id']}:{c['chunk_index']}]\n{c['text'][:1800]}"
        for c in chunks
    )
    prompt = (
        "你是私人档案摘要器。只能依据下面片段，不得补充片段外事实。"
        "输出严格 JSON：{one_sentence:string, points:string[], tags:string[], "
        "source_chunks:string[], confidence:number, review_required:boolean}。"
        "source_chunks 只能使用给出的形如 ITEM:CHUNK 的编号；每条要点都必须能由片段支持。"
        "片段：\n" + payload
    )
    body = {
        "model": model,
        "messages": [
            {"role": "system", "content": "只输出 JSON，不要 markdown。"},
            {"role": "user", "content": prompt},
        ],
        "temperature": 0.2,
        "max_tokens": 1200,
    }
    req = urllib.request.Request(
        "https://api.deepseek.com/chat/completions",
        data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=90) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    msg = data["choices"][0]["message"]
    content = (msg.get("content") or "").strip()
    if not content:
        raise RuntimeError("empty_content")
    if content.startswith("```"):
        content = re.sub(r"^```(?:json)?\s*", "", content)
        content = re.sub(r"\s*```$", "", content)
    try:
        obj = json.loads(content)
    except json.JSONDecodeError:
        m = re.search(r"\{.*\}", content, re.S)
        if not m:
            raise
        obj = json.loads(m.group(0))
    valid = {f"{c['item_id']}:{c['chunk_index']}" for c in chunks}
    sources = [s for s in obj.get("source_chunks", []) if s in valid]
    bad_source = len(obj.get("source_chunks", [])) != len(sources)
    return {
        "one_sentence": str(obj.get("one_sentence", ""))[:300],
        "points": [str(x)[:300] for x in obj.get("points", [])][:5],
        "tags": [str(x)[:40] for x in obj.get("tags", [])][:10],
        "source_chunks": sources,
        "confidence": max(0.0, min(float(obj.get("confidence", 0.5)), 1.0)),
        "method": "deepseek",
        "review_required": bool(obj.get("review_required", True) or bad_source or not sources),
        "invalid_source_chunks": bad_source,
    }


def get_items(limit: int, ids: str) -> list[dict]:
    con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    if ids:
        wanted = [x.strip() for x in ids.split(",") if x.strip()]
        rows = con.execute(
            "SELECT item_id,title,item_type,text_path,fulltext_path FROM items WHERE item_id IN (%s)" % ",".join("?" * len(wanted)),
            wanted,
        ).fetchall()
    else:
        rows = con.execute(
            "SELECT item_id,title,item_type,text_path,fulltext_path FROM items WHERE text_path IS NOT NULL AND text_path != '' ORDER BY item_id LIMIT ?",
            (max(1, min(limit, 50)),),
        ).fetchall()
    con.close()
    return [dict(r) for r in rows]


def main() -> int:
    ap = argparse.ArgumentParser(description="PDLM summarizer")
    ap.add_argument("--limit", type=int, default=5)
    ap.add_argument("--ids", default="")
    ap.add_argument("--out", default=str(OUT))
    ap.add_argument("--model", default=os.environ.get("PDLM_SUMMARY_MODEL", "deepseek-chat"))
    ap.add_argument("--extractive", action="store_true")
    args = ap.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    records = []
    for item in get_items(args.limit, args.ids):
        chunks = get_chunks(item["item_id"], 4)
        if not chunks:
            rec = {"ok": False, "item_id": item["item_id"], "error": "no_chunks"}
        else:
            try:
                if args.extractive:
                    raise RuntimeError("forced_extractive")
                summary = deepseek(chunks, args.model)
            except Exception as e:
                summary = extractive(chunks)
                summary["fallback_reason"] = type(e).__name__ + ": " + str(e)[:180]
            rec = {"ok": True, "item_id": item["item_id"], "title": item["title"], **summary, "chunks_used": [c["chunk_id"] for c in chunks]}
            (out / f"{item['item_id']}.json").write_text(json.dumps(rec, ensure_ascii=False, indent=2), encoding="utf-8")
            md = f"# {item['title']}\n\n{rec['one_sentence']}\n\n" + "\n".join(f"- {p}" for p in rec["points"]) + "\n\n来源：" + ", ".join(rec["source_chunks"])
            (out / f"{item['item_id']}.md").write_text(md, encoding="utf-8")
        records.append(rec)
    manifest = {
        "ok": True,
        "count": len(records),
        "deepseek_count": sum(1 for r in records if r.get("method") == "deepseek"),
        "extractive_count": sum(1 for r in records if r.get("method") == "extractive"),
        "review_required": sum(1 for r in records if r.get("review_required")),
        "out": str(out),
        "records": records,
    }
    (out / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k: v for k, v in manifest.items() if k != "records"}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
