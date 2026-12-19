#!/usr/bin/env python
# -*- coding: utf-8 -*-
r"""
ocr_queue.py —— 给「没有文字层」的扫描书补上可检索的文字。

为什么要有它：库里 60+ 本 PDF 是纯图像（翦商、乡土中国、罪与罚、苏联日记…），
nav 和 content_search 对它们完全瞎。OCR 是唯一出路，但 594 页 × 2.5 s 不能一次干完，
所以这里做成「可中断、可续跑、按页记账」的队列。

实测数据（2026-12-13，mediakit-cli image-ocr）：
  渲染上限 长边 ≤3840 / 短边 ≤2160，超出会被静默拒绝（返回 0 块）
  3300px 长边单页 ≈ 2.5 s，密排脚注页字准 ≈ 90%，正文页更高
  因此：先 OCR 目录 + 关键章节，全书留到有需要时再跑

用法：
  python ocr_queue.py --list                     看哪些书排队、多少页
  python ocr_queue.py --only 翦商 --first 8       只跑前 8 页（试水）
  python ocr_queue.py --only 乡土中国 --pages 1-40
  python ocr_queue.py --budget 60                 按队列顺序总共跑 60 页
  python ocr_queue.py --merge                     把已跑的页并成可检索文本
"""
import sys, os, json, gzip, time, subprocess, re, tempfile
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

try:
    import pymupdf as fitz
except Exception:
    import fitz  # noqa

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import paths as P  # noqa: E402

BASE = P.IDX / "content"   # 账在 00-canopus/00_ATLAS/index/content（2026-12-15 三层切分后路径唯一出处）
META = BASE / "meta.jsonl"
OCR = BASE / "ocr"
TEXT = BASE / "text"
def _resolve_mk():
    """找到 mediakit-cli 的绝对路径。

    坑：原来只写 "mediakit-cli" 靠 PATH，在 Agent 沙箱里能跑，装成计划任务后
    环境变量不同，任务直接 exit 1 —— 又一个"报失败但看不出为什么"的坑。
    这里按 环境变量 → PATH → 沙箱目录 glob 的顺序找，找不到就抛清楚的话。
    """
    import shutil
    cand = []
    if os.environ.get("MEDIAKIT_CLI"):
        cand.append(os.environ["MEDIAKIT_CLI"])
    w = shutil.which("mediakit-cli")
    if w:
        cand.append(w)
    base = Path(os.environ.get("LOCALAPPDATA", "")) / "Doubao/User Data/Default/sandbox_envs_dir/envs"
    if base.exists():
        cand += [str(x) for x in sorted(base.glob("*/override_dlcs/mediakit-cli.exe"))]
    for c in cand:
        if c and Path(c).exists():
            return c
    raise RuntimeError("找不到 mediakit-cli：请设 MEDIAKIT_CLI 环境变量，或确认沙箱目录存在")


MK = _resolve_mk()
MAX_LONG, MAX_SHORT = 3800, 2100


def load_meta():
    return [json.loads(l) for l in META.read_text(encoding="utf-8").splitlines() if l.strip()]


def save_meta(rows):
    with open(META, "w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")


def queue(rows):
    return [r for r in rows if r.get("kind") == "pdf" and (r.get("pages") or 0) > 0
            and not r.get("chars") and not r.get("problem")]


def done_pages(doc_id):
    f = OCR / f"{doc_id}.jsonl"
    if not f.exists():
        return {}
    out = {}
    for line in f.read_text(encoding="utf-8").splitlines():
        try:
            o = json.loads(line)
            out[o["page"]] = o
        except Exception:
            pass
    return out


def render(fp: Path, pno: int, dst: Path):
    d = fitz.open(fp)
    pg = d.load_page(pno)
    r = pg.rect
    scale = min(MAX_LONG / max(r.width, r.height), MAX_SHORT / min(r.width, r.height))
    pix = pg.get_pixmap(matrix=fitz.Matrix(scale, scale))
    pix.save(dst)
    d.close()
    return pix.width, pix.height


def ocr_one(png: Path):
    t0 = time.time()
    r = subprocess.run([MK, "image", "image-ocr", "--image-url", str(png)],
                       capture_output=True, text=True, timeout=120,
                       encoding="utf-8", errors="replace")
    if r.returncode != 0 or not (r.stdout or "").strip():
        return None, round(time.time() - t0, 1), (r.stderr or "")[:200]
    try:
        d = json.loads(r.stdout)
    except Exception:
        return None, round(time.time() - t0, 1), "返回不是 JSON"
    bl = d.get("ocr_result") or []
    if not bl:
        return {"text": "", "blocks": 0, "conf": 0.0}, round(time.time() - t0, 1), None
    bl.sort(key=lambda b: (round(b["top_left_y"] / 12), b["top_left_x"]))
    lines, cur_y, buf = [], None, []
    for b in bl:
        y = b["top_left_y"]
        if cur_y is not None and abs(y - cur_y) > 16:
            lines.append("".join(buf))
            buf = []
        buf.append(b["content"])
        cur_y = y
    if buf:
        lines.append("".join(buf))
    conf = sum(b["confidence"] for b in bl) / len(bl)
    return {"text": "\n".join(lines), "blocks": len(bl), "conf": round(conf, 3)}, round(time.time() - t0, 1), None


