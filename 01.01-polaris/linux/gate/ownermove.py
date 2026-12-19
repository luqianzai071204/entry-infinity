#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ownermove.py — 维护窗口搬移器（gate 的 OWNER 侧配套，2026-12-15 新增）

为什么需要它：
    gate 只认「库根之内、非binary、非保护区」的写入。跨边界收编（源在库外）、
    binary 归档、保护区（07_设备与系统、_PRIVATE）这三类动作，按设计不许 agent
    自己走 ALLOW 通道，只能由人动手。以前的做法是「人手动 mv，账本上什么都没留」，
    结果审计只能看见一处「未走门写入」。这个脚本把那次 mv 变成可审计动作。

它做什么：
    校验 src/dest 都在 @HOME@ 之内 → 拒绝 .git 与 00_ATLAS → 算出 sha256 与体量
    → 真搬/真拷 → 往 changes.jsonl 写一条 event=owner_maintenance 的记录。

它不做什么：
    不签发令牌、不消费令牌、不碰 rules.json、不改 registry.json。
    保护区仍然是保护区：脚本只负责「留痕地搬」，不负责「放开权限」。

用法：
  python3 ownermove.py -Src <绝对路径> -Dest <绝对或库内相对路径> -Owner lu \
      -Reason "不少于十五个非空白字符的理由" [-Copy] [-DryRun]
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gate_core as G
import paths as P

HOME = P.LIB.parent.resolve()
RULES = G.load_rules()
ROOT = Path(RULES["root"]).resolve()
FORBID = (".git", "00_ATLAS")
# 补迁时不要往库里灌构建缓存：这些目录在任何机器上都能再生
SKIP_SEG = {"node_modules", "__pycache__", ".venv", "venv", ".cache", "build", "dist",
            "transforms", "legacy-build-cache", "gradle", ".gradle", "obj", "target"}


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def tree_stat(p: Path):
    """返回 (文件数, 总字节, 树摘要)。树摘要 = 各文件 (相对路径, sha256) 排序后再哈希。"""
    if p.is_file():
        return 1, p.stat().st_size, sha256(p)
    n = 0
    total = 0
    items = []
    for dp, _, files in os.walk(p):
        for f in sorted(files):
            q = Path(dp) / f
            try:
                sz = q.stat().st_size
            except OSError:
                continue
            n += 1
            total += sz
            items.append((str(q.relative_to(p)), sha256(q)))
    h = hashlib.sha256()
    for rel, s in sorted(items):
        h.update(("%s\t%s\n" % (rel, s)).encode())
    return n, total, h.hexdigest()


def inside(base: Path, p: Path) -> bool:
    try:
        p.relative_to(base)
        return True
    except ValueError:
        return False


def norm_rel(p: Path) -> str:
    """库内路径转相对路径，库外路径原样保留绝对形式（以 / 开头）。"""
    if inside(ROOT, p):
        return str(p.relative_to(ROOT))
    return str(p)


def main(argv):
    if argv and argv[0] in ("-h", "--help"):
        print(__doc__.strip())
        return 0
    a = G.parse_args(argv)
    src = a.get("src")
    dst = a.get("dest")
    owner = str(a.get("owner") or "lu")
    reason = str(a.get("reason") or "")
    do_copy = bool(a.get("copy"))
    merge = bool(a.get("merge"))
    dry = bool(a.get("dryrun"))
    if not src or not dst:
        print(__doc__)
        return 1

    s = Path(str(src)).resolve()
    d = Path(str(dst))
    if not d.is_absolute():
        d = (ROOT / d)
    d = Path(os.path.normpath(str(d)))

    if not s.exists():
        print("源不存在：%s" % s)
        return 3
    if not inside(HOME, s) or not inside(HOME, d):
        print("只处理 @HOME@ 之内的搬移：%s → %s" % (s, d))
        return 3
    for bad in FORBID:
        if bad in s.parts or bad in d.parts:
            print("拒绝：路径含 %s（版本库元数据与机制根不搬" % bad)
            return 3
    if len("".join(reason.split())) < 15:
        print("理由太短（<15 个非空白字符）：%s" % reason)
        return 3

    if merge:
        # 只补目标里没有的文件，逐文件记账（审计按路径比对，必须一条一文件）
        added = 0
        bytes_added = 0
        skipped = 0
        pairs = []
        if s.is_file():
            pairs.append((s, d))
        else:
            for dp, _, files in os.walk(s):
                for f in sorted(files):
                    q = Path(dp) / f
                    rel = q.relative_to(s)
                    if SKIP_SEG & set(rel.parts):
                        continue
                    pairs.append((q, d / rel))
        if dry:
            for q, t in pairs:
                if not t.exists():
                    print("将补 %s（%.1f KB）" % (t, q.stat().st_size / 1024))
                    added += 1
            print("DryRun：可补 %d 个，其余已存在。" % added)
            return 0
        for q, t in pairs:
            if t.exists() or not q.is_file():
                skipped += 1
                continue
            t.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(q, t)
            sz = t.stat().st_size
            h = sha256(t)
            added += 1
            bytes_added += sz
            entry = {
                "ts": G.now_iso(), "agent": "main-agent", "event": "owner_maintenance", "trace": G.trace_now(),
                "action": "merge", "owner": owner, "reason": reason,
                "src": norm_rel(q), "dest": norm_rel(t), "target": norm_rel(t),
                "files": 1, "bytes": sz, "sha256": h,
            }
            with G.LOG.open("a", encoding="utf-8") as f:
                f.write(json.dumps(entry, ensure_ascii=False) + "\n")
        G.klio_step("write", "owner_maintenance merge: 补齐 %d 个 / %.1f MB" % (added, bytes_added / 1e6),
                    cmd="merge %s" % norm_rel(d), exit_code=0)
        print("已补齐 %d 个 / %.1f MB（跳过已存在 %d 个）" % (added, bytes_added / 1e6, skipped))
        return 0

    if d.exists():
        print("目标已存在，拒绝覆盖：%s" % d)
        return 3

    n, size, digest = tree_stat(s)
    print("源　%s" % s)
    print("目标 %s" % d)
    print("体量 %.1f MB　条目 %d　sha256 %s" % (size / 1e6, n, digest[:16]))
    if dry:
        print("DryRun：未搬任何东西。")
        return 0

    d.parent.mkdir(parents=True, exist_ok=True)
    if do_copy:
        if s.is_dir():
            shutil.copytree(s, d)
        else:
            shutil.copy2(s, d)
    else:
        shutil.move(str(s), str(d))

    entry = {
        "ts": G.now_iso(), "agent": "main-agent", "event": "owner_maintenance", "trace": G.trace_now(),
        "action": "copy" if do_copy else "move",
        "owner": owner, "reason": reason,
        "src": norm_rel(s), "dest": norm_rel(d),
        "target": norm_rel(d), "files": n, "bytes": size, "sha256": digest,
    }
    with G.LOG.open("a", encoding="utf-8") as f:
        f.write(json.dumps(entry, ensure_ascii=False) + "\n")
    G.klio_step("move", "owner_maintenance %s: %s → %s" % (entry["action"], norm_rel(s), norm_rel(d)),
                cmd="%s %s" % (entry["action"], norm_rel(s)), exit_code=0)
    print("已%s：%d 条 / %.1f MB　（changes.jsonl 记 event=owner_maintenance）"
          % ("拷贝" if do_copy else "搬移", n, size / 1e6))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
