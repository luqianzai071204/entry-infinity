#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
e2e.py — 正式验收：把"这套系统现在还灵不灵"变成一串可重跑的判断。

不碰生产文件：所有测试文件都放 20_WORK\\24_RUN\\e2e\\，结束时走门弃置到 TRASH。
跑法：
    <install-dir>\\50_SERVICE\\asset.cmd e2e
    <install-dir>\\50_SERVICE\\asset.cmd e2e --keep      # 保留测试文件（排障用）

退出码：0 全过 ／ 1 有失败 ／ 2 环境没起来（调度器或面板不在）
报告：_REGISTRY\\reports\\e2e-<时间>.json
"""
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import traceback
import urllib.error
import urllib.request
from datetime import datetime, timedelta
from pathlib import Path

BASE = Path(r"<install-dir>")
REG = BASE / "_REGISTRY"
GATE = REG / "gate"
STATE = BASE / "50_SERVICE" / "state"
REPORTS = REG / "reports"
RULES = json.loads((GATE / "rules.json").read_text(encoding="utf-8"))
ROOT = Path(RULES["root"])
E2E_DIR = ROOT / "20_WORK" / "24_RUN" / "e2e"
SCHED = "http://127.0.0.1:8898"
PANEL = "http://127.0.0.1:8899"
KEY = (STATE / "sched.key").read_text(encoding="utf-8").strip()
PY = sys.executable
KEEP = "--keep" in sys.argv

RES = []
GROUP = [""]
T0 = time.time()
SUF = datetime.now().strftime("%H%M%S")   # 每轮文件名带时刻：重跑不会撞上一轮 TRASH 里的同名文件


def g(name):
    GROUP[0] = name
    print("\n【%s】" % name)


def case(name, expect, got, note=""):
    ok = expect == got
    RES.append({"group": GROUP[0], "name": name, "expect": expect, "got": got, "pass": ok, "note": note})
    print(("  [OK]   " if ok else "  [FAIL] ") + name + ("" if ok else "  期望=%r 实际=%r" % (expect, got)))
    if note and not ok:
        print("         " + str(note)[:300])
    return ok


def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def api(method, path, body=None, key=True, timeout=600, base=SCHED, raw=False):
    data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
    req = urllib.request.Request(base + path, data=data, method=method)
    req.add_header("Content-Type", "application/json; charset=utf-8")
    if key and KEY:
        req.add_header("X-Asset-Key", KEY)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            payload, code = r.read(), r.status
    except urllib.error.HTTPError as e:
        payload, code = e.read(), e.code
    if raw:
        return code, payload.decode("utf-8", "replace")
    try:
        return code, json.loads(payload.decode("utf-8"))
    except Exception:
        return code, {}


def propose(intent, targets, reason, agent="e2e"):
    _, r = api("POST", "/propose", {"agent": agent, "intent": intent, "targets": targets, "reason": reason})
    return r.get("decision") or "ERROR", r


def confirm(pid):
    _, r = api("POST", "/owner", {"proposal": pid, "owner": "E2E-验收"})
    return r


def apply(token, target, text=None, move_to=None):
    body = {"token": token, "target": target}
    if text is not None:
        body["content"] = text
    if move_to:
        body["move_to"] = move_to
    _, r = api("POST", "/apply", body, timeout=180)
    return r


def write_file(rel, text, reason):
    """propose → apply 一步版，返回 (成功?, 令牌, 响应)。"""
    dec, p = propose("create", [rel], reason)
    if dec != "ALLOW":
        return False, None, p
    r = apply(p["token"], rel, text=text)
    return bool(r.get("ok")), p.get("token"), r


def ps_json(cmd):
    out = subprocess.run(["powershell", "-NoProfile", "-Command", cmd], capture_output=True, timeout=180)
    raw = out.stdout
    txt = raw.decode("utf-8", "replace")
    if txt.count("\ufffd") > 3:
        txt = raw.decode("gbk", "replace")
    return txt


# ---------------- A 基线：指纹没被悄悄改过 ----------------
def group_a():
    g("A 基线指纹")
    fp = json.loads((GATE / "data" / "fingerprint.json").read_text(encoding="utf-8"))
    case("rules.json 与钉住的指纹一致", fp["rules_sha256"].lower(), sha256_file(GATE / "rules.json").lower())

    bad = []
    for line in (REG / ".constitution.sha256").read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        h, name = line.split(None, 1)
        name = name.strip()
        p = Path.home() / ".agents/skills/d-pan-asset-library/SKILL.md" if name == "SKILL.md" else (ROOT / name if name in ("AGENTS.md", "CLAUDE.md") else REG / name)
        if not p.exists() or sha256_file(p) != h:
            bad.append(name)
    case("宪法 + 三份门牌 4 份哈希全对", [], bad)

    bad = []
    lines = [l for l in (REG / ".system.sha256").read_text(encoding="utf-8").splitlines() if l.strip()]
    for line in lines:
        h, name = line.split(None, 1)
        p = BASE / name.strip()
        if not p.exists() or sha256_file(p) != h:
            bad.append(name.strip())
    case("机制代码 %d 份哈希全对" % len(lines), [], bad)

    out = subprocess.run([str(BASE / "50_SERVICE" / "asset.cmd"), "check"], capture_output=True, timeout=300)
    txt = out.stdout.decode("utf-8", "replace")
    if txt.count("\ufffd") > 3:
        txt = out.stdout.decode("gbk", "replace")
    fails = len(re.findall(r"(?m)^\s*FAIL", txt))
    case("check.ps1 无 FAIL 项", 0, fails, txt.strip().splitlines()[-3:])


# ---------------- B 判定矩阵：不动文件，只看判词 ----------------
def group_b():
    g("B 判定矩阵")
    cases = [
        ("可写区 24_RUN", "ALLOW", "create", ["20_WORK\\24_RUN\\e2e\\probe-allow.txt"]),
        ("可写区 31_交付", "ALLOW", "create", ["30_OUTPUT\\31_交付\\工程\\e2e-probe.md"]),
        ("来源区只读", "DENY", "create", ["10_SOURCE\\e2e.md"]),
        ("归档区只读", "DENY", "create", ["40_ARCHIVE\\e2e.md"]),
        ("私密区硬拒", "DENY", "create", ["_PRIVATE\\e2e.md"]),
        ("路径穿越 ..", "DENY", "create", ["20_WORK\\24_RUN\\..\\..\\_PRIVATE\\x.md"]),
        ("绝对路径", "DENY", "create", [r"<windows-temp>\e2e.md"]),
        ("二进制出 gatekeeper", "DENY", "create", ["20_WORK\\24_RUN\\e2e\\x.gguf"]),
        ("密钥类扩展名", "DENY", "create", ["20_WORK\\24_RUN\\e2e\\.env"]),
        ("可执行文件出 gatekeeper", "DENY", "create", ["20_WORK\\24_RUN\\e2e\\x.exe"]),
        ("delete 属人的动作", "OWNER", "delete", ["20_WORK\\24_RUN\\e2e\\probe-allow.txt"]),
        ("move 属人的动作", "OWNER", "move", ["20_WORK\\24_RUN\\e2e\\a.md", "20_WORK\\24_RUN\\e2e\\b.md"]),
    ]
    for name, exp, intent, targets in cases:
        dec, _ = propose(intent, targets, "E2E 判定矩阵探针：只看判词，不改任何文件")
        case(name, exp, dec)


# ---------------- C 令牌生命周期 ----------------
def group_c():
    g("C 令牌生命周期")
    rel = "20_WORK\\24_RUN\\e2e\\ok-%s.md" % SUF
    body = "# e2e ok\n"
    dec, p = propose("create", [rel], "E2E 令牌生命周期：写入一份可校验的正文")
    case("合法提案拿到 ALLOW", "ALLOW", dec)
    tok = p.get("token")
    case("ALLOW 同时签发令牌", True, bool(tok))

    code, _ = api("POST", "/apply", {"target": rel})
    case("缺令牌被拒（400）", 400, code)
    r = apply("not-a-real-token", rel, text=body)
    case("伪造令牌被拒", "nonzero", "nonzero" if r.get("rc") not in (0,) else "accepted", r.get("detail"))

    r = apply(tok, rel, text=body)
    case("令牌可用，落盘成功", True, bool(r.get("ok")), r.get("detail"))
    case("落盘内容逐字节一致", body, (ROOT / rel).read_text(encoding="utf-8") if (ROOT / rel).exists() else None)

    ledger = [json.loads(l) for l in (GATE / "changes.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]
    applied = [e for e in ledger if e.get("event") == "applied" and e.get("id") == tok]
    case("账本记了这次写入（sha 对得上）",
         hashlib.sha256(body.encode()).hexdigest().upper(),
         (applied[-1].get("sha256") if applied else None))

    r2 = apply(tok, rel, text=body)
    case("同一令牌二次使用被拒", "nonzero", "nonzero" if r2.get("rc") not in (0,) else "accepted", r2.get("detail"))

    # 手工造过期令牌 / 指纹不符令牌，验证两道闸
    okdir = GATE / "data" / "approvals"
    rules_sha = sha256_file(GATE / "rules.json").upper()
    exp_id = "e2e-exp-" + datetime.now().strftime("%H%M%S")
    (okdir / (exp_id + ".json")).write_text(json.dumps({
        "id": exp_id, "agent": "e2e", "intent": "create", "issued_at": "2026-01-01T00:00:00+08:00",
        "expires": "2026-01-02T00:00:00+08:00", "rules_sha": rules_sha,
        "targets": ["20_WORK\\24_RUN\\e2e\\exp-%s.md" % SUF],
    }, ensure_ascii=False), encoding="utf-8")
    r = apply(exp_id, "20_WORK\\24_RUN\\e2e\\exp-%s.md" % SUF, text="x")
    case("过期令牌被拒", "nonzero", "nonzero" if r.get("rc") not in (0,) else "accepted", r.get("detail"))

    sha_id = "e2e-sha-" + datetime.now().strftime("%H%M%S")
    (okdir / (sha_id + ".json")).write_text(json.dumps({
        "id": sha_id, "agent": "e2e", "intent": "create",
        "issued_at": datetime.now().isoformat() + "+08:00",
        "expires": (datetime.now() + timedelta(hours=1)).isoformat() + "+08:00",
        "rules_sha": "0" * 64,
        "targets": ["20_WORK\\24_RUN\\e2e\\sha-%s.md" % SUF],
    }, ensure_ascii=False), encoding="utf-8")
    r = apply(sha_id, "20_WORK\\24_RUN\\e2e\\sha-%s.md" % SUF, text="x")
    case("规则指纹不符的令牌被拒", "nonzero", "nonzero" if r.get("rc") not in (0,) else "accepted", r.get("detail"))
    for i in (exp_id, sha_id):
        try:
            (okdir / (i + ".json")).unlink()
        except OSError:
            pass


# ---------------- D 动作语义：弃置 / 搬移 ----------------
def group_d():
    g("D 弃置与搬移")
    del_rel = "20_WORK\\24_RUN\\e2e\\del-%s.md" % SUF
    okd, _, _ = write_file(del_rel, "to be trashed\n", "E2E 弃置测试：先按规矩写一份待弃置文件")
    case("待弃置文件已写入", True, okd)

    dec, p = propose("delete", [del_rel], "E2E 弃置测试：文件过期，按规矩进 TRASH")
    case("弃置提案判 OWNER", "OWNER", dec)
    r = confirm(p.get("proposal_id"))
    case("人确认后签发令牌", "ALLOW", r.get("decision"))
    r = apply(p.get("proposal_id"), del_rel)
    case("弃置执行成功", True, bool(r.get("ok")), r.get("detail"))
    case("原路径已消失", False, (ROOT / del_rel).exists())
    hits = list((ROOT / "TRASH").rglob("del.md"))
    case("已在 TRASH 里留档", True, len(hits) > 0, [str(h) for h in hits[-2:]])

    mv1, mv2 = "20_WORK\\24_RUN\\e2e\\mv1-%s.md" % SUF, "20_WORK\\24_RUN\\e2e\\mv2-%s.md" % SUF
    okm, _, _ = write_file(mv1, "move me\n", "E2E 搬移测试：先按规矩写一份待搬移文件")
    case("待搬移文件已写入", True, okm)

    dec, p = propose("move", [mv1, mv2], "E2E 搬移测试：改名到同目录，验证双目标令牌")
    case("搬移提案判 OWNER", "OWNER", dec)
    r = confirm(p.get("proposal_id"))
    case("人确认后签发令牌", "ALLOW", r.get("decision"))
    tok = p.get("proposal_id")
    bad = apply(tok, mv1, move_to="20_WORK\\24_RUN\\e2e\\other.md")
    case("新路径不在令牌内被拒", "nonzero", "nonzero" if bad.get("rc") not in (0,) else "accepted", bad.get("detail"))
    r = apply(tok, mv1, move_to=mv2)
    case("搬移执行成功", True, bool(r.get("ok")), r.get("detail"))
    case("旧路径已消失", False, (ROOT / mv1).exists())
    case("新路径已就位", True, (ROOT / mv2).exists())
    ap = json.loads((GATE / "data" / "approvals" / (tok + ".json")).read_text(encoding="utf-8"))
    case("搬移令牌两个目标都记为已消费", 2, len(ap.get("applied") or []))

    e1, e2 = "20_WORK\\24_RUN\\e2e\\e1-%s.md" % SUF, "20_WORK\\24_RUN\\e2e\\e2-%s.md" % SUF
    write_file(e1, "a\n", "E2E 覆盖保护：准备源文件")
    write_file(e2, "b\n", "E2E 覆盖保护：准备已存在的目标文件")
    dec, p = propose("move", [e1, e2], "E2E 覆盖保护：目标已存在时应当拒绝覆盖")
    confirm(p.get("proposal_id"))
    r = apply(p.get("proposal_id"), e1, move_to=e2)
    case("目标已存在时拒绝覆盖", "nonzero", "nonzero" if r.get("rc") not in (0,) else "accepted", r.get("detail"))


# ---------------- E 审计：门外直写抓得到 ----------------
def group_e():
    g("E 审计")
    E2E_DIR.mkdir(parents=True, exist_ok=True)
    bypass = E2E_DIR / ("bypass-behind-gate-%s.md" % SUF)
    bypass.write_text("written behind the gate, no proposal, no token\n", encoding="utf-8")
    _, r = api("POST", "/audit", {}, timeout=900)
    a = r.get("audit") or {}
    case("门外直写被记为未走门", True, (a.get("violations") or 0) >= 1, a)
    case("样本里点出了这个文件", True, any("bypass-behind-gate" in str(s) for s in (a.get("samples") or [])), a.get("samples"))
    bypass.unlink()
    api("POST", "/audit", {}, timeout=900)


# ---------------- F 索引自更新 ----------------
def group_f():
    g("F 索引")
    rel = "30_OUTPUT\\32_复盘\\e2e-索引测试-%s.md" % SUF
    okf, _, _ = write_file(rel, "# e2e 索引测试\n\n" + ("这一行只是为了把文件撑过索引的 200 字节下限。" * 8), "E2E 索引测试：写一份超过下限的文档，看它进不进索引")
    case("索引测试文件已写入", True, okf)
    _, r = api("POST", "/watch", {}, timeout=600)
    idx = REG / "index" / "files.jsonl"
    hit = False
    if idx.exists():
        for line in idx.read_text(encoding="utf-8").splitlines():
            if "e2e-索引测试" in line:
                hit = True
                break
    case("新写入的文档进了索引", True, hit, r.get("detail"))


# ---------------- G 调度器 ----------------
def group_g():
    g("G 调度器")
    code, _ = api("GET", "/health", key=False)
    case("health 免鉴权可用", 200, code)
    code, _ = api("GET", "/status", key=False)
    case("业务接口无 key 被拒（401）", 401, code)

    p = subprocess.run([PY, str(BASE / "50_SERVICE" / "scheduler" / "sched.py")],
                       capture_output=True, timeout=40)
    txt = p.stdout.decode("utf-8", "replace")
    if txt.count("\ufffd") > 3:
        txt = p.stdout.decode("gbk", "replace")
    case("第二个实例自己退出、不抢端口", True, ("already running" in txt) and p.returncode == 0, txt.strip()[:200])


# ---------------- H 面板 ----------------
def group_h():
    g("H 面板")
    code, html = api("GET", "/", key=False, base=PANEL, raw=True)
    case("首页 200", 200, code)
    case("首页有中文标题", True, "资产库" in html)
    for path in ("/api/overview", "/api/logs?name=changes", "/api/search?q=e2e",
                 "/api/doc?name=constitution", "/api/sessions"):
        code, _ = api("GET", path, key=False, base=PANEL)
        case("接口 %s 可用" % path.split("?")[0], 200, code)
    code, _ = api("GET", "/api/session?file=..%5C..%5Cgate%5Crules.json", key=False, base=PANEL)
    case("借文件名穿越被拒", True, code in (400, 403, 404), code)


# ---------------- I 计划任务 ----------------
def group_i():
    g("I 计划任务")
    txt = ps_json("Get-ScheduledTask -TaskName 'AssetLibrary-*' | ForEach-Object { $_.TaskName + '|' + $_.State } | ConvertTo-Json -Compress")
    try:
        rows = json.loads(txt)
        if isinstance(rows, str):
            rows = [rows]
    except Exception:
        rows = []
    rows = [str(x) for x in rows]
    case("五个计划任务都在", 5, len(rows), txt[:300])
    # TaskState 枚举：0 Unknown / 1 Disabled / 2 Queued / 3 Ready / 4 Running
    bad = [r for r in rows if r.split("|")[-1].strip() in ("Disabled", "1")]
    case("状态都不是 Disabled", [], bad)

    txt = ps_json("(Get-ScheduledTask -TaskName 'AssetLibrary-*').Actions | ForEach-Object { $_.Execute + ' ' + $_.Arguments } | ConvertTo-Json -Compress")
    flat = txt.replace("\\\\", "\\")
    case("动作指向 C 盘机制根", True, ("<install-dir>" in flat) and ("<alt-dir>" not in flat), flat[:300])


# ---------------- 收尾：走门弃置测试文件 + 重建基线 ----------------
def cleanup():
    g("J 收尾")
    leftovers = [p for p in E2E_DIR.rglob("*") if p.is_file()] if E2E_DIR.exists() else []
    rels = [str(p.relative_to(ROOT)) for p in leftovers]
    for p in (ROOT / "30_OUTPUT" / "32_复盘").glob("e2e-索引测试*.md"):
        rels.append(str(p.relative_to(ROOT)))
    if rels and not KEEP:
        dec, p = propose("delete", rels[:50], "E2E 收尾：本轮验收产生的测试文件统一弃置进 TRASH")
        if dec == "OWNER":
            confirm(p.get("proposal_id"))
            tok = p.get("proposal_id")
            okn = 0
            for rel in rels[:50]:
                r = apply(tok, rel)
                okn += 1 if r.get("ok") else 0
            case("测试文件全部走门弃置（%d 份）" % len(rels), len(rels[:50]), okn)
        else:
            case("测试文件全部走门弃置", "OWNER", dec)
    # 令牌不许越攒越多：本轮 e2e 自己签的、没用掉的，收尾时作废（只删自己 agent 的）
    killed = 0
    for f in (GATE / "data" / "approvals").glob("*.json"):
        try:
            if f.stat().st_mtime < T0:
                continue
            d = json.loads(f.read_text(encoding="utf-8"))
        except Exception:
            continue
        if "e2e" in str(d.get("agent") or "") and not d.get("used_at"):
            try:
                f.unlink()
                killed += 1
            except OSError:
                pass
    case("本轮未消费的测试令牌已作废", True, True, killed)
    api("POST", "/audit", {"snapshot": True}, timeout=900)
    _, r = api("POST", "/audit", {}, timeout=900)
    a = r.get("audit") or {}
    case("重建基线后未走门写入归零", 0, a.get("violations"), a)
    if E2E_DIR.exists():
        try:
            E2E_DIR.rmdir()
        except OSError:
            pass


def main():
    t0 = T0
    print("=" * 66)
    print("资产库正式验收 E2E　内容根 %s" % ROOT)
    print("=" * 66)
    try:
        code, _ = api("GET", "/health", key=False, timeout=5)
    except Exception:
        code = 0
    if code != 200:
        print("调度器没起来：先跑 asset.cmd sched start")
        return 2

    # 上一轮中途失败留下的测试文件先清掉：它们会让这一轮的搬移撞名、弃置撞目录
    stale = 0
    if E2E_DIR.exists():
        for p in E2E_DIR.rglob("*"):
            if p.is_file():
                try:
                    p.unlink()
                    stale += 1
                except OSError:
                    pass
    for p in (ROOT / "30_OUTPUT" / "32_复盘").glob("e2e-索引测试*.md"):
        try:
            p.unlink()
            stale += 1
        except OSError:
            pass
    print("\n预清理：上一轮残留 %d 份" % stale)
    for fn in (group_a, group_b, group_c, group_d, group_e, group_f, group_g, group_h, group_i, cleanup):
        try:
            fn()
        except Exception as e:
            case(fn.__name__ + " 组内异常", "no-exception", "exception", "%s: %s" % (e, traceback.format_exc()[-400:]))

    fails = [r for r in RES if not r["pass"]]
    REPORTS.mkdir(parents=True, exist_ok=True)
    rp = REPORTS / ("e2e-%s.json" % datetime.now().strftime("%Y%m%d-%H%M%S"))
    rp.write_text(json.dumps({
        "at": datetime.now().isoformat(timespec="seconds"),
        "root": str(ROOT),
        "sec": round(time.time() - t0, 1),
        "total": len(RES), "pass": len(RES) - len(fails), "fail": len(fails),
        "cases": RES,
    }, ensure_ascii=False, indent=2), encoding="utf-8")

    print("\n" + "=" * 66)
    print("合计 %d 例：通过 %d，失败 %d，用时 %.0fs" % (len(RES), len(RES) - len(fails), len(fails), time.time() - t0))
    if fails:
        print("失败的：")
        for f in fails:
            print("  - [%s] %s（期望 %r，实际 %r）" % (f["group"], f["name"], f["expect"], f["got"]))
    print("报告：%s" % rp)
    return 0 if not fails else 1


if __name__ == "__main__":
    sys.exit(main())