#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""sched.py — 资产库调度器：所有 agent 唯一的动手入口（阶段 W）

为什么要有它：gate 解决了"判定+记账"，apply 解决了"按令牌写"，但这两步仍然是
命令行。命令行意味着每个模型都能绕开它们直接写盘，也意味着每个模型各自拼参数、
各自起模型进程。调度器把"能做什么"收敛成五个 HTTP 动作，agent 只能通过它动手。

设计取舍（都踩过才定成这样）：
- 只绑 127.0.0.1：外网一律进不来，不需要证书，也不假装是公网服务。
- 必须带 key：`state\\sched.key`，32 位十六进制自动生成。key 不是权限边界
  （本机管理员照样能绕过），它是"随手一写"和"知道自己在做什么"的分界。
- 不常驻内存状态：每次请求都落到 gate/apply 的真实脚本上，重启不丢账。
- 单飞锁：写操作串行，避免两个 agent 同时提案+消费令牌把自己绕进竞态。
- 每次请求都写 `state\\sched.jsonl`：谁、什么动作、结果、耗时；不记正文。

用法：
  C:\\Apps\\python313\\python.exe E:\\个人资产库\\service\\scheduler\\sched.py
  （端口已被占用则打印 already running 并退出 0，可安全地每 10 分钟跑一次当保活）
