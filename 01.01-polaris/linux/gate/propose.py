#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""propose.py — 提交一份变更提案（POSIX 版，行为对齐 propose.ps1）

用法：
  python3 propose.py -Agent "<你是谁>" -Intent create|update|delete|move|rename \
      -Targets "<相对库根的路径>,<可多个逗号分隔>" -Reason "<至少 15 字>" \
      [-Bytes 字节数] [-DraftOnly] [-Mode record|enforce] [-Owner 名字]

本脚本不碰任何资产文件，只写一份提案 JSON 再交给 gate。
退出码 = gate 的判定码（ALLOW 0 / OWNER 2 / DENY 3）。
"""
import json
import random
import string
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gate_core as G

USAGE = """propose.py —— 提交一份变更提案（唯一推荐姿势）

  python3 propose.py -Agent "<你是谁>" -Intent create|update|delete|move|rename \\
      -Targets "<相对库根的路径>" -Reason "<为什么改，至少 15 字>"

  -Intent 五个值：create / update / delete / move / rename。
          后三个一定判 OWNER——那是给人做的动作，AI 只负责留痕，不要绕。
  -DraftOnly  只生成提案文件，不判定
  -Mode       record（只记账）/ enforce（真的发令牌，默认取 rules.json）
  -Owner      人确认名（只在 OWNER 且确有授权时给）

  判定：ALLOW=0 可写 ｜ OWNER=2 找人点头 ｜ DENY=3 换方案
  唯一免门写入点：00_ATLAS/sessions/（只新建自己那份 .md、只追加、不改别人的）
"""


def main(argv):
    a = G.parse_args(argv)
    if a.get("help"):
        print(USAGE)
        return 0
    agent = str(a.get("agent") or "")
    intent = str(a.get("intent") or "")
    targets = G.split_targets(a.get("targets"))
    reason = str(a.get("reason") or "")
    if not agent and not intent and not targets and not reason:
        print(USAGE)
        return 0
    missing = [n for n, v in (("-Agent", agent), ("-Intent", intent), ("-Reason", reason)) if not v]
    if not targets:
        missing.append("-Targets")
    if missing:
        print("缺参数：" + " ".join(missing))
        print(USAGE)
        return 1
    if intent not in ("create", "update", "delete", "move", "rename"):
        print("FATAL -Intent 只能是 create/update/delete/move/rename")
        return 1

    G.ensure_dirs()
    pid = time.strftime("%Y%m%d-%H%M%S") + "-" + "".join(random.choice(string.ascii_lowercase + string.digits) for _ in range(4))
    try:
        nbytes = int(a.get("bytes") or 0)
    except (TypeError, ValueError):
        nbytes = 0
    prop = {
        "id": pid, "agent": agent, "intent": intent, "reason": reason,
        "targets": targets,
        "expect": {"files": len(targets), "bytes": nbytes},
        "at": G.now_iso(),
    }
    path = G.PROPOSALS / ("%s.json" % pid)
    path.write_text(json.dumps(prop, ensure_ascii=False, indent=2), encoding="utf-8")
    print("提案已生成：%s" % path)
    if a.get("draftonly"):
        print("  -DraftOnly：未提交判定。")
        return 0

    prop["_path"] = str(path)
    _, _, _, code, _ = G.judge(
        prop,
        mode=str(a.get("mode") or ""),
        owner=str(a.get("owner") or ""),
    )
    return code


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
