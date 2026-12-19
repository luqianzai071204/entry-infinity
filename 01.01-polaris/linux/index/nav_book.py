#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""画集章节定位：书页 → PDF 页，必要时直接导出该页 PNG。

用法（都在库根执行，解释器用 C:\\Apps\\python313\\python.exe）：
  python 00_ATLAS\\index\\nav_book.py --list
  python 00_ATLAS\\index\\nav_book.py --book "Blue Archive Artbook 3"
  python 00_ATLAS\\index\\nav_book.py --book ba-v3 --section PVCUT
  python 00_ATLAS\\index\\nav_book.py --book ak-v4 --section UI设计 --render
  python 00_ATLAS\\index\\nav_book.py --book ba-v2 --page 164

规则来源：00_ATLAS\\index\\artbooks.json（人读版在 30_OUTPUT\\31_交付\\资料导航\\）。
"""
import argparse
import json
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import paths as _P  # noqa: E402

MAP = _P.IDX / "artbooks.json"     # 画册地图账在 00_ATLAS/index
PY = Path(sys.executable)


def load():
    return json.loads(MAP.read_text(encoding="utf-8"))


def pick(books, key_or_match):
    k = (key_or_match or "").strip().lower()
    for b in books:
        if b["key"].lower() == k:
            return b
    cands = [b for b in books if k and (k in b["title"].lower() or k in b["match"].lower())]
    if len(cands) == 1:
        return cands[0]
    if len(cands) > 1:
        print("匹配到多本，请用 --book 精确指定 key：" + "、".join(b["key"] for b in cands))
        return None
    print("没找到这本书：" + key_or_match)
    return None


def to_pdf(book, book_page):
    """书页 → PDF 页。返回 (页码, 说明)。"""
    off = book["offset"]
    if off["type"] == "formula":
        p = int(round(book_page * off["k"] + off["b"]))
        return p, off["desc"]
    seg = None
    for s in off["segments"]:
        if book_page >= s["from_book"]:
            seg = s
    if seg is None:
        seg = off["segments"][0]
    p = int(round(book_page * seg["k"] + seg["b"]))
    note = "PDF = 书页 %+d（书页 ≥ %d 段）" % (seg["b"], seg["from_book"])
    if off.get("note"):
        note += "｜" + off["note"]
    return p, note


def sec_pdf(book, sec):
    """章节页：优先用文档里的实测 pdf，否则按偏移算。"""
    if sec.get("pdf"):
        return int(sec["pdf"]), "实测"
    return to_pdf(book, sec["book"])


def render(match, page):
    cmd = [str(PY), str(BASE / "page_render.py"), "--only", match, "--page", str(page)]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=120)
    except subprocess.TimeoutExpired:
        print('页面渲染超时（120s）')
        return
    out = (r.stdout or "").strip().splitlines()
    print(out[-1] if out else (r.stderr or "")[:300])


def main():
    ap = argparse.ArgumentParser(add_help=True)
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--book")
    ap.add_argument("--section")
    ap.add_argument("--page", type=int)
    ap.add_argument("--render", action="store_true")
    args = ap.parse_args()

    data = load()
    books = data["books"]

    if args.list or not args.book:
        for b in books:
            print("%-7s %-46s %3d 页  %s" % (b["key"], b["title"][:44], b["pages"], b["match"]))
            for s in b["sections"]:
                if s.get("present") is False:
                    print("        %-22s 书%s  ✗ 不在文件内" % (s["name"], s["book"]))
                    continue
                if s.get("book") is None:
                    print("        %-22s %s" % (s["name"], s.get("note", "")))
                    continue
                p, _ = sec_pdf(b, s)
                mark = "✓" if s.get("verified") else ""
                print("        %-22s 书%-4s → PDF p%-4s %s" % (s["name"], s["book"], p, mark))
        return

    b = pick(books, args.book)
    if not b:
        sys.exit(1)

    if args.section:
        want = args.section.lower().replace(" ", "").replace("_", "")
        s = next(
            (x for x in b["sections"]
             if want in x["name"].lower().replace(" ", "").replace("_", "")),
            None,
        )
        if not s:
            print("这本书没有这一节。现有：" + "、".join(x["name"] for x in b["sections"]))
            sys.exit(1)
        if s.get("present") is False:
            print("%s：%s（书上 %s）—— 本文件里没有这一节" % (b["title"], s["name"], s["book"]))
            sys.exit(2)
        if s.get("book") is None:
            print("%s：%s" % (b["title"], s.get("note", "")))
            return
        p, note = sec_pdf(b, s)
        print("%s ｜ %s ｜ 书 %s → PDF p%d（%s）" % (b["title"], s["name"], s["book"], p, note))
        if args.render:
            render(b["match"], p)
        return

    if args.page:
        p, note = to_pdf(b, args.page)
        print("%s ｜ 书 %s → PDF p%d（%s）" % (b["title"], args.page, p, note))
        if args.render:
            render(b["match"], p)
        return

    print("%s（%d 页）" % (b["title"], b["pages"]))
    for s in b["sections"]:
        if s.get("book") is None or s.get("present") is False:
            print("  %-22s %s" % (s["name"], s.get("note", "不在文件内")))
            continue
        p, _ = sec_pdf(b, s)
        print("  %-22s 书%-4s → PDF p%-4s %s" % (s["name"], s["book"], p, "✓" if s.get("verified") else ""))


if __name__ == "__main__":
    main()