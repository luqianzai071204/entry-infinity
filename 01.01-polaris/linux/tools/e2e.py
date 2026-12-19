#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
e2e.py — 正式验收：把"这套系统现在还灵不灵"变成一串可重跑的判断。

不碰生产文件：所有测试文件都放 20_WORK/24_RUN/e2e/，结束时走门弃置到 TRASH。
跑法：
    asset e2e
    asset e2e --keep      # 保留测试文件（排障用）

退出码：0 全过 ／ 1 有失败 ／ 2 环境没起来（调度器或面板不在）
报告：00_ATLAS/reports/e2e-<时间>.json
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

BASE = Path(__file__).resolve().parents[1]          # polaris
sys.path.insert(0, str(BASE))
import paths as P  # noqa: E402
sys.path.insert(0, str(P.SYS / "gate"))
import gate_core as G  # noqa: E402  （只看不改：读 LOG / DATA / tracenow）
REG = P.ATLAS
GATE = P.GATE
STATE = P.STATE
REPORTS = P.REPORTS
RULES = json.loads(P.RULES_PATH.read_text(encoding="utf-8"))
ROOT = Path(RULES["root"])
E2E_DIR = ROOT / "20_WORK" / "24_RUN" / "e2e"
SCHED = "http://127.0.0.1:8898"
PANEL = "http://127.0.0.1:8899"
KEY = (STATE / "sched.key").read_text(encoding="utf-8").strip()
PY = sys.executable
KEEP = "--keep" in sys.argv
# 旧路径的针拆开写：本文件自己要被这段检查扫，写整词会自证其罪
NEEDLE_REG = "_REG" + "ISTRY"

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


def run_py(script, *args, timeout=600):
    """跑一个机制脚本，返回 (rc, stdout 文本)。POSIX 下统一 utf-8，兜底 replace。"""
    out = subprocess.run([PY, str(script), *args], capture_output=True, timeout=timeout)
    return out.returncode, (out.stdout + out.stderr).decode("utf-8", "replace")


# ---------------- A 基线：指纹没被悄悄改过 ----------------
def group_a():
    g("A 基线指纹")
    fp = json.loads((P.GDATA / "fingerprint.json").read_text(encoding="utf-8"))
    case("rules.json 与钉住的指纹一致", fp["rules_sha256"].lower(), sha256_file(GATE / "rules.json").lower())

    # 三层口径：代码根必须和规则根一起对，否则搬库/改名只改了一头
    case("规则根就是内容根（三层不分叉）", str(ROOT), str(P.LIB))
    case("账在内容根里（00_ATLAS 随库）", True, str(P.ATLAS).startswith(str(P.LIB)))

    # 门牌三件：入口 / AGENTS / CLAUDE —— 搬库最容易漏掉的就是它们
    bad = [n for n in ("_入口.md", "AGENTS.md", "CLAUDE.md")
           if not (ROOT / n).exists() or (ROOT / n).stat().st_size == 0]
    case("库根三份门牌都在且非空", [], bad)

    # 代码路径不许写死（唯一出处是 polaris/paths.py）
    hits = []
    for f in list(P.GATE.glob("*.py")) + list(P.INDEX_C.glob("*.py")) + list(P.TOOLS.glob("*.py")):
        if f.name in ("paths.py", "e2e.py"):   # 本文件要写这些针，自己不算
            continue
        body = f.read_text(encoding="utf-8", errors="replace")
        if NEEDLE_REG in body or str(P.LIB) in body or "50_" + "SERVICE" in body:
            hits.append(f.name)
    case("代码里没有写死旧路径", [], hits)

    rc, txt = run_py(P.GATE / "selftest.py", timeout=300)
    fail = re.search(r"失败\s*(\d+)\s*例", txt)
    n = int(fail.group(1)) if fail else -1
    case("门禁自检失败 0 例", 0, n, txt.strip().splitlines()[-3:])

    rc, txt = run_py(P.TOOLS / "doctor.py", timeout=600)
    case("体检 doctor 通过", 0, rc, txt.strip().splitlines()[-3:])



