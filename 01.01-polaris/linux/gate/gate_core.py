#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""gate_core.py — 门禁判定核心（POSIX 移植，源自 gate.ps1）

判定 = 【路径范围】∩【扩展名风险分级】∩【动作类型】∩【体积/数量上限】
本模块只判定、只记账，不动任何资产文件。

移植原则（2026-12-15）：
- 语义照抄 gate.ps1，包括那四个补丁（binary 先看 scope、点文件当扩展名、
  点段目录一律拒、ADS 冒号一律拒）；
- 分隔符统一成 "/"，rules.json 里的 scope 路径同时兼容 "\\" 写法（老账本不改）；
- 大小写按 Linux 精确比对，但为了兼容旧登记簿的写法，比较时统一 lower()；
- 退出码保持：0=ALLOW 2=OWNER 3=DENY 1=自身出错。
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

GATE = Path(__file__).resolve().parent
sys.path.insert(0, str(GATE.parent))          # 机制根（polaris）在 sys.path 上
import paths as P  # noqa: E402

SYS = P.SYS
RULES_PATH = P.RULES_PATH                     # 规则=工装，留在 polaris/gate
DATA = P.GDATA                                # 账=数据，在 $LIB/00_ATLAS/gate/data
PROPOSALS = DATA / "proposals"
APPROVALS = DATA / "approvals"
LOG = P.GLOG                                  # $LIB/00_ATLAS/gate/changes.jsonl

KLIO_BIN = str(P.KLIO / "bin" / "klio")


def klio_step(kind: str, text: str, cmd: str = "", exit_code: int = 0):
    """落盘动作后反向写一条 Klio 过程流（M0 闭环）。

    原则：fail-open——Klio 缺席、报错、超时都绝不阻断落盘；过程库是哑巴档案室，
    不能反过来卡住资产库。KLIO_NOLOG=1 整体关闭。
    """
    if os.environ.get("KLIO_NOLOG") or os.environ.get("CLIO_NOLOG"):  # 旧名兜底
        return
    if not Path(KLIO_BIN).exists():
        return
    try:
        argv = [KLIO_BIN, "step", str(text)[:300], "--kind", kind,
                "--exit", str(exit_code)]
        if cmd:
            argv += ["--cmd", str(cmd)[:300]]
        subprocess.run(argv, capture_output=True, text=True, timeout=10, check=False)
    except Exception:
        pass

TIER_ORDER = ("secret", "binary", "code", "safe")
RANK = {"none": 0, "safe": 1, "code": 2, "binary": 3, "secret": 3, "unknown": 2}
WIN_DEVICE = re.compile(r"^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)", re.I)


def now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S%z")


def norm(p: str) -> str:
    return str(p).replace("\\", "/")


# ---------------- 过程溯源：trace 与机制产物自记 ----------------
def trace_now() -> str:
    """当前过程 trace 的 id。没有就返回空串——账本照写，不留空痕。"""
    try:
        return str(json.loads(P.TRACE_FILE.read_text(encoding="utf-8")).get("id") or "")
    except (OSError, ValueError, AttributeError):
        return ""


