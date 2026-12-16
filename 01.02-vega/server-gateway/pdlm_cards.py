#!/usr/bin/env python3
"""PDLM P4: build memory cards from formal library items.

Cards are derived artifacts.  They never modify the formal tree and never
contain raw file bodies.  Every card points back to an item_id and a canonical
path, so a wrong or stale card can be rebuilt from the library.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import random
import re
import sqlite3
from pathlib import Path

LIB = Path("<home>/Documents/archives/chatgpt/library")
DB = LIB / "_search" / "pdlm.sqlite"
OUT = LIB / "_derived" / "cards"
SUMMARY = LIB / "_derived" / "summary"
ANALYSIS = LIB / "_derived" / "analysis"


def clean(s: str, n: int = 400) -> str:
    s = re.sub(r"\s+", " ", (s or "")).strip()
    return s[:n]


def stable_id(item_id: str) -> str:
    return "MC-" + hashlib.sha1(item_id.encode("utf-8")).hexdigest()[:12]


def split_tags(s: str) -> list[str]:
    return [x for x in re.split(r"[\s,;|]+", s or "") if x][:12]


def load_json(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {}


def rfc3339(s: str) -> str:
    s = (s or "").strip()
    if not s:
        return ""
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", s):
        return s + "T00:00:00Z"
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}", s):
        return s + "Z"
    return s.replace("+0800", "+08:00")


def build_card(con: sqlite3.Connection, row: sqlite3.Row, summary: dict, analysis: dict) -> dict:
    item_id = str(row["item_id"])
    title = clean(row["title"], 160)
    first = con.execute(
        "SELECT text FROM chunks WHERE item_id=? ORDER BY chunk_id LIMIT 1", (item_id,)
    ).fetchone()
    body = clean(first["text"] if first else title, 500)
    abstract = clean(summary.get("one_sentence") or body, 320)
    tags = summary.get("tags") or split_tags(row["tags"] or "")
    tags = [clean(t, 40) for t in tags if clean(t, 40)][:12]
    ents = []
    for e in (analysis.get("entities") or [])[:12]:
        v = clean(e.get("value", ""), 60)
        if v and v not in ents:
            ents.append(v)
    if not ents:
        ents = tags[:6]
    src_hash = "sha256:" + hashlib.sha256(body.encode("utf-8")).hexdigest()
    return {
        "card_id": stable_id(item_id),
        "item_id": item_id,
        "title": title,
        "abstract": abstract,
        "tags": tags,
        "entities": ents,
        "event_date": str(row["created"] or "")[:10],
        "canonical_path": row["text_path"] or "",
        "summary_path": f"_derived/summary/{item_id}.md" if (SUMMARY / f"{item_id}.json").is_file() else "",
        "source_hash": src_hash,
        "valid_from": str(row["created"] or "")[:19],
        "invalid_at": "",
        "confidence": 0.9 if summary else 0.75,
        "review_status": "legacy",
        "formal": True,
        "item_type": row["item_type"] or "",
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--sample", type=int, default=0)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--out", default=str(OUT))
    ap.add_argument("--mnemon-draft", default="")
    ap.add_argument("--mnemon-limit", type=int, default=20)
    args = ap.parse_args()

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    rows = con.execute(
        "SELECT item_id,item_type,title,tags,status,text_path,created FROM items_meta ORDER BY item_id"
    ).fetchall()
    if args.sample:
        rows = random.Random(args.seed).sample(list(rows), min(args.sample, len(rows)))
    if args.limit:
        rows = rows[: args.limit]

    cards = []
    for row in rows:
        item_id = str(row["item_id"])
        summary = load_json(SUMMARY / f"{item_id}.json")
        analysis = load_json(ANALYSIS / f"{item_id}.json")
        cards.append(build_card(con, row, summary, analysis))
    con.close()

    jsonl = out / "cards.jsonl"
    with jsonl.open("w", encoding="utf-8") as f:
        for c in cards:
            f.write(json.dumps(c, ensure_ascii=False) + "\n")
    manifest = {
        "ok": True,
        "count": len(cards),
        "with_summary": sum(1 for c in cards if c["summary_path"]),
        "out": str(out),
        "cards_sha256": hashlib.sha256(jsonl.read_bytes()).hexdigest(),
        "limits": {"sample": args.sample, "limit": args.limit, "seed": args.seed},
    }
    (out / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(manifest, ensure_ascii=False, indent=2))

    if args.mnemon_draft:
        # Mnemon import draft, schema_version 1.  This is only a draft file;
        # actual import is done separately under the dsh account.
        selected = sorted(cards, key=lambda c: (c["summary_path"] == "", c["item_id"]))
        selected = selected[: args.mnemon_limit]
        insights = []
        for c in selected:
            content = f"{c['title']}：{c['abstract']}"
            item = {
                "content": content[:1000],
                "category": "fact" if c["item_type"] in ("archive_doc", "book", "official") else "context",
                "importance": 4 if c["summary_path"] else 3,
                "tags": c["tags"][:8],
                "entities": c["entities"][:8],
            }
            created = rfc3339(c.get("valid_from", ""))
            if created:
                item["created_at"] = created
            insights.append(item)
        draft = {
            "schema_version": "1",
            "source": "pdlm-library",
            "insights": insights,
            "edges": [],
        }
        Path(args.mnemon_draft).write_text(json.dumps(draft, ensure_ascii=False, indent=2), encoding="utf-8")
        print(json.dumps({"mnemon_draft": args.mnemon_draft, "insights": len(insights)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
