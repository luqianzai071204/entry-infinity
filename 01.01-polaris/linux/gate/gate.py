#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""gate.py — 单一写入口校验器（POSIX 版，行为对齐 gate.ps1）

用法：
  python3 gate.py -Proposal data/proposals/xxx.json [-Mode record|enforce] [-Owner 名字]
                  [-Quiet] [-NoLog]

退出码：0 = ALLOW　2 = OWNER　3 = DENY　1 = 自身出错
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gate_core as G


def main(argv):
    a = G.parse_args(argv)
    if a.get("help") or not a.get("proposal"):
        print(__doc__)
        return 0
    p = Path(str(a["proposal"]))
    if not p.exists():
        print("FATAL 找不到提案：%s" % p, file=sys.stderr)
        return 1
    G.ensure_dirs()
    try:
        prop = json.loads(p.read_text(encoding="utf-8-sig"))
    except ValueError as e:
        print("FATAL 提案不是合法 JSON：%s（%s）" % (p, e), file=sys.stderr)
        return 1
    prop["_path"] = str(p)
    _, _, _, code, _ = G.judge(
        prop,
        mode=str(a.get("mode") or ""),
        owner=str(a.get("owner") or ""),
        quiet=bool(a.get("quiet")),
        no_log=bool(a.get("nolog")),
    )
    return code


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
