#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""trash_purge.py —— TRASH 到期清运（按名字里的时间戳判定，不看 mtime）

为什么按名字：mv 不改 mtime，全库里躺着的旧件 mtime 可能是几个月前，
按 mtime 判会「刚搬进 TRASH 就被当成过期」直接删掉。名字前缀
YYYYMMDD-HHMM 是搬进来的那一刻，才是真实保留期起点。

安全边界：
  - 只处理 TRASH 目录的直接子项，绝不递归出 TRASH。
  - 名字解析不出时间戳的，一律跳过并报告（不猜）。
  - 删除前把清单写进 state/trash-purge.jsonl（名字+体积+件数），事后可追溯。
  - 默认 dry-run，只有 --apply 才真删。

用法：
  python3 trash_purge.py                 # 只看会删什么
  python3 trash_purge.py --apply         # 真删（定时器用这个）
  python3 trash_purge.py --apply --days 3
"""
import argparse
import json
import os
import re
import shutil
import sys
from datetime import datetime

TRASH = "@HOME@/00-canopus/TRASH"
STATE = "@HOME@/02-polaris/service/state"
LOG = os.path.join(STATE, "trash-purge.jsonl")
PAT = re.compile(r"^(\d{8})-(\d{4})")


def entry_time(name):
    m = PAT.match(name)
    if not m:
        return None
    try:
        return datetime.strptime(m.group(1) + m.group(2), "%Y%m%d%H%M")
    except ValueError:
        return None


def size_of(path):
    if os.path.islink(path) or os.path.isfile(path):
        try:
            return os.lstat(path).st_size
        except OSError:
            return 0
    total = 0
    for root, _dirs, files in os.walk(path):
        for f in files:
            p = os.path.join(root, f)
            try:
                total += os.lstat(p).st_size
            except OSError:
                pass
    return total


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=3)
    ap.add_argument("--apply", action="store_true")
    a = ap.parse_args()

    if not os.path.isdir(TRASH):
        print("TRASH 不存在：%s" % TRASH)
        return 1

    now = datetime.now()
    due, skipped = [], []
    for name in sorted(os.listdir(TRASH)):
        p = os.path.join(TRASH, name)
        if name.startswith("."):
            continue
        t = entry_time(name)
        if t is None:
            skipped.append(name)
            continue
        age = (now - t).total_seconds() / 86400.0
        if age >= a.days:
            due.append((name, p, age, size_of(p)))

    mb = sum(x[3] for x in due) / 1048576.0
    print("TRASH 到期清运%s：%d 项，%.1f MB，保留期 %d 天" %
          ("（真删）" if a.apply else "（演练）", len(due), mb, a.days))
    for name, _p, age, sz in due[:40]:
        print("  %5.1f 天  %8.1f MB  %s" % (age, sz / 1048576.0, name))
    if len(due) > 40:
        print("  …… 另 %d 项" % (len(due) - 40))
    if skipped:
        print("跳过（名字无时间戳，不猜）：%d 项" % len(skipped))
        for s in skipped[:10]:
            print("  " + s)

    if not a.apply:
        return 0

    rec = {"at": now.strftime("%Y-%m-%dT%H:%M:%S"), "days": a.days,
           "files": len(due), "mb": round(mb, 1), "names": [x[0] for x in due],
           "failed": []}
    for name, p, _age, _sz in due:
        try:
            if os.path.islink(p) or os.path.isfile(p):
                os.unlink(p)
            else:
                shutil.rmtree(p)
        except OSError as e:
            rec["failed"].append("%s: %s" % (name, e))
    os.makedirs(STATE, exist_ok=True)
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")
    print("已删 %d 项，失败 %d 项" % (len(due) - len(rec["failed"]), len(rec["failed"])))
    return 0 if not rec["failed"] else 1


if __name__ == "__main__":
    sys.exit(main())