def set_trace(label: str, by: str = "main-agent") -> dict:
    """Polaris 发号：一个 trace 一个 id，Klio 只跟随不自造。"""
    label = re.sub(r"[^\w\u4e00-\u9fa5-]+", "", label or "")[:12] or "sess"
    tid = time.strftime("%Y%m%d-%H%M") + "-" + label
    info = {"id": tid, "label": label, "by": by, "started": now_iso()}
    DATA.mkdir(parents=True, exist_ok=True)
    tmp = P.TRACE_FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(info, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(P.TRACE_FILE)
    return info


def note_event(event: str, paths, tool: str = "", extra: dict | None = None, agent: str = "mechanism"):
    """机制产物自记：谁生成的、什么 sha、什么时候。

    用途：账区许多文件由脚本写（索引、报告、导航），门禁不管它们；但它们也必须留账，
    否则审计分不清"脚本生成"和"人偷偷改"。生成方在写完文件后调一次即可。
    """
    rows = []
    for p in [paths] if isinstance(paths, (str, Path)) else list(paths or []):
        p = str(p)
        ab = Path(p)
        if not ab.is_absolute():
            ab = Path(P.LIB_S) / p
        sha = ""
        size = 0
        try:
            b = ab.read_bytes()
            sha = hashlib.sha256(b).hexdigest()
            size = len(b)
        except OSError:
            pass
        rel = norm(str(ab))
        for pref, name in ((P.ATLAS_S + "/", "atlas/"), (P.LIB_S + "/", "")):
            if rel.startswith(pref):
                rel = name + rel[len(pref):]
                break
        rows.append({"target": rel, "verdict": "INFO", "why": "%s / %s" % (event, tool or "-"),
                     "sha256": sha, "bytes": size})
    if not rows:
        return None
    entry = {"ts": now_iso(), "event": event, "agent": agent, "tool": tool or None,
             "trace": trace_now(), "targets": rows}
    if extra:
        entry.update(extra)
    try:
        LOG.parent.mkdir(parents=True, exist_ok=True)
        with LOG.open("a", encoding="utf-8") as f:
            f.write(json.dumps(entry, ensure_ascii=False) + "\n")
    except OSError:
        return None
    return entry



def load_rules() -> dict:
    return json.loads(RULES_PATH.read_text(encoding="utf-8"))


def rules_sha() -> str:
    return hashlib.sha256(RULES_PATH.read_bytes()).hexdigest()


def ensure_dirs():
    for d in (DATA, PROPOSALS, APPROVALS):
        d.mkdir(parents=True, exist_ok=True)


def get_tier(rules: dict, ext: str) -> str:
    if not ext:
        return "unknown"
    e = ext.lower()
    for t in TIER_ORDER:
        if e in [x.lower() for x in rules.get("tiers", {}).get(t, [])]:
            return t
    return "unknown"


def resolve_target(rules: dict, root: Path, t: str):
    """返回相对库根的 POSIX 路径；不合法返回 None。"""
    if not t:
        return None
    t = norm(str(t)).strip()
    if re.match(r"^[A-Za-z]:", t):            # 绝对路径（含盘符）一律不收
        return None
    if re.search(r"(^|/)\.\.(/|$)", t):       # 不许向上越界
        return None
    if re.search(r"(^|/)\.+(/|$)", t):        # 整段由点组成（.., ..., ....）
        return None
    if ":" in t:                              # NTFS 备用数据流
        return None
    for seg in t.split("/"):
        if seg and re.search(r"[ .]$", seg):  # 尾部的点或空格会被静默吃掉
            return None
        if seg and WIN_DEVICE.match(seg):
            return None
    t = t.lstrip("/")
    full = os.path.normpath(os.path.join(str(root), t))
    root_s = str(root).rstrip("/")
    if not (full == root_s or full.startswith(root_s + "/")):
        return None
    rel = os.path.relpath(full, root_s)
    if rel == ".":
        return None
    return norm(rel)


def find_scope(rules: dict, rel: str):
    best = None
    best_len = -1
    rl = rel.lower()
    for s in rules.get("scopes", []):
        p = norm(s.get("path", "")).strip("/").lower()
        if not p:
            continue
        if rl == p or rl.startswith(p + "/"):
            if len(p) > best_len:
                best, best_len = s, len(p)
    return best


def test_target(rules: dict, root: Path, raw: str, action: str):
    rel = resolve_target(rules, root, raw)
    if rel is None:
        return "DENY", "路径非法或试图越出库根"

    low = rel.lower()
    for p in rules.get("hard_deny_prefix", []):
        pl = norm(p).strip("/").lower()
        if low == pl or low.startswith(pl + "/"):
            return "DENY", "命中保护区 %s" % p
    for f in rules.get("deny_path_fragments", []):
        if norm(f).lower() in low:
            return "DENY", "路径含禁止片段 %s" % f

    name = rel.rsplit("/", 1)[-1]
    ext = os.path.splitext(name)[1]
    if not ext and name.startswith("."):
        ext = name
    tier = get_tier(rules, ext)

    if ext.lower() in [x.lower() for x in rules.get("deny_ext_anywhere", [])]:
        return "DENY", "凭据类扩展名 %s，永不进 gate" % ext
    if tier == "binary":
        sc = find_scope(rules, rel)
        if sc is not None and RANK.get(sc.get("max_tier"), 0) >= 3 and action in sc.get("actions", []):
            return "ALLOW", "%s 显式允许 binary（%s）" % (sc.get("id"), ext)
        return "DENY", "二进制 %s，不可 diff、不可回溯，须人工搬" % ext
    if tier == "secret":
        return "DENY", "疑似凭据 %s" % ext
    if tier == "unknown":
        return "OWNER", "扩展名 %s 未登记，须人工确认归类" % ext

    if action in rules.get("owner_only_actions", []):
        return "OWNER", "动作 %s 只能由人执行" % action

    sc = find_scope(rules, rel)
    if sc is None:
        return "DENY", "不在映射表内——停下来问，不要自己发明归位规则"
    if action not in sc.get("actions", []):
        return "DENY", "范围 %s 不接受 %s" % (sc.get("id"), action)

    if RANK[tier] > RANK.get(sc.get("max_tier"), 0):
        return "OWNER", "%s 超出 %s 的 %s 上限" % (tier, sc.get("id"), sc.get("max_tier"))
    return "ALLOW", "%s / %s" % (sc.get("id"), tier)


def judge(proposal: dict, mode: str = "", owner: str = "", quiet=False, no_log=False):
    """返回 (decision, rows, blockers, exit_code, approval_path)"""
    rules = load_rules()
    root = Path(rules["root"]).resolve()
    mode = mode or rules.get("mode", "record")

    pid = str(proposal.get("id") or ("p" + time.strftime("%Y%m%d%H%M%S")))
    agent = str(proposal.get("agent") or "unknown")
    intent = str(proposal.get("intent") or "update")
    reason = str(proposal.get("reason") or "")
    targets = proposal.get("targets") or []
    if isinstance(targets, str):
        targets = [x.strip() for x in targets.split(",") if x.strip()]
    if not targets:
        print("FATAL 提案没有 targets", file=sys.stderr)
        return "DENY", [], ["提案没有 targets"], 1, None

    rows = []
    for t in targets:
        v, why = test_target(rules, root, str(t), intent)
        rows.append({"target": str(t), "verdict": v, "why": why})

    verdicts = [r["verdict"] for r in rows]
    final = "DENY" if "DENY" in verdicts else ("OWNER" if "OWNER" in verdicts else "ALLOW")

    blockers = []
    limits = rules.get("limits", {})
    if len(targets) > int(limits.get("max_files", 50)):
        blockers.append("目标数 %d 超上限 %s" % (len(targets), limits.get("max_files")))
        final = "DENY"
    declared_mb = 0.0
    exp = proposal.get("expect") or {}
    try:
        declared_mb = float(exp.get("bytes") or 0) / (1024 * 1024)
    except (TypeError, ValueError):
        declared_mb = 0.0
    if declared_mb > float(limits.get("max_mb", 20)):
        blockers.append("声明体积 %.1f MB 超上限 %s MB" % (declared_mb, limits.get("max_mb")))
        final = "DENY"
    if len(re.sub(r"\s", "", reason)) < 15:
        blockers.append("理由过短（少于 15 个非空白字符）")
        if final == "ALLOW":
            final = "OWNER"

    if owner and final == "OWNER":
        final = "ALLOW"

    sha = rules_sha()
    entry = {
        "ts": now_iso(), "id": pid, "agent": agent, "intent": intent, "mode": mode,
        "decision": final, "blockers": blockers, "owner": owner,
        "reason": reason, "targets": rows, "rules_sha": sha,
        "trace": trace_now(),
        "proposal": os.path.basename(str(proposal.get("_path") or "")) or None,
    }
    if not no_log:
        with LOG.open("a", encoding="utf-8") as f:
            f.write(json.dumps(entry, ensure_ascii=False) + "\n")

    approval = None
    if mode == "enforce" and final == "ALLOW":
        approval = APPROVALS / ("%s.json" % pid)
        expires = time.strftime("%Y-%m-%dT%H:%M:%S%z", time.localtime(time.time() + 24 * 3600))
        ok = {
            "id": pid, "agent": agent, "intent": intent,
            "issued_at": now_iso(), "expires": expires, "rules_sha": sha,
            "reason": reason, "owner": owner or None,
            "owner_at": now_iso() if owner else None,
            "targets": [r["target"] for r in rows],
        }
        approval.write_text(json.dumps(ok, ensure_ascii=False, indent=2), encoding="utf-8")

    if not quiet:
        print("")
        print("提案 %s　提交者 %s　动作 %s　模式 %s" % (pid, agent, intent, mode))
        print("-" * 68)
        for r in rows:
            print("  %-6s %s" % (r["verdict"], r["target"]))
            print("         └ %s" % r["why"])
        print("-" * 68)
        print("判定：%s　目标 %d 个" % (final, len(targets)))
        for b in blockers:
            print("  阻断：%s" % b)
        if mode == "record":
            print("  record 模式：未写任何文件、未签发令牌，仅记账。")
        if approval:
            print("  已签发 approval：%s" % approval)
        print("")

    code = {"ALLOW": 0, "OWNER": 2}.get(final, 3)
    return final, rows, blockers, code, (str(approval) if approval else None)


# ---------------- 通用 CLI 解析：-Name value / -Switch ----------------
def parse_args(argv):
    out, i = {}, 0
    while i < len(argv):
        a = argv[i]
        if a.startswith("-"):
            k = a.lstrip("-")
            if i + 1 < len(argv) and not argv[i + 1].startswith("-"):
                out[k.lower()] = argv[i + 1]
                i += 2
            else:
                out[k.lower()] = True
                i += 1
        else:
            out.setdefault("_", []).append(a)
            i += 1
    return out


def split_targets(v):
    res = []
    if v is True or v is None:
        return res
    for part in str(v).split(","):
        s = part.strip().strip('"').strip("'").strip()
        if s:
            res.append(s)
    return res
