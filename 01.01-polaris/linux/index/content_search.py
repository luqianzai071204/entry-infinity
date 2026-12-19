#!/usr/bin/env python
# -*- coding: utf-8 -*-
r"""
content_search.py —— 在书的正文里找字，并把出处（书 + 页）带回来。

和 nav.py 的分工：
  nav.py 找文件（"哪份文档说过这个"）
  content_search.py 找内容（"这句话在第几页"）——所以它读的是 content\text\*.gz

用法：
  python content_search.py "宗教大法官"
  python content_search.py "边角料" --top 5 --quote
  python content_search.py "苏联" --theme 俄苏·东欧
  python content_search.py --stat
  python content_search.py "人祭" --context 120
"""
import sys, os, json, gzip, re, math
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import paths as _P  # noqa: E402

BASE = _P.IDX / "content"      # 账在 00_ATLAS/index/content
META = BASE / "meta.jsonl"


def load_meta():
    if not META.exists():
        print("还没有内容索引，先跑 content_build.py")
        sys.exit(2)
    out = []
    for line in META.read_text(encoding="utf-8").splitlines():
        try:
            out.append(json.loads(line))
        except Exception:
            pass
    return out


def read_text(rec):
    """优先读原生文字层；没有的话读 OCR 出来的那份（可能只覆盖前若干页）。"""
    for key in ("text_file", "ocr_file"):
        tf = rec.get(key)
        if not tf:
            continue
        p = BASE / tf
        if not p.exists():
            continue
        try:
            with gzip.open(p, "rt", encoding="utf-8") as f:
                return f.read()
        except Exception:
            continue
    return ""


def grams(s, n=2):
    s = re.sub(r"[^\u4e00-\u9fffA-Za-z]+", " ", s)
    out = set()
    for seg in s.split():
        if re.search(r"[\u4e00-\u9fff]", seg):
            for i in range(len(seg) - n + 1):
                out.add(seg[i:i + n])
        else:
            out.add(seg.lower())
    return out


def page_of(text, pos):
    return text.count("\f", 0, pos) + 1


def main():
    args = [a for a in sys.argv[1:]]
    if not args or args[0] in ("-h", "--help"):
        print(__doc__)
        return
    if args[0] == "--stat":
        meta = load_meta()
        by_theme, chars = {}, 0
        for r in meta:
            chars += r.get("chars") or 0
            for t in r.get("themes") or ["未分类"]:
                by_theme[t] = by_theme.get(t, 0) + 1
        print(f"册数 {len(meta)}｜有正文 {sum(1 for r in meta if r.get('chars'))}｜正文合计 {chars:,} 字")
        print(f"有目录 {sum(1 for r in meta if r.get('toc'))}｜无文字层 {sum(1 for r in meta if r.get('text_layer') is False)}")
        for t, c in sorted(by_theme.items(), key=lambda kv: -kv[1]):
            print(f"  {t:10} {c:4} 本")
        return

    q = args[0]
    top = 8
    quote = "--quote" in args
    ctx = 80
    theme = None
    if "--top" in args:
        top = int(args[args.index("--top") + 1])
    if "--context" in args:
        ctx = int(args[args.index("--context") + 1])
    if "--theme" in args:
        theme = args[args.index("--theme") + 1]

    meta = load_meta()
    if theme:
        meta = [r for r in meta if theme in (r.get("themes") or [])]

    qg = grams(q)
    hits = []
    df = {}
    for r in meta:
        text = read_text(r)
        if not text:
            continue
        idx = text.find(q)
        pages = text.count("\f") + 1 if "\f" in text else 0
        score = 0.0
        occ = []
        if idx >= 0:
            score += 100
            start = 0
            while len(occ) < 5:
                j = text.find(q, start)
                if j < 0:
                    break
                occ.append(j)
                start = j + len(q)
        else:
            for g in qg:
                c = text.count(g)
                if c:
                    df[g] = df.get(g, 0) + 1
                    score += min(c, 30) * 0.5
        if score > 0:
            hits.append((score, r, text, occ, pages))

    # 用文档频率给命中做一点 IDF 修正，避免高频虚词把排序带偏
    n_docs = max(len(meta), 1)
    scored = []
    for score, r, text, occ, pages in hits:
        if q not in text:
            bonus = 0.0
            for g in qg:
                d = df.get(g, 0)
                if d:
                    bonus += math.log(1 + n_docs / d) * text.count(g) * 0.08
            score += bonus
        scored.append((score, r, text, occ, pages))
    scored.sort(key=lambda x: -x[0])

    if not scored:
        print(f"没有找到「{q}」。")
        return

    print(f"「{q}」命中 {len(scored)} 本，列前 {min(top, len(scored))} 本：\n")
    for score, r, text, occ, pages in scored[:top]:
        t = r.get("title") or os.path.basename(r["path"])
        extra = []
        if r.get("author"):
            extra.append(r["author"])
        if pages:
            extra.append(f"{pages} 页")
        elif r.get("pages"):
            extra.append(f"{r['pages']} 页")
        head = f"· {t}" + (f"（{'，'.join(extra)}）" if extra else "")
        print(head)
        print(f"  {r['path']}")
        has_pages = "\f" in text
        if occ:
            for j in occ[:3]:
                mark = f"p{page_of(text, j)}" if has_pages else "—"
                s = re.sub(r"\s+", " ", text[max(0, j - ctx):j + len(q) + ctx]).strip()
                print(f"  {mark}  …{s}…")
        else:
            g0 = next((g for g in qg if text.count(g)), None)
            if g0:
                j = text.find(g0)
                mark = f"p{page_of(text, j)}" if has_pages else "—"
                s = re.sub(r"\s+", " ", text[max(0, j - ctx):j + len(q) + ctx]).strip()
                print(f"  {mark}  近似命中「{g0}」  …{s}…")
        if quote and not occ:
            pass
        print()


if __name__ == "__main__":
    main()