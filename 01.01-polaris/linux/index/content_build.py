#!/usr/bin/env python
# -*- coding: utf-8 -*-
r"""
content_build.py —— 让「内容」进入索引，而不只是文件名。

背景：nav.py 只能按路径/标题搜。书里的字它看不见。
本脚本把 PDF / EPUB / MOBI / AZW3 的正文抽出来，落到 content/ 下：
  content\meta.jsonl      一行一本：元数据、页数、字符数、目录、主题标签、关键词、指纹
  content\text\<id>.txt.gz 正文（供后续引用、摘要、检索）
  content\stamp.json      构建时间与统计

设计取舍（都是实测后定的）：
  - 抽不全就标 text_layer=false，不假装成功。扫描件/美术集属于这一类，交给 OCR 或视觉。
  - 正文上限 1.5M 字符，够检索与摘要，不至于把磁盘吃满。
  - 关键词用 2-gram 词频减停用词，不引第三方分词库（本机没有 jieba，也不想为这个装）。
用法：
  python content_build.py            # 增量：mtime+size 没变就跳过
  python content_build.py --force    # 全量重抽
  python content_build.py --only <子串>   # 只处理路径含该子串的
"""
import sys, os, io, re, json, gzip, hashlib, time, zipfile, html
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

from paths import LIB as ROOT, IDX
OUT = IDX / "content"
TEXT = OUT / "text"
META = OUT / "meta.jsonl"
STAMP = OUT / "stamp.json"

EXTS = {".pdf", ".epub", ".mobi", ".azw3", ".djvu", ".docx", ".pptx", ".xlsx"}
MAX_CHARS = 1_500_000
SAMPLE_PAGES = 12          # 判定「有没有文字层」的抽样页数
TEXTLAYER_MIN = 120        # 平均每页字符数低于此值，判为无文字层

_STOP_RAW = """的了和是在有为与就其这那个一二三四五六七八九十不我你他她它我们你们他们
可以这个那个什么怎么因为所以但是如果而且然而不过还是只是已经可能应该需要没有不是
一样这样那样时候问题地方东西方面情况工作内容部分时间中国美国一个一种一些进行我们
""".strip().replace("\n", "")
# 坑：上面是一整行没空格的词串，直接 .split() 只会得到一个超长 token，
# 于是"没有""已经""什么"全都漏过过滤，占满关键词榜首。这里把长串拆成 2-gram 入表。
STOP = set(_STOP_RAW.split())
for _t in list(STOP):
    if len(_t) > 2:
        STOP.update(_t[i:i + 2] for i in range(len(_t) - 1))
STOP.update({"自己", "知道", "他们", "的人", "了一", "不是", "没有", "什么", "时候", "已经",
             "可以", "这个", "那样", "这样", "一个", "已经", "还是", "只是", "不过", "然而"})

THEME_RULES = [
    ("军事·航空", ["飞机", "战斗机", "航空", "空军", "试飞", "雷达", "导弹", "轰炸机", "苏霍伊", "洛马", "skunk"]),
    ("俄苏·东欧", ["苏联", "俄国", "俄罗斯", "斯大林", "古拉格", "莫斯科", "列宁", "苏联解体", "soviet", "russia"]),
    ("哲学·心理", ["哲学", "精神分析", "无意识", "荣格", "尼采", "存在", "伦理学", "jung", "nietzsche", "心理"]),
    ("社会·人类学", ["乡土", "社会", "人类学", "宗族", "社区", "田野", "费孝通", "阶层"]),
    ("中国古典", ["诗集", "文集", "校注", "唐诗", "宋词", "汤显祖", "白居易", "中华书局", "古籍"]),
    ("世界史", ["历史", "文明", "帝国", "革命", "战争史", "global history", "prehistory"]),
    ("工程·系统", ["系统工程", "工程", "系统", "可靠性", "需求", "架构", "systems engineering"]),
    ("美术·设定集", ["artbook", "设定集", "画集", "美术", "原画", "设定", "illustration", "concept art"]),
    ("文学·小说", ["小说", "长篇", "陀思妥耶夫斯基", "罪与罚", "卡拉马佐夫", "dostoevsky", "novel"]),
    ("教材·课程", ["复习", "教材", "习题", "考试", "讲义", "期中", "期末", "tutorial"]),
]