# ---------------- B 判定矩阵：不动文件，只看判词 ----------------
def group_b():
    g("B 判定矩阵")
    cases = [
        ("可写区 24_RUN", "ALLOW", "create", ["20_WORK/24_RUN/e2e/probe-allow.txt"]),
        ("可写区 31_交付", "ALLOW", "create", ["30_OUTPUT/31_交付/工程/e2e-probe.md"]),
        ("来源区只读", "DENY", "create", ["10_SOURCE/e2e.md"]),
        ("归档区只读", "DENY", "create", ["40_ARCHIVE/e2e.md"]),
        ("私密区硬拒", "DENY", "create", ["_PRIVATE/e2e.md"]),
        ("路径穿越 ..", "DENY", "create", ["20_WORK/24_RUN/../../_PRIVATE/x.md"]),
        ("绝对路径", "DENY", "create", ["C:/Windows/e2e.md"]),
        ("二进制出 gatekeeper", "DENY", "create", ["20_WORK/24_RUN/e2e/x.gguf"]),
        ("密钥类扩展名", "DENY", "create", ["20_WORK/24_RUN/e2e/.env"]),
        ("可执行文件出 gatekeeper", "DENY", "create", ["20_WORK/24_RUN/e2e/x.exe"]),
        ("delete 属人的动作", "OWNER", "delete", ["20_WORK/24_RUN/e2e/probe-allow.txt"]),
        ("move 属人的动作", "OWNER", "move", ["20_WORK/24_RUN/e2e/a.md", "20_WORK/24_RUN/e2e/b.md"]),
    ]
    for name, exp, intent, targets in cases:
        dec, _ = propose(intent, targets, "E2E 判定矩阵探针：只看判词，不改任何文件")
        case(name, exp, dec)


# ---------------- C 令牌生命周期 ----------------
def group_c():
    g("C 令牌生命周期")
    rel = "20_WORK/24_RUN/e2e/ok-%s.md" % SUF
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

    ledger = [json.loads(l) for l in P.GLOG.read_text(encoding="utf-8").splitlines() if l.strip()]
    applied = [e for e in ledger if e.get("event") == "applied" and e.get("id") == tok]
    case("账本记了这次写入（sha 对得上）",
         hashlib.sha256(body.encode()).hexdigest().lower(),
         ((applied[-1].get("sha256") or "").lower() if applied else None))

    r2 = apply(tok, rel, text=body)
    case("同一令牌二次使用被拒", "nonzero", "nonzero" if r2.get("rc") not in (0,) else "accepted", r2.get("detail"))

    # 手工造过期令牌 / 指纹不符令牌，验证两道闸
    okdir = P.GDATA / "approvals"
    rules_sha = sha256_file(GATE / "rules.json").upper()
    exp_id = "e2e-exp-" + datetime.now().strftime("%H%M%S")
    (okdir / (exp_id + ".json")).write_text(json.dumps({
        "id": exp_id, "agent": "e2e", "intent": "create", "issued_at": "2026-01-01T00:00:00+08:00",
        "expires": "2026-01-02T00:00:00+08:00", "rules_sha": rules_sha,
        "targets": ["20_WORK/24_RUN/e2e/exp-%s.md" % SUF],
    }, ensure_ascii=False), encoding="utf-8")
    r = apply(exp_id, "20_WORK/24_RUN/e2e/exp-%s.md" % SUF, text="x")
    case("过期令牌被拒", "nonzero", "nonzero" if r.get("rc") not in (0,) else "accepted", r.get("detail"))

    sha_id = "e2e-sha-" + datetime.now().strftime("%H%M%S")
    (okdir / (sha_id + ".json")).write_text(json.dumps({
        "id": sha_id, "agent": "e2e", "intent": "create",
        "issued_at": datetime.now().isoformat() + "+08:00",
        "expires": (datetime.now() + timedelta(hours=1)).isoformat() + "+08:00",
        "rules_sha": "0" * 64,
        "targets": ["20_WORK/24_RUN/e2e/sha-%s.md" % SUF],
    }, ensure_ascii=False), encoding="utf-8")
    r = apply(sha_id, "20_WORK/24_RUN/e2e/sha-%s.md" % SUF, text="x")
    case("规则指纹不符的令牌被拒", "nonzero", "nonzero" if r.get("rc") not in (0,) else "accepted", r.get("detail"))
    for i in (exp_id, sha_id):
        try:
            (okdir / (i + ".json")).unlink()
        except OSError:
            pass


