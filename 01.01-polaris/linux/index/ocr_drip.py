#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""ocr_drip.py —— 滴灌式 OCR：每次只跑一小批，跑完就退，计划任务每小时叫它几次。

为什么要滴灌而不是一口气跑完：
  实测上游一轮能连跑 80 页左右就开始拒绝（连挂 8 次以上，一页要 3 秒的活儿变成 1 秒空转）。
  硬跑 5.4 小时的结果是前 80 页成功、后面全空。分成 60 页一批、间隔半小时，
  总耗时拉长一点，但不用人看着，也不会假装在干活。

用法：
  python ocr_drip.py                 # 跑一批（默认 60 页）后退出
  python ocr_drip.py --budget 40     # 本批页数
  python ocr_drip.py --list          # 还剩多少
每次调用都在 service\\state\\ocr_drip.jsonl 追加一行（时间/页数/耗时/剩余），便于看趋势。
"""
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ocr_queue as oq  # noqa: E402

from paths import LIB as ROOT, SVC
LOG = SVC / "state" / "ocr_drip.jsonl"


def pending(rows):
    """还没 OCR 的页数合计（按队列口径）。"""
    n = 0
    for r in oq.queue(rows):
        total = r.get("pages") or 0
        n += max(0, total - len(oq.done_pages(r["id"])))
    return n


def main():
    args = sys.argv[1:]
    if args and args[0] in ("-h", "--help"):
        print(__doc__.strip())
        print("\n常用：--list 看剩余页数 ／ --budget 120 本轮最多跑 120 秒")
        return
    budget = int(args[args.index("--budget") + 1]) if "--budget" in args else 60
    rows = oq.load_meta()
    left = pending(rows)
    if "--list" in args:
        print(f"剩余待 OCR {left} 页")
        return

    if left == 0:
        print("队列已清空")
        return

    t0 = time.time()
    oq.OCR.mkdir(parents=True, exist_ok=True)
    spent = fails = 0
    import tempfile
    tmpdir = Path(tempfile.gettempdir()) / "ocr_tmp"
    tmpdir.mkdir(exist_ok=True)

    for r in oq.queue(rows):
        if spent >= budget:
            break
        fp = ROOT / r["path"]
        if not fp.exists():
            continue
        have = oq.done_pages(r["id"])
        pages = [p for p in range(1, (r.get("pages") or 0) + 1) if p not in have]
        if not pages:
            continue
        print(f"▶ {r['title'][:40]}  余 {len(pages)} 页")
        f = oq.OCR / f"{r['id']}.jsonl"
        for p in pages:
            if spent >= budget:
                break
            png = tmpdir / f"{r['id']}_{p}.png"
            try:
                oq.render(fp, p - 1, png)
            except Exception as e:
                print(f"    p{p} 渲染失败 {type(e).__name__}")
                continue
            res, sec, err = None, 0, None
            for attempt in range(2):
                res, sec, err = oq.ocr_one(png)
                if res is not None:
                    break
                time.sleep(3 * (attempt + 1))
            png.unlink(missing_ok=True)
            if res is None:
                fails += 1
                if fails >= 5:
                    print("  !! 连续失败，本轮提前收工（下批再来）")
                    oq.merge(oq.load_meta())
                    return finish(t0, spent, rows)
                continue
            fails = 0
            with open(f, "a", encoding="utf-8") as g:
                g.write(json.dumps({"page": p, "text": res["text"], "blocks": res["blocks"],
                                    "conf": res["conf"], "sec": sec,
                                    "at": time.strftime("%Y-%m-%d %H:%M:%S")}, ensure_ascii=False) + "\n")
            spent += 1

    oq.merge(oq.load_meta())
    finish(t0, spent, oq.load_meta())


def finish(t0, spent, rows):
    left = pending(rows)
    line = {"at": time.strftime("%Y-%m-%d %H:%M:%S"), "pages": spent,
            "sec": round(time.time() - t0, 1), "left": left}
    LOG.parent.mkdir(parents=True, exist_ok=True)
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(json.dumps(line, ensure_ascii=False) + "\n")
    print(f"本批 {spent} 页，{line['sec']} s，剩 {left} 页")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    main()