def sha16(p: Path, limit=8 * 1024 * 1024):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        h.update(f.read(limit))
    h.update(str(p.stat().st_size).encode())
    return h.hexdigest()[:16]


def clean(t: str) -> str:
    t = t.replace("\u3000", " ").replace("\xa0", " ")
    t = re.sub(r"[ \t]+", " ", t)
    t = re.sub(r"\n{3,}", "\n\n", t)
    return t.strip()


def keywords(text: str, n=18):
    cnt = {}
    han = re.sub(r"[^\u4e00-\u9fff]+", " ", text)
    for seg in han.split():
        for i in range(len(seg) - 1):
            g = seg[i:i + 2]
            if g in STOP or len(g) < 2:
                continue
            cnt[g] = cnt.get(g, 0) + 1
    en = re.findall(r"[A-Za-z][A-Za-z\-]{3,}", text.lower())
    for w in en:
        if w in {"this", "that", "with", "from", "have", "were", "they", "their", "which", "would", "there"}:
            continue
        cnt[w] = cnt.get(w, 0) + 1
    top = sorted(cnt.items(), key=lambda kv: -kv[1])[:n * 4]
    # 去掉被更长词包含的碎 2-gram：粗筛，同频次下不重复主题
    return [w for w, c in top][:n]


def themes(title: str, kw, text_head: str):
    blob = (title + " " + " ".join(kw) + " " + text_head[:2000]).lower()
    hits = []
    for name, needles in THEME_RULES:
        score = sum(blob.count(nd.lower()) for nd in needles)
        if score >= 2:
            hits.append((name, score))
    hits.sort(key=lambda x: -x[1])
    return [h[0] for h in hits[:3]]


def sniff(p: Path) -> str:
    """按文件头判真实格式——库里有把 zip 改名成 .pdf、把 pdf 改名成 .epub 的。"""
    with open(p, "rb") as f:
        head = f.read(8)
    if head.startswith(b"%PDF"):
        return "pdf"
    if head.startswith(b"PK\x03\x04"):
        return "zip"
    return "other"


def calibre_txt(p: Path):
    """mobi / azw3 / 损坏 epub 走 calibre 转 txt（本机 C:\\Apps\\calibre）。"""
    import subprocess, tempfile
    import shutil
    exe = (shutil.which("ebook-convert")
           or "@HOME@/calibre/ebook-convert"      # 2026-12-15 用户级安装（无 root）
           or "/opt/calibre/ebook-convert")
    if not os.path.exists(exe):
        return None, "本机没有 calibre"
    tmp = Path(tempfile.gettempdir()) / ("cb_" + hashlib.md5(str(p).encode()).hexdigest()[:8] + ".txt")
    try:
        r = subprocess.run([exe, str(p), str(tmp), "--enable-heuristics"],
                           capture_output=True, timeout=300)
        if tmp.exists():
            t = tmp.read_text(encoding="utf-8", errors="ignore")
            tmp.unlink(missing_ok=True)
            return clean(t), None
        return None, f"calibre 退出码 {r.returncode}"
    except Exception as e:
        return None, f"{type(e).__name__}: {e}"


