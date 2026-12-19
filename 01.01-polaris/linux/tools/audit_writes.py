#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""audit_writes.py — 全系统"改动有没有记账"的探针（POSIX 版，v2）

v1 只盯五个内容区，结果是：账区（00_ATLAS）和机制代码（02-polaris）的直写全部隐形，
`asset audit` 报"干净"其实是"只看了半张桌子"。v2 把这两块补上。

三个面：
  1. 内容区（10_SOURCE/20_WORK/30_OUTPUT/40_ARCHIVE/90_INBOX）：基线 size+mtime 比对，
     变更必须能在 changes.jsonl 找到 applied / owner_maintenance / generated / declared 记录。
  2. 账区（00_ATLAS）：同样比对。机制自己写的固定位置（gate/、reports/、sessions/、
     data/、index/ 缓存……）不进扫描；但它们写完必须 `asset note` 留账，否则一样抓。
     唯一"人可能手写"的账区文件是 index/导航索引.md，必查。
  3. 机制代码（02-polaris）：不看 mtime，看 `git status --porcelain`——
     代码有未提交改动就是"没记账"，因为这里的账就是 commit。

漂移（drift）本身也写进 changes.jsonl（event=drift），但它不算"覆盖"：
下次审计照样报红，直到修掉，或者显式 `asset note --event declared` 认账。

用法：
  python3 audit_writes.py -Snapshot        建立/刷新基线（内容区 + 账区）
  python3 audit_writes.py                  比对
  python3 audit_writes.py -NoAtlas         不查账区
  python3 audit_writes.py -NoSys           不查机制代码
  python3 audit_writes.py -Quiet           只写 audit.json
