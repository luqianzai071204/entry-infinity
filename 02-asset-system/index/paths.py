# -*- coding: utf-8 -*-
"""机制根与内容根的唯一出处（Python 侧）。

机制在 <sys>（根上有 .asset-system 标记），内容根写在 <sys>/_REGISTRY/gate/rules.json 的 root。
不要在脚本里写死盘符——本次"机制独立"就是被写死路径拖出来的一次迁移。
"""
import json
from pathlib import Path

SYS = Path(__file__).resolve().parents[2]
LIB = Path(json.loads((SYS / "_REGISTRY" / "gate" / "rules.json").read_text(encoding="utf-8"))["root"])
LIB_S = str(LIB)
IDX = SYS / "_REGISTRY" / "index"
SVC = SYS / "50_SERVICE"
