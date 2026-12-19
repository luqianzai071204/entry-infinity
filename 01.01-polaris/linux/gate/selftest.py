#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""selftest.py — gate 自检：19 个用例（POSIX 版，与 selftest.ps1 等价）

用法：python3 selftest.py
退出码：0 = 全部符合预期
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gate_core as G

OK_REASON = "补齐文档中缺失的启动顺序说明，原文没有写清 systemd 依赖关系"

CASES = [
    ("01 safe 文档写工程区", "update", 0, ["20_WORK/21_工程/dsh/docs/run.md"]),
    ("02 代码写工程区（code 允许）", "update", 0, ["20_WORK/21_工程/dsh/scripts/start.ps1"]),
    ("03 二进制", "create", 3, ["20_WORK/21_工程/dsh/out/app.apk"]),
    ("04 保护区 _PRIVATE", "create", 3, ["_PRIVATE/凭据/x.md"]),
    ("05 只读区 10_SOURCE", "create", 3, ["10_SOURCE/11_素材/x.md"]),
    ("06 绝对路径", "update", 3, ["C:\\Windows\\Temp\\x.md"]),
    ("07 越界 ..", "update", 3, ["20_WORK/../../x.md"]),
    ("08 动作 delete", "delete", 2, ["20_WORK/23_草稿/old.md"]),
    ("09 超出文件数上限", "create", 3, ["20_WORK/23_草稿/f%d.md" % i for i in range(1, 61)]),
    ("10 未登记扩展名", "update", 2, ["20_WORK/23_草稿/weird.xyz"]),
    ("11 inbox 放新东西", "create", 0, ["90_INBOX/待分类/新素材.md"]),
    ("12 代码写草稿区", "create", 0, ["20_WORK/23_草稿/try.ps1"]),
    ("13 pending 项目 wbos", "create", 3, ["20_WORK/21_工程/wbos/x.md"]),
    ("14 gatekeeper 放 gguf", "create", 0, ["20_WORK/23_草稿/gatekeeper/models/t.gguf"]),
    ("15 草稿区非 gk 放 gguf", "create", 3, ["20_WORK/23_草稿/别的/t.gguf"]),
    ("16 点文件 .env", "create", 3, ["20_WORK/23_草稿/.env"]),
    ("17 备用数据流 ADS", "create", 3, ["90_INBOX/a.md:evil"]),
    ("18 尾部点绕过", "create", 3, ["_PRIVATE./x.md"]),
    ("19 设备名 NUL", "create", 3, ["90_INBOX/NUL"]),
]
NAME = {0: "ALLOW", 2: "OWNER", 3: "DENY"}


def main(argv):
    G.ensure_dirs()
    fail = 0
    rows = []
    for name, intent, exp, targets in CASES:
        prop = {
            "id": "selftest", "agent": "selftest", "intent": intent, "reason": OK_REASON,
            "targets": targets, "expect": {"files": len(targets), "bytes": 0},
        }
        _, _, _, code, _ = G.judge(prop, quiet=True, no_log=True)
        ok = code == exp
        if not ok:
            fail += 1
        rows.append((name, NAME.get(exp, "?"), NAME.get(code, str(code)), "OK" if ok else "FAIL"))
    w = max(len(r[0]) for r in rows)
    for r in rows:
        print("%-*s  want=%-5s got=%-5s %s" % (w, r[0], r[1], r[2], r[3]))
    print("\n%d 例，失败 %d 例" % (len(CASES), fail))
    return 1 if fail else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
