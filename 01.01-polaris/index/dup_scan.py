#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""dup_scan.py —— 全库按内容找重复文件（只读，不删不移）

为什么先比大小再比哈希：哈希要读完全部字节，先按 size 分组能把候选压掉九成，
1892 MB 的书库从"读两遍"降到"读一遍多一点"。

输出 content/dup_report.json：
  groups   —— 真正同内容（size + sha256 都相同）的组，每组列出全部路径
  wasted   —— 冗余副本占的字节（每组 size×(n-1)）
只对 >50 KB 的文件跑：小文件（配置、图标、md）重复了也不值得动。
"""
import hashlib
import json
import os
import sys
import time
from collections import defaultdict
from datetime import datetime
from pathlib import Path

from paths import LIB as ROOT, IDX
OUT = IDX / "content" / "dup_report.json"
MIN_SIZE = 50 * 1024
SKIP_DIRS = {"TRASH", "_PRIVATE", ".git", "__pycache__", "text", "ocr", "node_modules"}


def walk(roots):
    for base in roots:
        for dp, dns, fns in os.walk(base):
            dns[:] = [d for d in dns if d not in SKIP_DIRS]
            for fn in fns:
                p = Path(dp) / fn
                try:
                    st = p.stat()
                except OSError:
                    continue
                if st.st_size >= MIN_SIZE:
                    yield p, st.st_size


def sha(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main():
    t0 = time.time()
    args = sys.argv[1:]
    roots = [ROOT]
    if "--roots" in args:
        roots = [ROOT / r for r in args[args.index("--roots") + 1].split(",")]
    by_size = defaultdict(list)
    n = 0
    for p, sz in walk(roots):
        by_size[sz].append(p)
        n += 1
        if n % 500 == 0:
            print(f"  ...已见 {n} 个 >50KB 文件", flush=True)
    cand = {sz: ps for sz, ps in by_size.items() if len(ps) > 1}

    print(f"候选（大小相同）{len(cand)} 组，开始算哈希", flush=True)
    groups = []
    for i, (sz, ps) in enumerate(cand.items(), 1):
        if i % 50 == 0:
            print(f"  ...哈希 {i}/{len(cand)} 组", flush=True)
        by_hash = defaultdict(list)
        for p in ps:
            try:
                by_hash[sha(p)].append(str(p))
            except OSError:
                continue
        for h, same in by_hash.items():
            if len(same) > 1:
                groups.append({"size": sz, "sha256": h, "n": len(same), "paths": sorted(same)})

    groups.sort(key=lambda g: -g["size"] * (g["n"] - 1))
    wasted = sum(g["size"] * (g["n"] - 1) for g in groups)
    rep = {
        "at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "scanned": n,
        "min_size": MIN_SIZE,
        "groups": groups,
        "wasted_bytes": wasted,
        "seconds": round(time.time() - t0, 1),
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(rep, ensure_ascii=False, indent=1), encoding="utf-8")

    print(f"扫了 {n} 个文件（>{MIN_SIZE // 1024}KB），同内容组 {len(groups)} 组，"
          f"冗余 {wasted / 1024 / 1024:.1f} MB，用时 {rep['seconds']} s")
    for g in groups[:15]:
        print(f"  {g['size'] / 1024 / 1024:8.1f}MB ×{g['n']}  {Path(g['paths'][0]).name}")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    main()