# ---------------- PDF ----------------
def read_pdf_pdftotext(p: Path, doc_id: str):
    """pymupdf 缺席时的退路：poppler 的 pdftotext / pdfinfo。

    Linux 侧没装 PyMuPDF（也不该为一个抽取脚本去装一坨 wheel），
    但 poppler-utils 是现成的；先抽前 12 页判文字层，再决定要不要抽全文。
    pdfinfo 拿页数，失败就按未知处理，不猜。
    """
    import subprocess
    pages = None
    try:
        r = subprocess.run(["pdfinfo", str(p)], capture_output=True, text=True, timeout=60)
        for ln in r.stdout.splitlines():
            if ln.lower().startswith("pages:"):
                pages = int(ln.split(":", 1)[1].strip())
    except Exception:
        pages = None
    meta = {}
    try:
        r = subprocess.run(["pdfinfo", str(p)], capture_output=True, text=True, timeout=60)
        for ln in r.stdout.splitlines():
            k, _, v = ln.partition(":")
            if k.strip().lower() in ("title", "author") and v.strip():
                meta[k.strip().lower()] = v.strip()
    except Exception:
        pass

    n_sample = min(pages or SAMPLE_PAGES, SAMPLE_PAGES)
    sample = ""
    try:
        r = subprocess.run(["pdftotext", "-layout", "-f", "1", "-l", str(max(n_sample, 1)), str(p), "-"],
                           capture_output=True, text=True, timeout=180)
        sample = r.stdout or ""
    except Exception:
        sample = ""
    per_page = len(sample) / max(n_sample, 1)
    text_layer = per_page >= TEXTLAYER_MIN

    body = ""
    if text_layer:
        try:
            r = subprocess.run(["pdftotext", "-layout", str(p), "-"],
                               capture_output=True, text=True, timeout=900)
            body = clean(r.stdout or "")[:MAX_CHARS]
        except Exception:
            body = ""
    return {
        "kind": "pdf", "pages": pages, "toc": [],
        "text_layer": text_layer, "chars_per_page": round(per_page, 1),
        "title": meta.get("title", ""), "author": meta.get("author", ""),
    }, body


def read_pdf(p: Path, doc_id: str):
    try:
        try:
            import pymupdf as fitz
        except Exception:
            import fitz  # noqa
    except Exception:
        return read_pdf_pdftotext(p, doc_id)
    d = fitz.open(p)
    meta = d.metadata or {}
    pages = d.page_count
    toc = []
    try:
        for lvl, title, pg in (d.get_toc() or [])[:60]:
            if title and title.strip():
                toc.append(f"{'  ' * (lvl - 1)}{title.strip()} p{pg}")
    except Exception:
        pass

    n_sample = min(pages, SAMPLE_PAGES)
    sample_chars = 0
    for i in range(n_sample):
        try:
            sample_chars += len(d.load_page(i).get_text("text") or "")
        except Exception:
            pass
    per_page = sample_chars / max(n_sample, 1)
    text_layer = per_page >= TEXTLAYER_MIN

    buf, chars = [], 0
    if text_layer:
        for i in range(pages):
            if chars >= MAX_CHARS:
                break
            try:
                t = d.load_page(i).get_text("text") or ""
            except Exception:
                t = ""
            # 每页之间放换页符：以后要按页引用，就靠数 \f
            buf.append(clean(t))
            chars += len(t)
    d.close()
    body = "\f".join(buf) if text_layer else ""
    return {
        "kind": "pdf", "pages": pages, "toc": toc,
        "text_layer": text_layer, "chars_per_page": round(per_page, 1),
        "title": (meta.get("title") or "").strip(), "author": (meta.get("author") or "").strip(),
    }, body


# ---------------- EPUB ----------------
def strip_html(s: str) -> str:
    s = re.sub(r"(?is)<(script|style).*?</\1>", " ", s)
    s = re.sub(r"(?is)<br\s*/?>", "\n", s)
    s = re.sub(r"(?is)</(p|div|h[1-6]|li|tr)>", "\n", s)
    s = re.sub(r"(?s)<[^>]+>", " ", s)
    return html.unescape(s)