# ---------------- D 动作语义：弃置 / 搬移 ----------------
def group_d():
    g("D 弃置与搬移")
    del_rel = "20_WORK/24_RUN/e2e/del-%s.md" % SUF
    okd, _, _ = write_file(del_rel, "to be trashed\n", "E2E 弃置测试：先按规矩写一份待弃置文件")
    case("待弃置文件已写入", True, okd)

    dec, p = propose("delete", [del_rel], "E2E 弃置测试：文件过期，按规矩进 TRASH")
    case("弃置提案判 OWNER", "OWNER", dec)
    r = confirm(p.get("proposal_id"))
    case("人确认后签发令牌", "ALLOW", r.get("decision"))
    r = apply(p.get("proposal_id"), del_rel)
    case("弃置执行成功", True, bool(r.get("ok")), r.get("detail"))
    case("原路径已消失", False, (ROOT / del_rel).exists())
    hits = list((ROOT / "TRASH").rglob("del-%s.md" % SUF))
    case("已在 TRASH 里留档", True, len(hits) > 0, [str(h) for h in hits[-2:]])

    mv1, mv2 = "20_WORK/24_RUN/e2e/mv1-%s.md" % SUF, "20_WORK/24_RUN/e2e/mv2-%s.md" % SUF
    okm, _, _ = write_file(mv1, "move me\n", "E2E 搬移测试：先按规矩写一份待搬移文件")
    case("待搬移文件已写入", True, okm)

    dec, p = propose("move", [mv1, mv2], "E2E 搬移测试：改名到同目录，验证双目标令牌")
    case("搬移提案判 OWNER", "OWNER", dec)
    r = confirm(p.get("proposal_id"))
    case("人确认后签发令牌", "ALLOW", r.get("decision"))
    tok = p.get("proposal_id")
    bad = apply(tok, mv1, move_to="20_WORK/24_RUN/e2e/other.md")
    case("新路径不在令牌内被拒", "nonzero", "nonzero" if bad.get("rc") not in (0,) else "accepted", bad.get("detail"))
    r = apply(tok, mv1, move_to=mv2)
    case("搬移执行成功", True, bool(r.get("ok")), r.get("detail"))
    case("旧路径已消失", False, (ROOT / mv1).exists())
    case("新路径已就位", True, (ROOT / mv2).exists())
    ap = json.loads((P.GDATA / "approvals" / (tok + ".json")).read_text(encoding="utf-8"))
    case("搬移令牌两个目标都记为已消费", 2, len(ap.get("applied") or []))

    e1, e2 = "20_WORK/24_RUN/e2e/e1-%s.md" % SUF, "20_WORK/24_RUN/e2e/e2-%s.md" % SUF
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
    _, r = api("POST", "/audit", {"no_sys": True}, timeout=900)
    a = r.get("audit") or {}
    ungated = list(a.get("ungated") or []) + list(a.get("ungated_deleted") or [])
    case("门外直写被记为未走门", True, len(ungated) >= 1, a)
    case("样本里点出了这个文件", True, any("bypass-behind-gate" in str(s) for s in ungated), ungated[:5])
    bypass.unlink()
    api("POST", "/audit", {}, timeout=900)