"""
import base64
import hmac
import json
import os
import re
import secrets
import subprocess
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class SingleInstanceServer(ThreadingHTTPServer):
    # Windows 上 SO_REUSEADDR 允许第二个进程抢占同一端口（静默双实例），必须关掉。
    # Linux 上相反：关掉它会让上一轮留下的 TIME_WAIT 卡住端口 60 秒，重启直接起不来；
    # 而 Linux 的 SO_REUSEADDR 本身不允许两个活着的监听者，防双实例的目的照样达到。
    allow_reuse_address = os.name != "nt"
from pathlib import Path

SVC = Path(__file__).resolve().parents[1]           # <sys>\service
SYS = SVC.parent                                     # <sys>
sys.path.insert(0, str(SYS))
import paths as _P                                          # noqa: E402
ROOT = _P.LIB
ATLAS = _P.ATLAS
STATE = SVC / "state"
KEY_FILE = STATE / "sched.key"
LOG = STATE / "sched.jsonl"
PID_FILE = STATE / "sched.pid"
TMP = Path(os.environ.get("TMPDIR", "/tmp")) / "asset-sched"
PORT = 8898
def _bind_addr() -> str:
    """听哪个地址：环境变量 > state\bind.txt > 127.0.0.1。
    bind.txt 让 asset.cmd lan on/off 的选择在保活重启后仍然有效。"""
    v = (os.environ.get("ASSET_BIND") or "").strip()
    if v:
        return v
    try:
        v = (STATE / "bind.txt").read_text(encoding="utf-8-sig").strip()
    except OSError:
        v = ""
    return v or "127.0.0.1"


HOST = _bind_addr()

GATE = SYS / "gate"
TOOLS = SYS / "tools"
INDEX_C = SYS / "index"        # 索引代码
INDEX = ATLAS / "index"      # 索引数据
GDATA = ATLAS / "gate"       # 流水与审批
PY = sys.executable
PS = None if os.name != "nt" else ("pwsh" if any((Path(p) / "pwsh.exe").exists() for p in os.environ.get("PATH", "").split(os.pathsep) if p) else "powershell")

LOGS = {
    "changes": GDATA / "changes.jsonl",
    "sched": LOG,
    "watch": STATE / "watch.jsonl",
    "heartbeat": STATE / "heartbeat.jsonl",
    "ocr": STATE / "ocr_drip.jsonl",
}
DOCS = {
    "constitution": SYS / "docs" / "CONSTITUTION.md",
    "status": SYS / "docs" / "STATUS.md",
    "lessons": SYS / "docs" / "教训.md",
    "rules": SYS / "docs" / "RULES.md",
    "api": SYS / "docs" / "API.md",
}

LOCK = threading.Lock()
STARTED = time.time()


def key() -> str:
    STATE.mkdir(parents=True, exist_ok=True)
    if not KEY_FILE.exists():
        KEY_FILE.write_text(secrets.token_hex(16), encoding="utf-8")
    return KEY_FILE.read_text(encoding="utf-8").strip()


def log(rec: dict):
    rec["ts"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    with LOG.open("a", encoding="utf-8") as f:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")


CREATE_NO_WINDOW = 0x08000000  # 让子进程（cmd/pwsh）不再单独弹黑框


def run(cmd, timeout=180):
    t0 = time.time()
    kw = {"creationflags": CREATE_NO_WINDOW} if os.name == "nt" else {}
    try:
        p = subprocess.run(cmd, capture_output=True, timeout=timeout, cwd=str(ROOT), **kw)
        raw = (p.stdout or b"") + (p.stderr or b"")
        txt = raw.decode("utf-8", "replace")
        # PowerShell 5.1 重定向输出走的是系统 OEM 代码页（中文机 cp936），
        # 先按 UTF-8 解，坏字符多再退回 GBK——否则 CLI 里全是「」。
        if txt.count("\ufffd") > 3:
            try:
                txt = raw.decode("gbk", "replace")
            except UnicodeDecodeError:
                pass
        return p.returncode, txt, round(time.time() - t0, 1)
    except subprocess.TimeoutExpired:
        return 124, "超时（%ss）" % timeout, round(time.time() - t0, 1)


def ps(script: Path, args, timeout=180):
    """调用"规则层"脚本。

    Windows：走 pwsh/powershell 执行 .ps1（原路径不动）。
    POSIX：执行同目录同名的 .py 实现（gate.py / propose.py / apply.py / audit_writes.py），
           参数沿用 -Flag value 的形式，退出码语义一致（0/2/3）。
    两边都没有时明确报"未移植"，绝不假装成功。
    """
    if PS is None:
        py = script.with_name(script.stem + ".py")
        if py.exists():
            return run([PY, str(py)] + [str(a) for a in args], timeout=timeout)
        return 1, "规则层脚本未移植：%s（也没有同名的 .py）" % script.name, 0.0
    return run([PS, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)] + [str(a) for a in args],
               timeout=timeout)


def do_propose(body):
    agent = str(body.get("agent") or "unknown-agent")[:40]
    intent = str(body.get("intent") or "update")
    if intent not in ("create", "update", "delete", "move", "rename"):
        return 400, {"ok": False, "error": "intent 只能是 create/update/delete/move/rename"}
    targets = body.get("targets") or []
    if isinstance(targets, str):
        targets = [t.strip() for t in targets.split(",") if t.strip()]
    if not targets:
        return 400, {"ok": False, "error": "缺 targets"}
    reason = str(body.get("reason") or "")
    if len(reason) < 15:
        return 400, {"ok": False, "error": "reason 至少 15 字：写清为什么改，不然事后没人能判断"}

    with LOCK:
        rc, out, sec = ps(GATE / "propose.ps1",
                          ["-Agent", agent, "-Intent", intent, "-Targets", ",".join(targets), "-Reason", reason])
    m = re.search(r"proposals[\\/]([A-Za-z0-9\-]+)\.json", out)
    pid = m.group(1) if m else None
    decision = {0: "ALLOW", 2: "OWNER", 3: "DENY"}.get(rc, "ERROR")
    res = {"ok": rc in (0, 2, 3), "rc": rc, "decision": decision,
           "proposal_id": pid, "token": pid if rc == 0 else None, "sec": sec,
           "detail": out.strip().splitlines()[-6:]}
    if rc == 0:
        res["next"] = "改完正文后调用 POST /apply，带 token 与 content"
    log({"who": agent, "act": "propose", "rc": rc, "decision": decision,
         "proposal": pid, "targets": targets, "sec": sec})
    return 200, res


def do_owner(body):
    """人确认通道：把一份 OWNER 提案变成可用令牌。只在人在场时调用。"""
    pid = str(body.get("proposal") or "").strip()
    owner = str(body.get("owner") or "").strip()
    if not pid or not owner:
        return 400, {"ok": False, "error": "要给 proposal（提案 id）与 owner（确认人）"}
    safe = re.sub(r"[^A-Za-z0-9\-]", "", pid)
    path = _P.GDATA / "proposals" / ("%s.json" % safe)
    if not path.exists():
        return 400, {"ok": False, "error": "找不到提案：%s" % safe}
    with LOCK:
        rc, out, sec = ps(GATE / "gate.ps1", ["-Proposal", str(path), "-Mode", "enforce", "-Owner", owner])
    decision = {0: "ALLOW", 2: "OWNER", 3: "DENY"}.get(rc, "ERROR")
    res = {"ok": rc in (0, 2, 3), "rc": rc, "decision": decision,
           "token": safe if rc == 0 else None, "sec": sec,
           "detail": out.strip().splitlines()[-6:]}
    log({"who": owner, "act": "owner-confirm", "rc": rc, "decision": decision,
         "proposal": safe, "sec": sec})
    return 200, res


def do_apply(body):
    token = str(body.get("token") or "").strip()
    if not token:
        return 400, {"ok": False, "error": "缺 token"}
    target = body.get("target")
    target = str(target) if target else None

    TMP.mkdir(parents=True, exist_ok=True)
    tmp = TMP / ("payload-%s.tmp" % secrets.token_hex(6))
    try:
        has_payload = False
        if body.get("content") is not None:
            data = str(body.get("content"))
            # 必须 write_bytes：write_text 在 Windows 会把 \n 翻成 \r\n，
            # 落盘后 sha 与调用方算的对不上，账本和正文就此分叉。
            tmp.write_bytes(data.encode("utf-8"))
            has_payload = True
        elif body.get("content_base64"):
            tmp.write_bytes(base64.b64decode(str(body["content_base64"])))
            has_payload = True
        elif body.get("payload"):
            src = Path(str(body["payload"]))
            if not src.exists():
                return 400, {"ok": False, "error": "payload 不存在：%s" % src}
            tmp.write_bytes(src.read_bytes())
            has_payload = True

        args = ["-Token", token]
        if has_payload:
            args += ["-Payload", str(tmp)]
        if target:
            args += ["-Target", target]
        if body.get("move_to"):
            args += ["-MoveTo", str(body["move_to"])]
        with LOCK:
            rc, out, sec = ps(GATE / "apply.ps1", args)
        res = {"ok": rc == 0, "rc": rc, "sec": sec, "detail": out.strip().splitlines()[-4:]}
        log({"who": str(body.get("agent") or "unknown-agent")[:40], "act": "apply",
             "rc": rc, "token": token, "target": target, "move_to": body.get("move_to"),
             "bytes": tmp.stat().st_size if has_payload else 0, "sec": sec})
        return 200, res
    finally:
        try:
            tmp.unlink()
        except OSError:
            pass


def do_audit(body):
    args = ["-Snapshot"] if body.get("snapshot") else []
    if body.get("no_atlas"):
        args.append("-NoAtlas")
    if body.get("no_sys"):
        args.append("-NoSys")
    ap = _P.GDATA / "audit.json"
    before = ap.stat().st_mtime if ap.exists() else None
    # 审计要遍历七个区、7 万个文件，实测 160 秒上下（冷缓存更久）。默认的 180 秒预算对它是个赌博：
    # 一旦被砍，audit.json 不会更新，调用方读到的就是"上一次的清净"，看起来一切正常。
    rc, out, sec = ps(TOOLS / "audit_writes.ps1", args, timeout=900)
    res = {"ok": rc in (0, 5), "rc": rc, "sec": sec, "detail": out.strip().splitlines()}
    fresh = ap.exists() and ap.stat().st_mtime != before
    if ap.exists():
        try:
            res["audit"] = json.loads(ap.read_text(encoding="utf-8"))
        except ValueError:
            pass
    if not fresh:
        # 宁可报"这次没结论"，也不能拿上一次的结论冒充这一次。
        res["ok"] = False
        res["stale"] = True
        res["detail"].append(
            "本次审计没产出新结果（rc=%s，用时 %ss）；下面若带 audit 字段，那是上一次的，不能当本次结论。" % (rc, sec))
    log({"who": str(body.get("agent") or "unknown-agent")[:40], "act": "audit",
         "rc": rc, "snapshot": bool(body.get("snapshot")), "sec": sec})
    return 200, res


def do_watch(body):
    rc, out, sec = run([PY, str(INDEX_C / "watch.py"), "--once"], timeout=300)
    log({"who": str(body.get("agent") or "unknown-agent")[:40], "act": "watch", "rc": rc, "sec": sec})
    return 200, {"ok": rc == 0, "rc": rc, "sec": sec, "detail": out.strip().splitlines()[-3:]}


def do_find(q, zone=None):
    """只查，不重建：索引新鲜度交给 IndexWatch 定时任务和 POST /watch。
    以前这里会顺带触发懒更新，一次 build 几分钟，请求被 60 秒砍掉后返回空——
    调用方看到 rc=0、什么都没有，还以为"库里没有"。"""
    if not q:
        return 400, {"ok": False, "error": "缺 q"}
    args = [q, "--no-refresh"] + (["--zone", zone] if zone else [])
    rc, out, sec = run([PY, str(INDEX_C / "nav.py")] + args, timeout=25)
    lines = out.strip().splitlines()
    res = {"ok": rc == 0 and bool(lines), "rc": rc, "sec": sec, "detail": lines[:60]}
    if not res["ok"]:
        res["error"] = ("检索没跑完或没输出（rc=%s，%.1f 秒）。索引可能正在重建，稍后重试，"
                        "或跑 assetcli watch 手动刷一次。" % (rc, sec))
    return 200, res


def read_status():
    """status.json 是心跳快照（一天一次），里面的索引数字会过时。
    这里现算索引、并把快照的年龄带出去，让读的人知道哪部分旧了。"""
    sp = STATE / "status.json"
    if not sp.exists():
        return {"ok": False, "hint": "还没有 status.json，先跑 asset.cmd heartbeat"}
    d = json.loads(sp.read_text(encoding="utf-8"))
    try:
        age = time.time() - sp.stat().st_mtime
        d["status_age_s"] = int(age)
        d["status_at"] = time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(sp.stat().st_mtime))
    except OSError:
        pass
    try:
        st = json.loads((INDEX / "stamp.json").read_text(encoding="utf-8"))
        at_ts = float(st.get("at_ts") or 0)
        d["index"] = {"files": st.get("files"), "with_summary": st.get("summarized"),
                      "named": st.get("named"), "at": st.get("at"),
                      "age_h": round((time.time() - at_ts) / 3600.0, 2) if at_ts else None,
                      "live": True}
    except Exception:
        pass
    return d


class Handler(BaseHTTPRequestHandler):
    server_version = "asset-scheduler/1.0"

    def _send(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False, indent=2).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _authed(self):
        got = self.headers.get("X-Asset-Key") or ""
        auth = self.headers.get("Authorization") or ""
        if auth.lower().startswith("bearer "):
            got = got or auth[7:].strip()
        return hmac.compare_digest(got, key())

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0:
            return {}
        raw = self.rfile.read(n)
        if not raw:
            return {}
        try:
            return json.loads(raw.decode("utf-8"))
        except ValueError:
            return {}

    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        if u.path == "/health":
            return self._send(200, {"ok": True, "pid": os.getpid(), "uptime_s": int(time.time() - STARTED),
                                    "root": str(ROOT), "port": PORT, "bind": HOST})
        if not self._authed():
            return self._send(401, {"ok": False, "error": "缺 X-Asset-Key 或不对（key 在 service\\state\\sched.key）"})
        q = urllib.parse.parse_qs(u.query)
        if u.path == "/status":
            return self._send(200, read_status())
        if u.path == "/find":
            code, obj = do_find((q.get("q") or [""])[0], (q.get("zone") or [None])[0])
            return self._send(code, obj)
        if u.path == "/log":
            name = (q.get("type") or q.get("name") or ["changes"])[0]
            n = int((q.get("n") or q.get("limit") or ["20"])[0])
            p = LOGS.get(name)
            if not p:
                return self._send(404, {"ok": False, "error": "日志只能是：" + ", ".join(LOGS)})
            try:
                lines = [x for x in Path(p).read_text(encoding="utf-8-sig", errors="replace").splitlines() if x.strip()]
            except OSError:
                lines = []
            return self._send(200, {"ok": True, "type": name, "n": len(lines), "rows": lines[-max(1, n):][::-1]})
        if u.path == "/doc":
            name = (q.get("name") or ["constitution"])[0]
            p = DOCS.get(name)
            if not p:
                return self._send(404, {"ok": False, "error": "文档只能是：" + ", ".join(DOCS)})
            if not Path(p).exists():
                return self._send(404, {"ok": False, "error": "文档不存在：%s" % p})
            return self._send(200, {"ok": True, "name": name, "path": str(p),
                                    "text": Path(p).read_text(encoding="utf-8-sig", errors="replace")})
        return self._send(404, {"ok": False, "error": "没有这个接口", "have": ["/health", "/status", "/find?q=",
                                                                           "POST /propose", "POST /owner", "POST /apply",
                                                                           "POST /audit", "POST /watch",
                                                                           "/log?type=changes", "/doc?name=constitution"]})

    def do_POST(self):
        if not self._authed():
            return self._send(401, {"ok": False, "error": "缺 X-Asset-Key 或不对"})
        p = urllib.parse.urlparse(self.path).path
        body = self._body()
        # 谁从哪台机来：每个写请求都落一行，事后能定位到人和来源 IP。
        try:
            log({"t": time.strftime("%Y-%m-%dT%H:%M:%S"), "ev": "req", "path": p,
                 "peer": self.client_address[0], "agent": str(body.get("agent") or body.get("by") or "")[:80]})
        except Exception:
            pass
        try:
            if p == "/propose":
                return self._send(*do_propose(body))
            if p == "/owner":
                return self._send(*do_owner(body))
            if p == "/apply":
                return self._send(*do_apply(body))
            if p == "/audit":
                return self._send(*do_audit(body))
            if p == "/watch":
                return self._send(*do_watch(body))
            return self._send(404, {"ok": False, "error": "没有这个接口"})
        except Exception as e:
            # 空响应比报错更难查：客户端只看到 connection reset，服务端什么都没有。
            import traceback
            log({"who": "scheduler", "act": "error", "rc": 500, "path": p, "err": str(e)[:300]})
            return self._send(500, {"ok": False, "error": str(e)[:300],
                                    "trace": traceback.format_exc()[-1500:]})


def main():
    STATE.mkdir(parents=True, exist_ok=True)
    k = key()
    try:
        srv = SingleInstanceServer((HOST, PORT), Handler)
    except OSError as e:
        print("already running（端口 %d 被占用：%s）" % (PORT, e))
        return 0
    srv.daemon_threads = True
    PID_FILE.write_text(str(os.getpid()), encoding="utf-8")
    log({"who": "scheduler", "act": "start", "rc": 0, "pid": os.getpid()})
    print("调度器已就绪：http://%s:%d  key=%s" % (HOST, PORT, k))
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        try:
            PID_FILE.unlink()
        except OSError:
            pass
        log({"who": "scheduler", "act": "stop", "rc": 0})
    return 0


if __name__ == "__main__":
    sys.exit(main())