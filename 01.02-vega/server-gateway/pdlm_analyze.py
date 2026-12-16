#!/usr/bin/env python3
"""PDLM rule-based document recognizer (P3-2).

Reads formal archive items, writes derived analysis JSON only.  It never writes
the formal tree and never stores raw PII values; PII values are represented as
masked tokens.  Optional LLM enrichment is deliberately not part of this file:
the deterministic layer must remain usable when the API is unavailable.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sqlite3
import sys
import unicodedata
from collections import Counter
from pathlib import Path

LIB = Path("<home>/Documents/archives/chatgpt/library")
DB = LIB / "00_档案馆" / "_data" / "archive.db"
OUT = LIB / "_derived" / "analysis"

CJK = re.compile(r"[\u3400-\u9fff]")
LATIN = re.compile(r"[A-Za-z]")
PII = [
    ("email", re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")),
    ("id", re.compile(r"(?<![0-9A-Za-z])\d{17}[\dXx](?![0-9A-Za-z])")),
    ("bank", re.compile(r"(?<![0-9A-Za-z])\d{16,19}(?![0-9A-Za-z])")),
    ("phone", re.compile(r"(?<![0-9A-Za-z])(?:\+?86[- ]?)?1[3-9]\d{9}(?![0-9A-Za-z])")),
]
DATE = re.compile(r"(?:19|20)\d{2}[-/年]\d{1,2}[-/月]\d{1,2}日?")
MONEY = re.compile(r"(?:[¥￥]\s?\d+(?:\.\d+)?|\d+(?:\.\d+)?\s?元)")
CODE = re.compile(r"\b(?:ATT|ARC|C|DEV|PH|S|A)-?\d{1,6}\b", re.I)
URL = re.compile(r"https?://[^\s)>\]]+")
PRIVATE_MARKERS = ("40_财务", "50_自我与心理", "80_人际关系", "cards_private", "_private")


def luhn_valid(s: str) -> bool:
    if not s.isdigit() or not (16 <= len(s) <= 19):
        return False
    total = 0
    for i, ch in enumerate(reversed(s)):
        n = int(ch)
        if i % 2 == 1:
            n *= 2
            if n > 9:
                n -= 9
        total += n
    return total % 10 == 0


def cn_id_valid(s: str) -> bool:
    if len(s) != 18 or not s[:17].isdigit() or s[17] not in "0123456789Xx":
        return False
    weights = (7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2)
    check = "10X98765432"
    total = sum(int(s[i]) * weights[i] for i in range(17))
    return check[total % 11] == s[17].upper()


def norm(s: str) -> str:
    return unicodedata.normalize("NFKC", s or "").lower()


def resolve(rel: str) -> Path | None:
    if not rel:
        return None
    p = Path(rel)
    candidates = [p] if p.is_absolute() else [LIB / "00_档案馆" / p, LIB / p]
    for c in candidates:
        try:
            c = c.resolve()
            c.relative_to(LIB)
        except Exception:
            continue
        if c.is_file():
            return c
    return None


def read_text(row: sqlite3.Row) -> str:
    p = resolve(row["fulltext_path"] or row["text_path"] or "")
    if not p:
        return ""
    try:
        return p.read_text(encoding="utf-8", errors="replace")[:500000]
    except OSError:
        return ""


def language(text: str) -> str:
    cjk = len(CJK.findall(text))
    latin = len(LATIN.findall(text))
    if cjk == 0 and latin == 0:
        return "unknown"
    if cjk >= latin * 1.8:
        return "zh"
    if latin >= cjk * 3:
        return "en"
    return "mixed"


def fmt(row: sqlite3.Row) -> str:
    for value in (row["text_path"], row["fulltext_path"], row["title"]):
        if not value:
            continue
        name = str(value).lower()
        for ext in (".pdf", ".docx", ".doc", ".md", ".txt", ".csv", ".xlsx", ".jpg", ".jpeg", ".png", ".mp4", ".ncm", ".dat", ".zip"):
            if name.endswith(ext) or ext + "." in name:
                return ext.lstrip(".")
    return row["item_type"] or "unknown"


def doc_type(row: sqlite3.Row, text: str) -> str:
    t = str(row["item_type"] or "")
    if t == "conversation":
        return "conversation"
    if t in ("archive_doc", "book", "package", "metadata"):
        return t
    head = (text[:2000] + " " + (row["title"] or ""))
    rules = [
        ("official", ("方案", "通知", "公告", "办法", "规定", "批复", "函")),
        ("finance", ("账单", "发票", "支付", "交易明细", "报销", "余额")),
        ("academic", ("论文", "课程", "考试", "成绩", "学分", "专业")),
        ("guide", ("教程", "说明", "指南", "步骤", "安装")),
        ("media", ("视频", "音频", "图片", "封面")),
        ("chat", ("对话", "聊天", "用户", "助手")),
    ]
    for label, words in rules:
        if any(w in head for w in words):
            return label
    return "document" if t == "attachment" else (t or "unknown")


def extract_entities(text: str, known_terms: list[str]) -> tuple[list[dict], dict]:
    entities = []
    pii_counts = Counter()
    for label, pat in PII:
        for m in pat.finditer(text):
            v = m.group(0)
            if label == "id" and not cn_id_valid(v):
                continue
            if label == "bank" and not luhn_valid(v):
                continue
            if label == "phone":
                around = text[max(0, m.start() - 24):m.end() + 16]
                if not v.startswith("+86") and not any(k in around for k in ("手机", "电话", "联系方式", "phone", "tel", "86-")):
                    continue
            pii_counts[label] += 1
            entities.append({"type": label, "value": f"[{label}]", "confidence": 0.99})
    for m in DATE.finditer(text):
        entities.append({"type": "date", "value": m.group(0), "confidence": 0.9})
    for m in MONEY.finditer(text):
        entities.append({"type": "money", "value": m.group(0)[:40], "confidence": 0.85})
    for m in CODE.finditer(text):
        entities.append({"type": "code", "value": m.group(0), "confidence": 0.8})
    for m in URL.finditer(text):
        entities.append({"type": "url", "value": m.group(0)[:120], "confidence": 0.9})
    # Known archive terms are high-precision, low-recall; cap to avoid noise.
    seen = {e["value"] for e in entities if e["type"] == "code"}
    for term in known_terms:
        if len(term) < 2 or term in seen:
            continue
        if term in text:
            entities.append({"type": "term", "value": term[:80], "confidence": 0.75})
            seen.add(term)
            if len(entities) >= 80:
                break
    return entities, dict(pii_counts)


def sensitivity(row: sqlite3.Row, pii_counts: dict) -> str:
    path = " ".join(str(row[k] or "") for k in ("text_path", "fulltext_path", "analysis_path"))
    if any(m in path for m in PRIVATE_MARKERS):
        return "private"
    if pii_counts:
        return "pii"
    return "internal"


def analyze_one(row: sqlite3.Row, known_terms: list[str], seen_hashes: dict) -> dict:
    text = read_text(row)
    digest = "sha256:" + hashlib.sha256(norm(text).encode("utf-8")).hexdigest() if text else ""
    duplicate_of = seen_hashes.get(digest) if digest else None
    if digest and not duplicate_of:
        seen_hashes[digest] = row["item_id"]
    entities, pii = extract_entities(text, known_terms)
    conf = 0.86 if text else 0.55
    if not text:
        conf = 0.4
    return {
        "item_id": row["item_id"],
        "title": row["title"] or "",
        "item_type": row["item_type"] or "",
        "format": fmt(row),
        "doc_type": doc_type(row, text),
        "language": language(text),
        "entities": entities[:80],
        "pii": {"counts": pii, "types": sorted(pii.keys())},
        "sensitivity": sensitivity(row, pii),
        "duplicate_of": duplicate_of,
        "source_hash": digest,
        "source_path": row["fulltext_path"] or row["text_path"] or "",
        "text_chars": len(text),
        "confidence": conf,
        "method": "rules/1.0",
        "review_required": bool(pii) or not text or conf < 0.6,
    }


def load_terms(con: sqlite3.Connection) -> list[str]:
    try:
        rows = con.execute("SELECT term FROM terms WHERE length(term) >= 2 ORDER BY weight DESC").fetchall()
    except sqlite3.Error:
        return []
    return [str(r[0]) for r in rows if r[0]][:5000]


def main() -> int:
    ap = argparse.ArgumentParser(description="PDLM document recognizer")
    ap.add_argument("--limit", type=int, default=30)
    ap.add_argument("--offset", type=int, default=0)
    ap.add_argument("--ids", default="")
    ap.add_argument("--random", action="store_true")
    ap.add_argument("--out", default=str(OUT))
    args = ap.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    terms = load_terms(con)
    if args.ids:
        ids = [x.strip() for x in args.ids.split(",") if x.strip()]
        rows = con.execute(
            "SELECT * FROM items WHERE item_id IN (%s) ORDER BY item_id" % ",".join("?" * len(ids)),
            ids,
        ).fetchall()
    else:
        order = "RANDOM()" if args.random else "item_id"
        rows = con.execute(
            "SELECT * FROM items ORDER BY %s LIMIT ? OFFSET ?" % order,
            (max(1, min(args.limit, 200)), max(0, args.offset)),
        ).fetchall()
    seen_hashes: dict[str, str] = {}
    records = []
    for row in rows:
        rec = analyze_one(row, terms, seen_hashes)
        path = out / (row["item_id"] + ".json")
        path.write_text(json.dumps(rec, ensure_ascii=False, indent=2), encoding="utf-8")
        records.append({**rec, "analysis_path": str(path)})
    summary = {
        "ok": True,
        "count": len(records),
        "unknown_text": sum(1 for r in records if r["text_chars"] == 0),
        "pii_items": sum(1 for r in records if r["pii"]["counts"]),
        "private_items": sum(1 for r in records if r["sensitivity"] == "private"),
        "duplicate_items": sum(1 for r in records if r["duplicate_of"]),
        "review_required": sum(1 for r in records if r["review_required"]),
        "by_type": dict(Counter(r["doc_type"] for r in records)),
        "by_language": dict(Counter(r["language"] for r in records)),
        "out": str(out),
    }
    (out / "manifest.json").write_text(json.dumps({"summary": summary, "records": records}, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    con.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