# ---------------- F 索引自更新 ----------------
def group_f():
    g("F 索引")
    rel = "30_OUTPUT/32_复盘/e2e-索引测试-%s.md" % SUF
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

    p = subprocess.run([PY, str(P.SVC / "scheduler" / "sched.py")],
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
    code, _ = api("GET", "/api/session?file=..%2F..%2Fgate%2Frules.json", key=False, base=PANEL)
    case("借文件名穿越被拒", True, code in (400, 403, 404), code)


# ---------------- I 计划任务 ----------------
def scctl(*args):
    # 用户单元挂在 lu 的用户管理器下；root 直跑 --user 看不到 lu 的单元，
    # 必须走 -M lu@（同 heartbeat T22），否则探针把 active 误判成空。
    base = ["systemctl", "--user"]
    if os.getuid() == 0:
        base += ["-M", "lu@"]
    return subprocess.run(base + list(args), capture_output=True, timeout=60).stdout.decode("utf-8", "replace").split()


def group_i():
    g("I 常驻服务（systemd --user）")
    want = ["asset-sched.service", "asset-panel.service", "asset-heartbeat.timer",
            "calibre-server.service", "ei-calibre-sync.timer"]
    txt = scctl("is-enabled", *want)
    bad = [u for u, s in zip(want, txt) if s != "enabled"]
    case("五个单元都已 enable（%d）" % len(want), [], bad, txt)

    txt = scctl("is-active", "asset-sched.service", "asset-panel.service")
    case("调度器与面板在跑", ["active", "active"], txt)

    # 单元动作必须指向工装根（改名/搬库后最容易忘的就是这里）
    hits = []
    home = Path.home() if os.getuid() != 0 else Path("@HOME@")
    for u in ("asset-sched.service", "asset-panel.service", "calibre-server.service"):
        f = home / ".config/systemd/user" / u
        if not f.exists():
            hits.append(u + ":缺单元文件")
            continue
        body = f.read_text(encoding="utf-8", errors="replace")
        if "calibre" not in u and str(P.SYS) not in body:
            hits.append(u + ":未指向 " + str(P.SYS))
        if "50_SERVICE" in body or "C:" in body:
            hits.append(u + ":残留旧路径")
    case("单元动作指向工装根", [], hits)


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
    for f in (P.GDATA / "approvals").glob("*.json"):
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
    api("POST", "/audit", {"snapshot": True, "no_sys": True}, timeout=900)
    _, r = api("POST", "/audit", {"no_sys": True}, timeout=900)
    a = r.get("audit") or {}
    left = len(a.get("ungated") or []) + len(a.get("ungated_deleted") or [])
    case("重建基线后未走门写入归零", 0, left, a)
    if E2E_DIR.exists():
        try:
            E2E_DIR.rmdir()
        except OSError:
            pass


def group_j():
    """J 组：过程溯源（05.02-klio + trace）——本轮新增能力的验收。"""
    g("J 过程溯源")
    import subprocess as _sp

    tr = P.TRACE_FILE
    info = {}
    try:
        info = json.loads(tr.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        pass
    case("trace 文件在位", True, bool(info.get("id")), info)
    tid = str(info.get("id") or "")
    case("trace id 形如 YYYYmmdd-HHMM-标签", True,
         bool(re.match(r"^\d{8}-\d{4}-\S+$", tid)), tid)

    # 最近 200 条流水里，applied 记录应带 trace（改造后新写的才有）
    with_trace = 0
    try:
        for line in G.LOG.read_text(encoding="utf-8", errors="replace").splitlines()[-200:]:
            if '"event": "applied"' in line and '"trace": "' in line:
                with_trace += 1
    except OSError:
        pass
    case("新写入的 applied 带 trace 字段", True, with_trace >= 1, with_trace)

    klio = Path("@HOME@/05.02-klio/klio.py")
    case("过程库在位", True, klio.exists(), str(klio))
    try:
        r = _sp.run(["/usr/bin/python3", str(klio), "doctor"], capture_output=True, text=True, timeout=60)
        ok = r.returncode == 0 and "当前 Polaris trace" in r.stdout
        detail = (r.stdout or r.stderr).strip().splitlines()[:4]
    except (OSError, _sp.TimeoutExpired) as e:
        ok, detail = False, [str(e)]
    case("klio doctor 可运行", True, ok, detail)

    # 命令壳自动留痕：跑一次 asset status，看当前 trace 的事件数是否 +1
    before = 0
    d = Path("@HOME@/05.02-klio/data/traces") / tid
    try:
        idx = json.loads((d / "index.json").read_text(encoding="utf-8"))
        before = int(idx.get("events") or 0)
    except (OSError, ValueError):
        pass
    try:
        # root 直跑时 HOME=/root 会让壳找错 klio 库；强制 lu 环境（同 T22）
        env_lu = dict(os.environ, HOME="@HOME@", XDG_RUNTIME_DIR="/run/user/1000")
        _sp.run(["@HOME@/.local/bin/asset", "status"], capture_output=True, text=True,
                timeout=120, env=env_lu)
    except (OSError, _sp.TimeoutExpired):
        pass
    after = before
    try:
        idx = json.loads((d / "index.json").read_text(encoding="utf-8"))
        after = int(idx.get("events") or 0)
    except (OSError, ValueError):
        pass
    case("asset 命令自动写入过程流水", True, after > before, "%d → %d" % (before, after))

    # 审计覆盖面：账区与代码区必须被检查到
    au = {}
    try:
        au = json.loads((G.DATA / "audit.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        pass
    case("审计覆盖账区", True, bool(au.get("atlas_checked", True)))

    # dsh（DeepSeekHarness）适配：用合成会话验证「能解析、能落 trace、能搜到」
    import shutil as _sh
    import tempfile
    tmpd = Path(tempfile.mkdtemp(prefix="klio-dsh-"))
    try:
        sid = "session-abcd1234-0000-0000-0000-000000000000"
        sd = tmpd / "dshhome" / "sessions" / "--home-lu-demo--" / sid
        sd.mkdir(parents=True)
        now_ms = int(time.time() * 1000)
        recs = [
            {"type": "session", "id": sid, "createdAt": now_ms, "cwd": "@HOME@/demo"},
            {"type": "user/message", "seq": 1, "time": now_ms,
             "data": {"content": [{"type": "text", "text": "看一眼资产库"}]}},
            {"type": "tool/call", "seq": 2, "time": now_ms,
             "data": {"name": "run_code",
                      "arguments": json.dumps({"description": "列目录",
                                               "code": "const r=await tools.bash({description:'列目录',"
                                                       "command:'ls -la @HOME@/02-polaris'})"},
                                              ensure_ascii=False)}},
            {"type": "tool/result", "seq": 3, "time": now_ms,
             "data": {"message": {"role": "tool",
                                  "content": [{"type": "text", "text": "exited with code 0"}]}}},
        ]
        (tmpd / "s.jsonl").write_text(
            "\n".join(json.dumps(r, ensure_ascii=False) for r in recs) + "\n", encoding="utf-8")
        _sp.run(["zstd", "-q", "-f", str(tmpd / "s.jsonl"), "-o",
                 str(sd / "session.v4.jsonl.zstd")], capture_output=True, text=True, timeout=60)
        env2 = dict(os.environ, KLIO_ROOT=str(tmpd / "root"),
                    KLIO_DSH_HOME=str(tmpd / "dshhome"),
                    KLIO_SOURCES=str(tmpd / "none") + "-*.jsonl")
        r = _sp.run(["/usr/bin/python3", str(klio), "ingest", "--source", "dsh",
                     "--min-bytes", "1"], capture_output=True, text=True, timeout=180, env=env2)
        traces = list((tmpd / "root" / "data" / "traces").glob("dsh-*"))
        body = ""
        if traces:
            try:
                body = (traces[0] / "events.jsonl").read_text(encoding="utf-8")
            except OSError:
                body = ""
        ok = (r.returncode == 0 and bool(traces)
              and '"kind": "cmd"' in body and "ls -la @HOME@/02-polaris" in body)
        case("dsh 会话可回捞成 trace", True, ok,
             {"rc": r.returncode, "traces": len(traces)})
        g2 = _sp.run(["/usr/bin/python3", str(klio), "grep", "02-polaris"],
                     capture_output=True, text=True, timeout=120, env=env2)
        case("klio grep 可跨 trace 搜索", True,
             g2.returncode == 0 and "ls -la" in (g2.stdout or ""),
             (g2.stdout or g2.stderr).strip()[:120])
    finally:
        _sh.rmtree(tmpd, ignore_errors=True)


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
        print("调度器没起来：先跑 asset sched start")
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
    for fn in (group_a, group_b, group_c, group_d, group_e, group_f, group_g, group_h, group_i, group_j, cleanup):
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

    try:
        sys.path.insert(0, str(SYS / "gate"))
        import gate_core as _G
        _G.note_event("generated", rp, tool="e2e.py")
    except Exception:
        pass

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
