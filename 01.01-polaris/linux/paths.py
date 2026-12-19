# -*- coding: utf-8 -*-
"""paths.py — 全系统唯一路径出处（2026-12-15 三层切分后）。

三层结构：
  SYS   = @HOME@/02-polaris          工装：代码 + 规则 + 文档（本仓，只读运行时）
  LIB   = @HOME@/00-canopus          内容：文件本体（库仓）
  ATLAS = $LIB/00_ATLAS                账：登记总账 + 索引 + 变更流水 + 决策链（随库同仓同提交）

规则：任何脚本都不得自己拼 "_REGISTRY" 或写死 @HOME@，一律 import 本模块。
内容根的唯一权威是 gate/rules.json 的 root 字段；ATLAS 名固定为 00_ATLAS。
"""
from __future__ import annotations

import json
import os
from pathlib import Path

SYS = Path(__file__).resolve().parent
RULES_PATH = SYS / "gate" / "rules.json"
LIB = Path(json.loads(RULES_PATH.read_text(encoding="utf-8-sig"))["root"])
LIB_S = str(LIB)
ATLAS = LIB / "00_ATLAS"
ATLAS_S = str(ATLAS)

GATE = SYS / "gate"          # 门禁代码
INDEX_C = SYS / "index"      # 索引代码
TOOLS = SYS / "tools"        # 工具代码
SVC = SYS / "service"        # 常驻服务
DOCS = SYS / "docs"          # 宪法 / 规则 / 教训 / API / 进度
STATE = SVC / "state"        # 运行时状态（status.json、watch.json、sched.key）

# 过程库（05.02-klio）：只记"发生过什么"，事实仍以 ATLAS + git 为准。
# 环境变量可覆盖，方便搬迁与新机器接管；删掉本库不影响 AS 任何功能。
KLIO = Path(os.environ.get("KLIO_ROOT") or (Path.home() / "05.02-klio"))

IDX = ATLAS / "index"        # 索引数据（files.jsonl / units.jsonl / content/）
GDATA = ATLAS / "gate" / "data"   # 指纹、审批、提案、审计
GLOG = ATLAS / "gate" / "changes.jsonl"
TRACE_FILE = GDATA / "trace.json"   # 当前 trace（Polaris 发号，Klio 跟随）
SESSIONS = ATLAS / "sessions"
REPORTS = ATLAS / "reports"
REGISTRY = ATLAS / "registry.json"


def p(*parts) -> Path:
    """便捷拼接：p('index','files.jsonl') → ATLAS/index/files.jsonl"""
    return ATLAS.joinpath(*parts)


def lib(*parts) -> Path:
    return LIB.joinpath(*parts)