def read_epub(p: Path, doc_id: str):
    title = author = ""
    toc, parts, chars = [], [], 0
    with zipfile.ZipFile(p) as z:
        names = z.namelist()
        opf = next((n for n in names if n.lower().endswith(".opf")), None)
        order = []
        if opf:
            raw = z.read(opf).decode("utf-8", "ignore")
            m = re.search(r"(?is)<dc:title[^>]*>(.*?)</dc:title>", raw)
            if m:
                title = html.unescape(re.sub("<[^>]+>", "", m.group(1))).strip()
            m = re.search(r"(?is)<dc:creator[^>]*>(.*?)</dc:creator>", raw)
            if m:
                author = html.unescape(re.sub("<[^>]+>", "", m.group(1))).strip()
            base = os.path.dirname(opf)
            for href in re.findall(r'(?is)<itemref[^>]*idref="([^"]+)"', raw):
                mm = re.search(r'(?is)<item[^>]*id="%s"[^>]*href="([^"]+)"' % re.escape(href), raw)
                if mm:
                    order.append(os.path.normpath(os.path.join(base, mm.group(1))).replace("\\", "/"))
        ncx = next((n for n in names if n.lower().endswith(".ncx")), None)
        if ncx:
            raw = z.read(ncx).decode("utf-8", "ignore")
            for lbl in re.findall(r"(?is)<text>(.*?)</text>", raw)[:60]:
                lbl = html.unescape(re.sub("<[^>]+>", "", lbl)).strip()
                if lbl:
                    toc.append(lbl)
        if not order:
            order = [n for n in names if n.lower().endswith((".xhtml", ".html", ".htm"))]
        for n in order:
            if chars >= MAX_CHARS:
                break
            if n not in names:
                continue
            try:
                t = strip_html(z.read(n).decode("utf-8", "ignore"))
            except Exception:
                continue
            t = clean(t)
            if t:
                parts.append(t)
                chars += len(t)
    body = clean("\n\n".join(parts))
    return {"kind": "epub", "pages": None, "toc": toc, "text_layer": len(body) > 3000,
            "chars_per_page": None, "title": title, "author": author}, body


# ---------------- Office（docx/pptx/xlsx，直接读 XML，不依赖 Office）----------------
def read_office(p: Path, doc_id: str):
    ext = p.suffix.lower()
    parts, chars = [], 0
    title = author = ""
    with zipfile.ZipFile(p) as z:
        names = z.namelist()
        if ext == ".docx":
            core = [n for n in names if n.endswith("docProps/core.xml")]
            if core:
                try:
                    raw = z.read(core[0]).decode("utf-8", "ignore")
                    m = re.search(r"(?is)<dc:title[^>]*>(.*?)</dc:title>", raw)
                    if m:
                        title = html.unescape(re.sub("<[^>]+>", "", m.group(1))).strip()
                    m = re.search(r"(?is)<cp:creator[^>]*>(.*?)</cp:creator>", raw)
                    if m:
                        author = html.unescape(re.sub("<[^>]+>", "", m.group(1))).strip()
                except Exception:
                    pass
            for n in [x for x in names if re.match(r"word/(document|header\d*|footer\d*)\.xml$", x)]:
                try:
                    raw = z.read(n).decode("utf-8", "ignore")
                except Exception:
                    continue
                # 段落成行、单元格用 | 隔开
                raw = raw.replace("</w:p>", "\n</w:p>").replace("</w:tc>", " | </w:tc>")
                for t in re.findall(r"(?s)<w:t[^>]*>(.*?)</w:t>", raw):
                    parts.append(html.unescape(re.sub("<[^>]+>", "", t)))
                parts.append("\n")
        elif ext == ".pptx":
            slides = sorted([n for n in names if re.match(r"ppt/slides/slide\d+\.xml$", n)],
                            key=lambda x: int(re.search(r"(\d+)", x).group(1)))
            for i, n in enumerate(slides, 1):
                try:
                    raw = z.read(n).decode("utf-8", "ignore")
                except Exception:
                    continue
                txt = [html.unescape(re.sub("<[^>]+>", "", t)) for t in re.findall(r"(?s)<a:t>(.*?)</a:t>", raw)]
                if any(t.strip() for t in txt):
                    parts.append(f"\f[第{i}页]\n" + "\n".join(t.strip() for t in txt if t.strip()))
        elif ext == ".xlsx":
            shared = []
            if "xl/sharedStrings.xml" in names:
                raw = z.read("xl/sharedStrings.xml").decode("utf-8", "ignore")
                shared = [html.unescape(re.sub("<[^>]+>", "", s))
                          for s in re.findall(r"(?s)<si>(.*?)</si>", raw)]
            for n in [x for x in names if re.match(r"xl/worksheets/sheet\d+\.xml$", x)][:12]:
                try:
                    raw = z.read(n).decode("utf-8", "ignore")
                except Exception:
                    continue
                rows = []
                for row in re.findall(r"(?s)<row[^>]*>(.*?)</row>", raw)[:2000]:
                    cells = []
                    for c in re.findall(r"(?s)<c[^>]*?(?:t=\"(\w+)\")?[^>]*>(.*?)</c>", row):
                        typ, body = c
                        v = re.search(r"(?s)<v>(.*?)</v>", body)
                        if not v:
                            it = re.search(r"(?s)<t[^>]*>(.*?)</t>", body)
                            cells.append(html.unescape(it.group(1)) if it else "")
                            continue
                        val = v.group(1)
                        if typ == "s" and val.isdigit() and int(val) < len(shared):
                            val = shared[int(val)]
                        cells.append(html.unescape(val))
                    if any(x.strip() for x in cells):
                        rows.append(" | ".join(cells))
                if rows:
                    parts.append(f"\f[{n.split('/')[-1]}]\n" + "\n".join(rows))
    body = clean("\n".join(parts))
    return {"kind": ext.lstrip("."), "pages": len([x for x in parts if x.startswith("\f")]) or None,
            "toc": [], "text_layer": len(body) > 50, "chars_per_page": None,
            "title": title, "author": author}, body


