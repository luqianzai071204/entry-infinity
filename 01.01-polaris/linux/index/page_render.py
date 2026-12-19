#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""page_render.py —— 把某本书的第 N 页导出成 PNG，直接看。

为什么需要：OCR 只能告诉你"这段字在第几页"，但设定集里真正要抄的是版式、配色、
UI 的排布——那些没有文字，得用眼睛看。有了这个，检索到页码之后一步就能看图。

用法：
  python page_render.py --only "Vol.2" --page 104
  python page_render.py --only "Vol.2" --pages 100-110 --dpi 110
  python page_render.py --only "Vol.2" --page 104 --out D:\\tmp\\v2p104.png
默认输出到 20_WORK\\23_草稿\\看页\\<书名>_p<N>.png，并按长边 2200 px 缩放（够看清，别太大）。
"""
import sys
from pathlib import Path

import pymupdf

from paths import LIB as ROOT
OUT = ROOT / "20_WORK" / "23_草稿" / "看页"


def find_books(only):
    hits = []
    for p in (ROOT / "10_SOURCE").rglob("*.pdf"):
        if only.lower() in str(p).lower() or only in p.name:
            hits.append(p)
    return hits


def render(pdf, page, out=None, long_side=2200):
    doc = pymupdf.open(pdf)
    if page < 1 or page > doc.page_count:
        print(f"  跳过：{pdf.name} 只有 {doc.page_count} 页")
        return None
    pg = doc[page - 1]
    rect = pg.rect
    scale = long_side / max(rect.width, rect.height)
    pix = pg.get_pixmap(matrix=pymupdf.Matrix(scale, scale))
    if out is None:
        OUT.mkdir(parents=True, exist_ok=True)
        out = OUT / f"{pdf.stem[:40]}_p{page}.png"
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    pix.save(out)
    print(f"  {pdf.name} p{page} -> {out}  ({pix.width}x{pix.height})")
    return out


def main():
    args = sys.argv[1:]
    only = args[args.index("--only") + 1] if "--only" in args else None
    page = int(args[args.index("--page") + 1]) if "--page" in args else None
    rng = args[args.index("--pages") + 1] if "--pages" in args else None
    out = args[args.index("--out") + 1] if "--out" in args else None
    if not only or (not page and not rng):
        print(__doc__)
        return
    books = find_books(only)
    if not books:
        print("没找到匹配的书")
        return
    if len(books) > 1:
        print("匹配到多本，取第一本；需要精确请给更长的 --only：")
        for b in books[:6]:
            print("   ", b.name)
    if page:
        render(books[0], page, out)
    else:
        a, b = rng.split("-")
        for p in range(int(a), int(b) + 1):
            render(books[0], p)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    main()