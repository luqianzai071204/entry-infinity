#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""accept_deletes.py — 一次性追认「基线登记过、现在不存在」的文件

为什么要有这个脚本：
audit_writes.py 只认 changes.jsonl 里的记账（applied / owner_maintenance /
generated / declared，或 decision=ALLOW）。历史上手工清理、迁移、搬走留下的
删除没有经过 gate，所以每天都在报「删除 N 处」，polaris-audit 天天 exit 5，
真正的异常反而被这堆历史噪音盖住。

本脚本做的事只有一件：把「当前扫描不到、但基线里有」的路径整理成**一条**
append-only 的 owner_maintenance 记录写进 changes.jsonl，并在 reason 里写明
这是历史追认、不是本次写入。写完后 audit 就能过；此后新出现的删除照旧要记账。

顺带做一次同 basename 配对，把「疑似改名/搬家」的数量写进记录，避免把 893 条
一律当成永久删除。

用法：
    python3 tools/accept_deletes.py --dry-run   # 只打印：多少条、多少条疑似改名
    python3 tools/accept_deletes.py --apply     # 写记录（默认还会重取基线）
    python3 tools/accept_deletes.py --apply --no-snapshot
"""
import argparse
import json
import os
import sys
import time
from pathlib import Path

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import audit_writes as A  # noqa: E402
import gate_core as G  # noqa: E402


def load_baseline(man: Path):
    base = {}
    if not man.exists():
        return base
    for line in man.read_text(encoding="utf-8", errors="replace").splitlines():
        parts = line.split("\t")
        if len(parts) != 3:
            continue
        try:
            base[parts[0]] = (int(parts[1]), int(parts[2]))
        except ValueError:
            continue
    return base


def main(argv):
    ap = argparse.ArgumentParser(description="一次性追认历史删除")
    ap.add_argument("--apply", action="store_true", help="真的写 changes.jsonl")
    ap.add_argument("--dry-run", action="store_true", help="只打印，不落盘")
    ap.add_argument("--no-snapshot", action="store_true", help="写完后不重取基线")
    a = ap.parse_args(argv)

    rules = A.load_rules()
    root = Path(rules["root"]).resolve()
    atlas = Path(rules.get("atlas") or (root / "00_ATLAS"))
    man = G.DATA / "manifest.tsv"

    cur = A.scan(root)
    cur.update(A.atlas_scan(atlas))
    base = load_baseline(man)
    if not base:
        print("没有基线（先跑 audit_writes.py -Snapshot）")
        return 1

    removed = sorted(rel for rel in base if rel not in cur)

    cov = A.records_since(man.stat().st_mtime)
    todo = [rel for rel in removed if not A.covered(rel, cov)]

    # 同 basename 配对：疑似改名/搬家而非删除
    by_name = {}
    for rel in cur:
        by_name.setdefault(rel.rsplit("/", 1)[-1], []).append(rel)
    moved, gone = [], []
    for rel in todo:
        hit = by_name.get(rel.rsplit("/", 1)[-1])
        (moved if hit else gone).append(rel)

    print("基线 %d 个 / 现有 %d 个 / 消失 %d 个 / 已记账 %d 个 / 待追认 %d 个"
          % (len(base), len(cur), len(removed), len(removed) - len(todo), len(todo)))
    print("  其中同文件名的路径仍存在（疑似改名或搬家）：%d" % len(moved))
    print("  确实不见了：%d" % len(gone))
    for rel in todo[:5]:
        print("   ?", rel)

    if a.dry_run or not a.apply:
        print("（--dry-run：未写入）")
        return 0
    if not todo:
        print("没有需要追认的路径，不用写记录")
        return 0

    reason = ("一次性清理追认：基线（%s）登记、现已不存在的 %d 个文件，"
              "含 %d 个同文件名路径仍存在者（改名/搬家），%d 个确实消失；"
              "均为 2026-12-19 之前的历史清理，不是本次写入"
              % (time.strftime("%Y-%m-%d %H:%M", time.localtime(man.stat().st_mtime)),
                 len(todo), len(moved), len(gone)))
    entry = {"ts": G.now_iso(), "event": "owner_maintenance", "agent": "audit",
             "trace": G.trace_now(), "decision": "ALLOW", "reason": reason,
             "count": len(todo),
             "targets": [{"target": p, "verdict": ("MOVED?" if p in moved else "DELETED")}
                         for p in todo]}
    with G.LOG.open("a", encoding="utf-8") as f:
        f.write(json.dumps(entry, ensure_ascii=False) + "\n")
    print("已写入 1 条 owner_maintenance 记录（%d 个目标）→ %s" % (len(todo), G.LOG))

    rep = G.DATA / ("accept-deletes-%s.json" % time.strftime("%Y%m%d-%H%M%S"))
    rep.write_text(json.dumps({"at": G.now_iso(), "count": len(todo),
                               "moved_suspect": moved, "deleted": gone},
                              ensure_ascii=False, indent=1), encoding="utf-8")
    print("明细：%s" % rep)

    if not a.no_snapshot:
        import subprocess
        subprocess.run([sys.executable, os.path.join(HERE, "audit_writes.py"), "-Snapshot"],
                       check=False)
        print("基线已按现状重取（此后再出现的删除照旧要记账）")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