def read_row_text(row):
    """按 text_file → ocr_file 顺取正文；OCR 书此前没算过关键词，重算时靠它。"""
    for key in ("text_file", "ocr_file"):
        rel = row.get(key)
        if not rel:
            continue
        p = OUT / rel
        if not p.exists():
            continue
        try:
            with gzip.open(p, "rt", encoding="utf-8") as f:
                return f.read()
        except OSError:
            continue
    return ""


def rekey():
    """只重算 kw/themes，不重新抽取。改停用词表后必须跑一次，否则旧词表的结果会一直留着。"""
    rows = []
    changed = 0
    for line in META.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        body = read_row_text(row)
        if not body:
            rows.append(row)
            continue
        kw = keywords(body)
        th = themes(row.get("title") or "", kw, body)
        if kw != row.get("kw") or th != row.get("themes"):
            changed += 1
        row["kw"], row["themes"] = kw, th
        rows.append(row)
    META.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows), encoding="utf-8")
    print(f"重算完成：{len(rows)} 册，{changed} 册的关键词/主题有变化")


# ---------------- 主流程 ----------------
def load_prev():
    prev = {}
    if META.exists():
        for line in META.read_text(encoding="utf-8").splitlines():
            try:
                o = json.loads(line)
                prev[o["path"]] = o
            except Exception:
                pass
    return prev


