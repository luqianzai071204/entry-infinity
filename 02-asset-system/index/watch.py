#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""索引自更新：跑一次增量 build.py，把结果落成流水。

为什么不做文件监听：本机常关机、进程会被杀，监听器挂了没人知道。
改成"每次进来跑一遍增量"——build.py 本身按 mtime+size 判重，没变化时几乎不耗时；
有变化才起本地模型写摘要。计划任务每 10 分钟调一次 --once，天然自愈。

用法：
  <python>\\python.exe _REGISTRY\\index\\watch.py --once
  <python>\\python.exe _REGISTRY\\index\\watch.py --loop 600
  <python>\\python.exe _REGISTRY\\index\\watch.py --status
"""
import argparse
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

BASE = Path(__file__).resolve().parent
SYS = BASE.parent.parent
ROOT = Path(json.loads((SYS / "_REGISTRY" / "gate" / "rules.json").read_text(encoding="utf-8"))["root"])
STATE = SYS / "50_SERVICE" / "state" / "watch.json"
LOG = SYS / "50_SERVICE" / "state" / "watch.jsonl"
PY = Path(r"<python>\python.exe")


def run_once():
    t0 = time.time()
    # CREATE_NO_WINDOW：父进程是 pythonw 时，子进程若不带这个标志会自己开一个黑框
    kw = {"creationflags": 0x08000000} if os.name == "nt" else {}
    try:
        r = subprocess.run(
            [str(PY), str(BASE / "build.py")],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            cwd=str(ROOT), timeout=900, **kw
        )
    except subprocess.TimeoutExpired:
        # 卡住不留尸：900 s 没跑完就记一笔，让下一次计划任务重新来
        rec = {"at": time.strftime("%Y-%m-%dT%H:%M:%S"), "need": 0,
               "done": 0, "sec": round(time.time() - t0, 1), "rc": 124,
               "note": "build 超过 900s，已放弃本轮"}
        STATE.parent.mkdir(parents=True, exist_ok=True)
        STATE.write_text(json.dumps(rec, ensure_ascii=False), encoding="utf-8")
        with LOG.open("a", encoding="utf-8") as f:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
        print("索引 build 超时（900s），本轮放弃")
        return 1
    out = (r.stdout or "") + (r.stderr or "")
    need = 0
    m = re.search(r"需重算\s*(\d+)", out)
    if m:
        need = int(m.group(1))
    ok = re.search(r"完成：本轮\s*(\d+)\s*成功", out)
    done = int(ok.group(1)) if ok else 0
    sec = round(time.time() - t0, 1)

    rec = {"at": time.strftime("%Y-%m-%dT%H:%M:%S"), "need": need,
           "done": done, "sec": sec, "rc": r.returncode}
    if need:
        with LOG.open("a", encoding="utf-8") as f:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
    STATE.parent.mkdir(parents=True, exist_ok=True)
    STATE.write_text(json.dumps(rec, ensure_ascii=False), encoding="utf-8")
    print(("索引已更新：重算 %d 条，用时 %.1fs" % (need, sec)) if need
          else ("索引无变化（扫描 %.1fs）" % sec))
    return 0


def status():
    if not STATE.exists():
        print("还没跑过（没有 watch.json）")
        return
    rec = json.loads(STATE.read_text(encoding="utf-8"))
    print("最近一次：%s　重算 %s 条　耗时 %ss" % (rec["at"], rec.get("need"), rec.get("sec")))
    if LOG.exists():
        lines = LOG.read_text(encoding="utf-8").strip().splitlines()
        print("有更新的次数：%d（流水在 50_SERVICE\\state\\watch.jsonl）" % len(lines))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--once", action="store_true")
    ap.add_argument("--loop", type=int, default=0)
    ap.add_argument("--status", action="store_true")
    a = ap.parse_args()
    if a.status:
        status()
        return
    if a.loop:
        while True:
            try:
                run_once()
            except Exception as e:
                print("watch 出错：%s" % e)
            time.sleep(a.loop)
    run_once()


if __name__ == "__main__":
    main()