def merge(rows):
    merged = 0
    for r in rows:
        pages = done_pages(r["id"])
        if not pages:
            continue
        n = max(r.get("pages") or 0, max(pages))
        lines = []
        for i in range(1, n + 1):
            lines.append((pages.get(i) or {}).get("text", ""))
        body = "\f".join(lines)
        gz = TEXT / f"{r['id']}.ocr.txt.gz"
        with gzip.open(gz, "wt", encoding="utf-8") as f:
            f.write(body)
        r["ocr_file"] = f"text/{r['id']}.ocr.txt.gz"
        r["ocr_chars"] = len(body.replace("\f", ""))
        r["ocr_pages"] = len(pages)
        merged += 1
    save_meta(rows)
    print(f"合并 {merged} 本")


def main():
    args = sys.argv[1:]
    if args and args[0] in ("-h", "--help"):
        print(__doc__.strip())
        print("\n常用：--list 看队列 ／ --only <书名> --pages 1-20 跑一段 ／ --merge 合并已有 OCR")
        return
    rows = load_meta()
    q = queue(rows)

    if not args or "--list" in args:
        print(f"排队 {len(q)} 本（无文字层）。前 15：")
        for r in sorted(q, key=lambda x: -(x.get("size") or 0))[:15]:
            d = done_pages(r["id"])
            print(f"  {r.get('pages') or '?':>5}页  已OCR {len(d):>4}页  {r['title'][:44]}")
        return
    # 坑：这条曾经放在 --only 之前，于是 `--only 某书 --merge` 只会合并、一页都不跑，
    # 还打印"合并 5 本"让人以为干完了。参数要先解析，再决定做哪件事。
    only = args[args.index("--only") + 1] if "--only" in args else None
    first = int(args[args.index("--first") + 1]) if "--first" in args else None
    budget = int(args[args.index("--budget") + 1]) if "--budget" in args else 10 ** 9
    rng = args[args.index("--pages") + 1] if "--pages" in args else None

    if "--merge" in args and not only:
        merge(rows)
        return

    if only:
        q = [r for r in q if only.lower() in r["path"].lower() or only in r["title"]]
    if not q:
        print("没有匹配的待 OCR 文档（可能已经有正文了）")
        return

    OCR.mkdir(parents=True, exist_ok=True)
    spent = 0
    t_all = time.time()
    tmpdir = Path(tempfile.gettempdir()) / "ocr_tmp"
    tmpdir.mkdir(exist_ok=True)

    for r in q:
        if spent >= budget:
            break
        fp = __import__("paths").LIB / r["path"]
        if not fp.exists():
            print("  跳过（文件不在）：", r["path"])
            continue
        total = r.get("pages") or 0
        if rng:
            a, b = rng.split("-")
            pages = list(range(int(a), min(int(b), total) + 1))
        elif first:
            pages = list(range(1, min(first, total) + 1))
        else:
            pages = list(range(1, total + 1))
        have = done_pages(r["id"])
        pages = [p for p in pages if p not in have]
        if not pages:
            print(f"  {r['title'][:36]}：目标页已全部完成")
            continue
        print(f"▶ {r['title'][:44]}  待跑 {len(pages)} 页 / 共 {total} 页")
        f = OCR / f"{r['id']}.jsonl"
        ok = 0
        fails = 0
        for p in pages:
            if spent >= budget:
                break
            png = tmpdir / f"{r['id']}_{p}.png"
            try:
                w, h = render(fp, p - 1, png)
            except Exception as e:
                print(f"    p{p} 渲染失败 {type(e).__name__}")
                continue
            # 失败就退避重试：整轮 158 页全挂在"一次都没成功"上，是上游限流，不是这页没字。
            res, sec, err = None, 0, None
            for attempt in range(3):
                res, sec, err = ocr_one(png)
                if res is not None:
                    break
                time.sleep(2 * (attempt + 1))
            png.unlink(missing_ok=True)
            if res is None:
                fails += 1
                print(f"    p{p} OCR 失败（第 {fails} 次）{err}")
                if fails >= 8:
                    print("  !! 连续失败过多，判定为上游限流/故障，本轮中止（已跑页已记账，可续跑）")
                    break
                continue
            fails = 0
            with open(f, "a", encoding="utf-8") as g:
                g.write(json.dumps({"page": p, "text": res["text"], "blocks": res["blocks"],
                                    "conf": res["conf"], "sec": sec,
                                    "at": time.strftime("%Y-%m-%d %H:%M:%S")}, ensure_ascii=False) + "\n")
            ok += 1
            spent += 1
            print(f"    p{p:>4} {len(res['text']):>5}字 块{res['blocks']:>3} 置信{res['conf']:.2f} {sec}s")
        print(f"  完成 {ok} 页")

    print(f"本轮 OCR {spent} 页，用时 {round(time.time()-t_all,1)} s")
    merge(load_meta())


if __name__ == "__main__":
    main()