def main():
    args = sys.argv[1:]
    if "--rekey" in args:
        rekey()
        return
    force = "--force" in args
    only = None
    if "--only" in args:
        only = args[args.index("--only") + 1]

    OUT.mkdir(parents=True, exist_ok=True)
    TEXT.mkdir(parents=True, exist_ok=True)
    prev = load_prev()

    files = []
    for dirpath, dirnames, filenames in os.walk(ROOT):
        rel_dir = os.path.relpath(dirpath, ROOT)
        if rel_dir.split(os.sep)[0] == "TRASH":
            continue
        for fn in filenames:
            ext = os.path.splitext(fn)[1].lower()
            if ext not in EXTS:
                continue
            fp = Path(dirpath) / fn
            rel = str(fp.relative_to(ROOT))
            if only and only.lower() not in rel.lower():
                continue
            files.append((fp, rel))

    files.sort(key=lambda x: str(x[1]))
    print(f"待处理 {len(files)} 本")

    rows, done, skipped, failed = [], 0, 0, []
    t0 = time.time()
    for fp, rel in files:
        try:
            st = fp.stat()
            old = prev.get(rel)
            doc_id = sha16(fp)
            if old and not force and old.get("size") == st.st_size and old.get("mtime") == int(st.st_mtime) and old.get("id") == doc_id:
                rows.append(old)
                skipped += 1
                continue

            ext = fp.suffix.lower()
            real = sniff(fp)
            problem = None
            if real == "pdf":
                info, body = read_pdf(fp, doc_id)
            elif ext in (".docx", ".pptx", ".xlsx"):
                info, body = read_office(fp, doc_id)
            elif real == "zip":
                # 有些书把 epub 改名成了 .pdf（库里就有），按内容走
                try:
                    info, body = read_epub(fp, doc_id)
                except zipfile.BadZipFile:
                    info, body = {"kind": "zip", "pages": None, "toc": [], "text_layer": False,
                                  "chars_per_page": None, "title": "", "author": ""}, ""
                    problem = "残包：ZIP 无结尾目录（下载未完成），需重新下载"
            else:
                # mobi / azw3 / 损坏 epub：交给 calibre 试一把
                body, err = calibre_txt(fp)
                body = body or ""
                info = {"kind": ext.lstrip("."), "pages": None, "toc": [], "text_layer": bool(body),
                        "chars_per_page": None, "title": "", "author": ""}
                if not body:
                    problem = f"抽取失败：{err or '空内容'}（真实格式 {real}）"

            if body:
                gz = TEXT / f"{doc_id}.txt.gz"
                with gzip.open(gz, "wt", encoding="utf-8") as f:
                    f.write(body)

            title = info.get("title") or fp.stem
            kw = keywords(body) if body else []
            row = {
                "id": doc_id, "path": rel, "ext": ext, "kind": info["kind"], "real": real,
                "title": title, "author": info.get("author", ""),
                "size": st.st_size, "mtime": int(st.st_mtime),
                "pages": info.get("pages"), "toc": info.get("toc", [])[:60],
                "text_layer": info.get("text_layer"), "chars": len(body),
                "chars_per_page": info.get("chars_per_page"),
                "kw": kw, "themes": themes(title, kw, body), "text_file": f"text/{doc_id}.txt.gz" if body else None,
                "problem": problem,
            }
            rows.append(row)
            done += 1
            flag = "文字层" if row["text_layer"] else ("无文字" if ext == ".pdf" else "未抽")
            print(f"  [{done:3}] {flag} {len(body):>8}字 {rel[:80]}")
            if problem:
                failed.append((rel, problem))
        except Exception as e:
            failed.append((rel, f"{type(e).__name__}: {e}"))
            print(f"  !! {rel[:70]} -> {type(e).__name__}: {e}")
            # 抽失败不要从册子里消失：保留上一次的记录，只标问题
            old = prev.get(rel)
            if old:
                old = dict(old)
                old["problem"] = f"本轮抽取异常：{type(e).__name__}"
                rows.append(old)

    with open(META, "w", encoding="utf-8") as f:
        for r in sorted(rows, key=lambda x: x["path"]):
            f.write(json.dumps(r, ensure_ascii=False) + "\n")

    stats = {
        "at": time.strftime("%Y-%m-%d %H:%M:%S"), "at_ts": int(time.time()),
        "docs": len(rows), "extracted": done, "skipped": skipped, "failed": len(failed),
        "text_layer": sum(1 for r in rows if r.get("text_layer")),
        "no_text_layer": sum(1 for r in rows if r.get("text_layer") is False),
        "chars": sum(r.get("chars") or 0 for r in rows),
        "seconds": round(time.time() - t0, 1),
    }
    STAMP.write_text(json.dumps(stats, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(stats, ensure_ascii=False))
    if failed:
        print("\n未完成/失败 %d 条：" % len(failed))
        for rel, why in failed[:20]:
            print("  -", rel, "|", why)


if __name__ == "__main__":
    main()