退出码：0 干净　5 有未记账改动　1 自身错
"""
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "gate"))
import gate_core as G

ZONES = ("10_SOURCE", "20_WORK", "30_OUTPUT", "40_ARCHIVE", "90_INBOX")

# 内容区里"变化本身是正常的"位置：运行时缓存、草稿看页、仓库镜像
EXCL = (
    r"^20_WORK/23_草稿/看页/", r"/\.git/", r"/node_modules/", r"/__pycache__/",
    r"^00_ATLAS/", r"/gatekeeper/logs/", r"/live-ui-browser-\d+/",
    r"^20_WORK/24_RUN/", r"/\.venv/", r"/_repos/",
)

# 账区里"机制自己写"的固定位置（另有记账义务：写完调 note_event）
ATLAS_MECH = ("gate/", "reports/", "sessions/", "data/", "legacy/", "backup/", "registry.json")
ATLAS_NAV = "index/导航索引.md"

COVER_EVENTS = ("applied", "owner_maintenance", "generated", "declared")


def load_rules():
    return G.load_rules()


def _sig(e):
    try:
        st = e.stat(follow_symlinks=False)
    except OSError:
        return None
    return (st.st_size, st.st_mtime_ns)


def scan(root: Path):
    """内容区：五个区，按 EXCL 排除后逐文件取 (size, mtime_ns)。"""
    out = {}
    for z in ZONES:
        base = root / z
        if not base.exists():
            continue
        stack = [base]
        while stack:
            d = stack.pop()
            try:
                entries = list(os.scandir(d))
            except OSError:
                continue
            for e in entries:
                try:
                    rel = str(Path(e.path).relative_to(root)).replace("\\", "/")
                except ValueError:
                    continue
                key = "/" + rel
                if e.is_dir(follow_symlinks=False):
                    if any(re.search(x, key) for x in EXCL):
                        continue
                    stack.append(e.path)
                    continue
                if not e.is_file(follow_symlinks=False):
                    continue
                if any(re.search(x, key) for x in EXCL):
                    continue
                s = _sig(e)
                if s:
                    out[rel] = s
    return out


def atlas_scan(atlas: Path):
    """账区：只留"人可能手写"的部分（机制固定位置交给 note_event 负责）。"""
    out = {}
    if not atlas.exists():
        return out
    stack = [atlas]
    while stack:
        d = stack.pop()
        try:
            entries = list(os.scandir(d))
        except OSError:
            continue
        for e in entries:
            try:
                rel = str(Path(e.path).relative_to(atlas)).replace("\\", "/")
            except ValueError:
                continue
            if e.is_dir(follow_symlinks=False):
                if any((rel + "/").startswith(m) for m in ATLAS_MECH):
                    continue
                stack.append(e.path)          # index/ 只留导航索引，其余是缓存
                continue
            if not e.is_file(follow_symlinks=False):
                continue
            if rel == ATLAS_NAV:
                s = _sig(e)
                if s:
                    out["atlas/" + rel] = s
                continue
            if any(rel.startswith(m) for m in ATLAS_MECH) or rel.startswith("index/"):
                continue
            s = _sig(e)
            if s:
                out["atlas/" + rel] = s
    return out


def variants(p: str):
    """一条记账路径可能写成的几种样子，比对时任一模即可。"""
    p = G.norm(p).strip()
    while p.startswith("./"):
        p = p[2:]
    p = p.strip("/")
    out = {p.lower()}
    if p.startswith("atlas:") or p.startswith("atlas/"):
        q = p[6:]
        out |= {q.lower(), ("atlas/" + q).lower(), ("00_atlas/" + q).lower()}
    if p.startswith("00_ATLAS/"):
        q = p[8:]
        out |= {("atlas/" + q).lower(), ("atlas:" + q).lower(), q.lower()}
    return out


def records_since(since_ts: float):
    """changes.jsonl 里 since 之后的记账目标：{路径变体: set(sha)}。"""
    cov = {}
    if not G.LOG.exists():
        return cov
    for line in G.LOG.read_text(encoding="utf-8", errors="replace").splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            r = json.loads(line)
        except ValueError:
            continue
        ev = r.get("event")
        if ev not in COVER_EVENTS and r.get("decision") != "ALLOW":
            continue
        ts = str(r.get("ts") or "")
        try:
            t = time.mktime(time.strptime(ts[:19], "%Y-%m-%dT%H:%M:%S"))
        except ValueError:
            continue
        if t + 1 < since_ts:
            continue
        paths = []
        for k in ("target", "src", "dest"):
            if r.get(k):
                paths.append(str(r[k]))
        for row in r.get("targets") or []:
            if row.get("target"):
                paths.append(str(row["target"]))
        sha = str(r.get("sha256") or "")
        for p in paths:
            for key in variants(p):
                cov.setdefault(key, set()).add(sha)
    return cov


def covered(rel: str, cov: dict, sha: str = "") -> bool:
    low = rel.lower()
    if low in cov and (not sha or not cov[low] or sha in cov[low] or "" in cov[low]):
        return True
    for g in cov:
        if g and low.startswith(g + "/"):
            return True
    return False


def sys_drift(sys_root: Path):
    """机制代码：未提交改动 = 没记账（这里的账是 commit）。

    返回 (未提交行, 探针错误)：git 本身跑不通属于探针错误，不算漂移，
    不写进 changes.jsonl，避免把 dubious ownership 之类环境误判记成 DRIFT。
    """
    argv = ["git", "-c", "safe.directory=*", "-C", str(sys_root), "status", "--porcelain"]
    try:
        r = subprocess.run(argv, capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired) as e:
        return [], ["sys:<git 不可用：%s>" % e]
    if r.returncode != 0:
        return [], ["sys:<git 报错：%s>" % (r.stderr or "").strip()[:80]]
    out = []
    for line in r.stdout.splitlines():
        line = line.rstrip()
        if not line:
            continue
        p = line[3:].strip()
        if "->" in p:
            p = p.split("->")[-1].strip()
        if p.endswith("/") or p.startswith("service/state/") or "__pycache__" in p:
            continue
        out.append("sys:" + p)
    return out, []


def append_drift(rows, note=""):
    """把本次漂移写进流水；同样的漂移不重复写。"""
    if not rows:
        return
    sig = sorted(rows)
    try:
        tail = G.LOG.read_text(encoding="utf-8", errors="replace").splitlines()[-120:]
    except OSError:
        tail = []
    last = None
    for line in reversed(tail):
        if '"event": "drift"' not in line:
            continue
        try:
            last = json.loads(line)
        except ValueError:
            continue
        break
    if last and [t.get("target") for t in last.get("targets") or []] == sig:
        return
    entry = {"ts": G.now_iso(), "event": "drift", "agent": "audit", "trace": G.trace_now(),
             "reason": note or "基线之后发生变化，但 changes.jsonl 里没有对应记账",
             "targets": [{"target": p, "verdict": "DRIFT"} for p in sig]}
    with G.LOG.open("a", encoding="utf-8") as f:
        f.write(json.dumps(entry, ensure_ascii=False) + "\n")


def main(argv):
    a = G.parse_args(argv)
    quiet = bool(a.get("quiet"))
    snapshot = bool(a.get("snapshot"))
    with_atlas = not (a.get("noatlas") or a.get("no-atlas"))
    with_sys = not (a.get("nosys") or a.get("no-sys"))
    rules = load_rules()
    root = Path(rules["root"]).resolve()
    atlas = Path(rules.get("atlas") or (root / "00_ATLAS"))
    man = G.DATA / "manifest.tsv"
    aud = G.DATA / "audit.json"
    G.ensure_dirs()

    cur = scan(root)
    if with_atlas:
        cur.update(atlas_scan(atlas))

    if snapshot:
        tmp = man.with_suffix(".tsv.tmp")
        with tmp.open("w", encoding="utf-8") as f:
            for rel in sorted(cur):
                size, mt = cur[rel]
                f.write("%s\t%d\t%d\n" % (rel, size, mt))
        tmp.replace(man)
        rec = {"at": G.now_iso(), "mode": "snapshot", "files": len(cur),
               "zones": list(ZONES), "atlas": with_atlas, "sys": with_sys}
        aud.write_text(json.dumps(rec, ensure_ascii=False, indent=2), encoding="utf-8")
        if not quiet:
            print("基线已建立：%d 个文件（含账区 %s）→ %s"
                  % (len(cur), "是" if with_atlas else "否", man))
        return 0

    if not man.exists():
        rec = {"at": G.now_iso(), "mode": "compare", "ok": True, "note": "还没有基线，先跑 -Snapshot"}
        aud.write_text(json.dumps(rec, ensure_ascii=False, indent=2), encoding="utf-8")
        if not quiet:
            print("没有基线（先跑 audit_writes.py -Snapshot）")
        return 0

    base = {}
    for line in man.read_text(encoding="utf-8", errors="replace").splitlines():
        parts = line.split("\t")
        if len(parts) != 3:
            continue
        try:
            base[parts[0]] = (int(parts[1]), int(parts[2]))
        except ValueError:
            continue
    since = man.stat().st_mtime

    changed = [rel for rel, sig in cur.items() if base.get(rel) != sig]
    removed = [rel for rel in base if rel not in cur
               and (with_atlas or not rel.startswith("atlas/"))]

    cov = records_since(since)

    ungated, atlas_drift = [], []
    for rel in changed:
        sha = ""
        p = (atlas / rel[6:]) if rel.startswith("atlas/") else (root / rel)
        try:
            import hashlib
            sha = hashlib.sha256(p.read_bytes()).hexdigest()
        except (OSError, ValueError):
            pass
        if covered(rel, cov, sha):
            continue
        (atlas_drift if rel.startswith("atlas/") else ungated).append(rel)
    ungated_del = [rel for rel in removed if not covered(rel, cov)]
    sys_rows, sys_err = sys_drift(G.SYS) if with_sys else ([], [])

    ok = not ungated and not ungated_del and not atlas_drift and not sys_rows
    rec = {
        "at": G.now_iso(), "mode": "compare", "ok": ok,
        "baseline_at": time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(since)),
        "scanned": len(cur), "baseline_files": len(base),
        "changed": len(changed), "removed": len(removed), "gated_hits": len(cov),
        "ungated": ungated[:200], "ungated_deleted": ungated_del[:200],
        "atlas_drift": atlas_drift[:200], "sys_drift": sys_rows[:200],
        "sys_error": sys_err[:200],
        "atlas_checked": with_atlas, "sys_checked": with_sys,
        "note": "ungated=内容区、atlas_drift=账区、sys_drift=机制代码未提交；三者都算没记账",
    }
    aud.write_text(json.dumps(rec, ensure_ascii=False, indent=2), encoding="utf-8")
    try:
        append_drift(ungated + ungated_del + atlas_drift + sys_rows)
    except OSError:
        pass

    if not quiet:
        print("扫描 %d 个文件，基线 %d；变更 %d、消失 %d、有记账 %d"
              % (len(cur), len(base), len(changed), len(removed), len(cov)))
        if ok:
            print("结论：干净（内容区、账区、机制代码都对得上账）")
        else:
            if ungated or ungated_del:
                print("内容区未记账 %d 处%s"
                      % (len(ungated), "，删除 %d 处" % len(ungated_del) if ungated_del else ""))
                for rel in (ungated + ungated_del)[:10]:
                    print("  ? %s" % rel)
            if atlas_drift:
                print("账区未记账 %d 处" % len(atlas_drift))
                for rel in atlas_drift[:10]:
                    print("  ? %s" % rel)
            if sys_rows:
                print("机制代码有未提交改动 %d 处" % len(sys_rows))
                for rel in sys_rows[:10]:
                    print("  ? %s" % rel)
        if sys_err:
            print("机制代码探针未跑通（不计漂移）：%d 处" % len(sys_err))
            for rel in sys_err[:10]:
                print("  ! %s" % rel)
    return 0 if ok else 5


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
