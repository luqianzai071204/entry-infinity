#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""pin_rules.py — 把当前 rules.json 的指纹钉进 data/fingerprint.json（POSIX 版）

什么时候跑：有意识地改完 rules.json 之后。改完不钉，周检第 10 项会报 FAIL，
意思是"规则变了，但没人承认变过"。
"""
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gate_core as G


def main(argv):
    if argv and argv[0] in ("-h", "--help"):
        print(__doc__.strip() if __doc__ else "pin_rules.py —— 改完 rules.json 后重钉指纹")
        return 0
    G.ensure_dirs()
    fp = G.DATA / "fingerprint.json"
    old = "(无)"
    if fp.exists():
        try:
            old = json.loads(fp.read_text(encoding="utf-8-sig")).get("rules_sha256", "(无)")
        except ValueError:
            old = "(坏文件)"
    sha = G.rules_sha()
    obj = {
        "rules_sha256": sha,
        "pinned_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "pinned_by": "owner",
        "previous": old,
        "note": "改 rules.json 后必须重钉；未重钉即视为无声漂移，周检第 10 项报 FAIL",
    }
    fp.write_text(json.dumps(obj, ensure_ascii=False, indent=2), encoding="utf-8")
    print("已钉：")
    print("  新 %s" % sha)
    print("  旧 %s" % old)
    print("  → %s" % fp)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
