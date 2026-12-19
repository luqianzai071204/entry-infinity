#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""klio.py — 过程库（05.02 · Klio 克利俄）

定位：只记"发生了什么、什么顺序"，不判断"该不该"。事实以 Polaris（01.01-polaris + 05.01-canopus）为准，
本库只做哑巴档案室——删掉它，Polaris 必须照常跑。

三路来源：
  1. 声明式：`klio step "做了什么"`（agent 自己写，最准）
  2. 自动式：`asset` 命令壳每次调用后自动落一条（覆盖所有经 Polaris 的动作）
  3. 回捞式：`klio ingest` 扫 trajectory.jsonl（有就抓，没有就明说没有）

目录：
  data/traces/<trace_id>/events.jsonl   过程流水（脱敏后）
  data/traces/<trace_id>/note.md        收尾必写：目标 / 结果 / 为什么
  data/traces/<trace_id>/index.json     摘要：窗口、来源、关联的 Polaris trace、封存状态
  state/ingest.json                     回捞进度（按文件行号，增量）

留存：原始 7 天 → gzip；90 天后 events 删除，只留 note.md + index.json。
脱敏：口令、token、私钥、AK 一律打码，原始值不落盘。

用法见 `klio -h`。
"""
from __future__ import annotations

import gzip
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

# 旧环境变量兜底（2026-12-16 clio→klio 改名）：CLIO_* 自动映射成 KLIO_*，并提示一次。
for _k in [k for k in list(os.environ) if k.startswith("CLIO_")]:
    _n = "KLIO_" + _k[5:]
    if _n not in os.environ:
        os.environ[_n] = os.environ[_k]
        print("klio：环境变量 %s 已弃用，请改用 %s" % (_k, _n), file=sys.stderr)

ROOT = Path(os.environ.get("KLIO_ROOT") or Path(__file__).resolve().parent)
DATA = ROOT / "data"
TRACES = DATA / "traces"
STATE = ROOT / "state"
INGEST_STATE = STATE / "ingest.json"
_HOME = Path.home()
AS_TRACE_FILE = Path(os.environ.get("KLIO_AS_TRACE") or _HOME / "05.01-canopus/00_ATLAS/gate/data/trace.json")
AS_LEDGER = Path(os.environ.get("KLIO_AS_LEDGER") or _HOME / "05.01-canopus/00_ATLAS/gate/changes.jsonl")
AS_CLI = os.environ.get("KLIO_AS_CLI") or str(_HOME / ".local/bin/asset")

RAW_DAYS = 7           # 原始流水保留天数
KEEP_DAYS = 90         # 压缩后流水保留天数
MAX_FIELD = 600        # 单字段落盘上限（字符）
MAX_EVENTS = 5000      # 单 trace 事件上限，超出后只记计数（防爆）
DEFAULT_SOURCES = "~/.local/share/doubao_cli/agent_mode/*/workspace/.sessions/*/agents/*/system/trajectory.jsonl"
DSH_HOME = Path(os.environ.get("KLIO_DSH_HOME") or _HOME / "entry-infinity/.dsh")
DSH_DAYS = 14          # dsh 会话只回捞最近 N 天有改动的
DSH_MIN_BYTES = 8192   # 小于此体积的会话（空壳/仅标题）跳过


# ---------------- 基础 ----------------
def now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S%z")


def now_stamp() -> str:
    return time.strftime("%Y%m%d-%H%M")


def ensure():
    for d in (DATA, TRACES, STATE):
        d.mkdir(parents=True, exist_ok=True)


def clean_label(s: str) -> str:
    s = re.sub(r"[^\w\u4e00-\u9fa5-]+", "", s or "")
    return (s or "sess")[:12]


def read_json(p: Path, default=None):
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default if default is not None else {}


def write_json(p: Path, obj):
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(p.suffix + ".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(p)


# ---------------- 脱敏 ----------------
REDACTORS = [
    (re.compile(r"(?i)(pass(?:word|wd)?|pwd|token|secret|api[_-]?key|access[_-]?key|otp|验证码)\s*([=:：])\s*(\S+)"),
     r"\1\2«红»"),
    (re.compile(r"\bsk-[A-Za-z0-9_\-]{12,}"), "sk-«红»"),
    (re.compile(r"\bghp_[A-Za-z0-9]{20,}"), "ghp_«红»"),
    (re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}"), "github_pat_«红»"),
    (re.compile(r"\bAKIA[0-9A-Z]{16}\b"), "AKIA«红»"),
    (re.compile(r"(?i)authorization:\s*bearer\s+\S+"), "Authorization: Bearer «红»"),
    (re.compile(r"(?i)-{5}BEGIN [A-Z ]*PRIVATE KEY-{5}[\s\S]*?-{5}END [A-Z ]*PRIVATE KEY-{5}"), "«私钥»"),
    (re.compile(r"(?i)\bssh-(?:rsa|ed25519)\s+AAAA[A-Za-z0-9+/=]{20,}"), "«公钥体»"),
    (re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b(?!\.md)"), "«邮箱»"),
]


def redact(s: str) -> str:
    if not s:
        return ""
    if len(s) > MAX_FIELD * 4:          # 先截断再正则，避免大文本拖慢
        s = s[: MAX_FIELD * 4] + "…"
    for rx, rep in REDACTORS:
        s = rx.sub(rep, s)
    return s[:MAX_FIELD]


PATH_RX = re.compile(r"(%s/[^\s'\"`;|&)<>]+|(?:0[0-9]_|1[0-9]_)[A-Za-z0-9_\u4e00-\u9fa5]+/[^\s'\"`;|&)<>]*)" % re.escape(str(_HOME)))


def extract_paths(s: str):
    out, seen = [], set()
    for m in PATH_RX.finditer(s or ""):
        p = m.group(1).rstrip(".,:：")
        if p and p not in seen:
            seen.add(p)
            out.append(p)
        if len(out) >= 12:
            break
    return out


# ---------------- 当前 trace ----------------
def as_trace() -> dict:
    return read_json(AS_TRACE_FILE, {}) or {}


def cur_id(fallback_new=False) -> str:
    tid = os.environ.get("KLIO_TRACE") or (as_trace() or {}).get("id")
    if tid:
        return str(tid)
    if fallback_new:
        p = new_trace("sess", quiet=True)
        return p["id"]
    return ""


def trace_dir(tid: str) -> Path:
    return TRACES / tid


def new_trace(label: str = "sess", quiet=False) -> dict:
    """转给 Polaris 发号（单一真相），失败才本地兜底。"""
    ensure()
    label = clean_label(label)
    info = {}
    if Path(AS_CLI).exists():
        try:
            r = subprocess.run([AS_CLI, "trace", "--new", "--label", label],
                               capture_output=True, text=True, timeout=30)
            if r.returncode == 0:
                try:
                    info = json.loads(r.stdout.strip().splitlines()[-1])
                except ValueError:
                    info = {}
        except (OSError, subprocess.TimeoutExpired):
            info = {}
    tid = str(info.get("id") or ("%s-%s" % (now_stamp(), label)))
    d = trace_dir(tid)
    n = 1
    while d.exists():
        n += 1
        tid = "%s-%s-%d" % (now_stamp(), label, n)
        d = trace_dir(tid)
    d.mkdir(parents=True, exist_ok=True)
    idx = {
        "id": tid, "label": label, "kind": "declared",
        "started": info.get("started") or now_iso(),
        "sealed": False, "sources": ["declared"],
        "events": 0, "as_trace": tid if info else None,
    }
    write_json(d / "index.json", idx)
    (d / "events.jsonl").touch()
    if not quiet:
        print(json.dumps({"id": tid, "dir": str(d)}, ensure_ascii=False))
    return {"id": tid, "dir": str(d)}


# ---------------- 事件写入 ----------------
def append(tid: str, ev: dict) -> bool:
    d = trace_dir(tid)
    if not d.exists():
        d.mkdir(parents=True, exist_ok=True)
        write_json(d / "index.json", {"id": tid, "started": now_iso(), "sealed": False,
                                      "kind": "declared", "events": 0, "sources": ["declared"]})
    idx = read_json(d / "index.json", {})
    n = int(idx.get("events") or 0)
    if n >= MAX_EVENTS:
        if n == MAX_EVENTS:
            with (d / "events.jsonl").open("a", encoding="utf-8") as f:
                f.write(json.dumps({"seq": n + 1, "ts": now_iso(), "kind": "cap",
                                    "note": "超过 %d 条，后续只累计不落明细" % MAX_EVENTS},
                                   ensure_ascii=False) + "\n")
        idx["events"] = n + 1
        idx["last"] = now_iso()
        write_json(d / "index.json", idx)
        return False
    ev.setdefault("seq", n + 1)
    ev.setdefault("ts", now_iso())
    ev.setdefault("trace", tid)
    with (d / "events.jsonl").open("a", encoding="utf-8") as f:
        f.write(json.dumps(ev, ensure_ascii=False) + "\n")
    idx.update({"events": n + 1, "last": ev["ts"]})
    if ev.get("kind") == "asset":
        idx["asset_calls"] = int(idx.get("asset_calls") or 0) + 1
    write_json(d / "index.json", idx)
    return True


def cmd_step(a):
    tid = cur_id(fallback_new=True)
    ev = {
        "kind": a.get("kind") or "note",
        "note": redact(a.get("text") or ""),
    }
    if a.get("cmd"):
        ev["cmd"] = redact(a["cmd"])
        ev["paths"] = extract_paths(a["cmd"])
    if a.get("exit") is not None:
        ev["exit"] = int(a["exit"])
    if a.get("path"):
        ev["paths"] = [x for x in str(a["path"]).split(",") if x]
    if a.get("src"):
        ev["src"] = a["src"]
    ok = append(tid, ev)
    if not a.get("quiet"):
        print("%s %s" % ("+" if ok else "·", tid))
    return 0


# ---------------- 读取 ----------------
def iter_events(d: Path):
    p = d / "events.jsonl"
    if p.exists():
        for line in p.read_text(encoding="utf-8", errors="replace").splitlines():
            line = line.strip()
            if line.startswith("{"):
                try:
                    yield json.loads(line)
                except ValueError:
                    continue
    gz = d / "events.jsonl.gz"
    if gz.exists():
        with gzip.open(gz, "rt", encoding="utf-8", errors="replace") as f:
            for line in f:
                line = line.strip()
                if line.startswith("{"):
                    try:
                        yield json.loads(line)
                    except ValueError:
                        continue


def list_traces(n=20):
    out = []
    for d in TRACES.iterdir() if TRACES.exists() else []:
        if not d.is_dir():
            continue
        idx = read_json(d / "index.json", {})
        idx.setdefault("id", d.name)
        idx["mtime"] = d.stat().st_mtime
        out.append(idx)
    out.sort(key=lambda x: x["mtime"], reverse=True)
    return out[:n]


def cmd_list(a):
    rows = list_traces(int(a.get("n") or 20))
    if not rows:
        print("（还没有任何 trace）")
        return 0
    for r in rows:
        flag = "封" if r.get("sealed") else "开"
        print("%-26s %s %5s 条  %s" % (r["id"], flag, r.get("events", "?"), (r.get("label") or "")[:16]))
    return 0


def cmd_show(a):
    tid = a.get("id") or "last"
    if tid == "last":
        rows = list_traces(1)
        if not rows:
            print("没有 trace")
            return 5
        tid = rows[0]["id"]
    d = trace_dir(tid)
    if not d.exists():
        print("没有这个 trace：%s" % tid)
        return 5
    idx = read_json(d / "index.json", {})
    print("== %s  %s" % (tid, "已封存" if idx.get("sealed") else "未封存"))
    if idx.get("window"):
        print("   窗口：%s → %s" % (idx["window"][0], idx["window"][1]))
    if idx.get("as_trace") and idx["as_trace"] != tid:
        print("   关联 Polaris trace：%s" % idx["as_trace"])
    note = d / "note.md"
    if note.exists():
        print("-- note.md --")
        print(note.read_text(encoding="utf-8").strip()[:2000])
    n = int(a.get("n") or 40)
    evs = list(iter_events(d))
    for ev in evs[-n:]:
        head = ev.get("cmd") or ev.get("note") or ""
        extra = ""
        if ev.get("exit") not in (None, 0):
            extra = " [exit %s]" % ev["exit"]
        print("%4s %-8s %s%s" % (ev.get("seq", ""), ev.get("kind", ""), redact(head)[:150], extra))
    return 0


# ---------------- 封存 ----------------
NOTE_TPL = """# {tid}

## 目标
（这次要解决什么）

## 做了什么
（按顺序，三到八条）

## 结果
（成功/失败/遗留；有 commit 就写 commit）

## 为什么这么选
（关键取舍与放弃的方案）
"""


def cmd_seal(a):
    tid = cur_id()
    if not tid:
        print("当前没有 trace，先跑 klio new --label X")
        return 5
    d = trace_dir(tid)
    d.mkdir(parents=True, exist_ok=True)
    note = d / "note.md"
    body = a.get("note")
    if a.get("file"):
        body = Path(a["file"]).read_text(encoding="utf-8")
    if not body:
        if note.exists():
            print("note.md 已存在，未覆盖：%s" % note)
        else:
            note.write_text(NOTE_TPL.format(tid=tid), encoding="utf-8")
            print("已生成模板，请补完：%s" % note)
            return 0
    else:
        note.write_text(redact(body) if len(body) < 200 else body, encoding="utf-8")
        print("已写 note：%s" % note)
    idx = read_json(d / "index.json", {})
    filled = len(re.sub(r"\s|（.*?）|#|\-", "", note.read_text(encoding="utf-8")))
    idx["sealed"] = filled >= 30
    idx["sealed_at"] = now_iso() if idx["sealed"] else None
    idx["note_chars"] = filled
    write_json(d / "index.json", idx)
    if not idx["sealed"]:
        print("（note 内容不足 30 字，先不算封存）")
    return 0


# ---------------- 回捞轨迹 ----------------
def sources():
    import glob as _glob
    pat = os.environ.get("KLIO_SOURCES") or DEFAULT_SOURCES
    return [Path(x) for x in sorted(_glob.glob(os.path.expanduser(pat), recursive=True))]


def ingest_trajectory():
    ensure()
    st = read_json(INGEST_STATE, {})
    files = sources()
    if not files:
        print("没有发现 trajectory.jsonl（框架会清理旧会话，属正常）")
        return 0
    total = 0
    for f in files:
        key = str(f)
        try:
            size = f.stat().st_size
        except OSError:
            continue
        old = st.get(key) or {}
        if old.get("size") == size:
            continue
        # 会话目录名当标签：.../sessions/<sid>/agents/<aid>/system/trajectory.jsonl
        parts = f.parts
        sid = parts[-5] if len(parts) >= 5 else "sess"
        aid = parts[-3] if len(parts) >= 3 else "agent"
        tid = "raw-%s-%s" % (clean_label(sid)[-8:], clean_label(aid)[-6:])
        d = trace_dir(tid)
        d.mkdir(parents=True, exist_ok=True)
        idx = read_json(d / "index.json", {})
        if not idx:
            idx = {"id": tid, "kind": "ingest", "label": "轨迹回捞",
                   "started": now_iso(), "sealed": False, "sources": ["trajectory"],
                   "events": 0, "source_file": key, "window": [now_iso(), now_iso()]}
        skip = int(old.get("lines") or 0)
        lines = f.read_text(encoding="utf-8", errors="replace").splitlines()
        added = 0
        pending = None
        for i, line in enumerate(lines):
            if i < skip:
                continue
            line = line.strip()
            if not line.startswith("{"):
                continue
            try:
                rec = json.loads(line)
            except ValueError:
                continue
            role = rec.get("role")
            if role == "assistant":
                for call in rec.get("tool_calls") or []:
                    fn = (call.get("function") or {})
                    args = fn.get("arguments")
                    if isinstance(args, (dict, list)):
                        args = json.dumps(args, ensure_ascii=False)
                    ev = {"kind": fn.get("name") or "tool", "cmd": redact(str(args or "")),
                          "paths": extract_paths(str(args or "")), "src": "trajectory"}
                    append(tid, ev)
                    added += 1
                    pending = ev
                txt = rec.get("content")
                if isinstance(txt, str) and txt.strip():
                    append(tid, {"kind": "say", "note": redact(txt.strip()),
                                 "src": "trajectory"})
                    added += 1
            elif role == "tool":
                content = rec.get("content") or ""
                m = re.search(r"exited with code (\d+)", content[:400])
                ev = {"kind": "result", "src": "trajectory",
                      "note": redact(content[:300]),
                      "exit": int(m.group(1)) if m else None}
                append(tid, ev)
                added += 1
                pending = None
            elif role == "user":
                append(tid, {"kind": "user", "note": redact(str(rec.get("content") or "")),
                             "src": "trajectory"})
                added += 1
        st[key] = {"size": size, "lines": len(lines), "at": now_iso(), "trace": tid}
        write_json(INGEST_STATE, st)
        idx["events"] = int(idx.get("events") or 0) + added
        idx.setdefault("window", [now_iso(), now_iso()])[1] = now_iso()
        write_json(d / "index.json", idx)
        total += added
        print("回捞 %s → %s（+%d 条）" % (f.parent.parent.name, tid, added))
    if total == 0:
        print("轨迹没有新增内容")
    return total


# ---------------- 回捞 dsh（DeepSeekHarness）会话 ----------------
def _iso_ms(ms):
    try:
        return time.strftime("%Y-%m-%dT%H:%M:%S%z", time.localtime(int(ms) / 1000))
    except (TypeError, ValueError):
        return now_iso()


def _flat_text(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        out = []
        for c in content:
            if isinstance(c, dict):
                t = c.get("text")
                if not isinstance(t, str):
                    t = _flat_text(c.get("content"))
                if t:
                    out.append(t)
        return "\n".join(out)
    if isinstance(content, dict):
        return _flat_text(content.get("content") or content.get("text") or "")
    return ""


def _skip_injected(text):
    s = (text or "").lstrip()
    for head in ("<system-reminder>", "<available_skills>", "[MNEMON]", "MNEMON",
                 "Time sampled while preparing", "Browser time zone",
                 "Current working directory", "Current DSH file policy",
                 "A skill is a reusable", "Approval prompts are disabled"):
        if s.startswith(head):
            return True
    return False


def _code_command(code):
    """从 dsh 的 run_code 片段里抠出真正的 shell 命令，抠不到就返回空。"""
    m = re.search(r"command:\s*(['\"`])((?:\\.|(?!\1).)*)\1", code or "", re.S)
    if not m:
        return ""
    s = m.group(2)
    try:
        return bytes(s, "utf-8").decode("unicode_escape")
    except (UnicodeDecodeError, ValueError):
        return s


def dsh_files(days=None, min_bytes=None):
    days = int(days or DSH_DAYS)
    min_bytes = int(min_bytes or DSH_MIN_BYTES)
    root = DSH_HOME / "sessions"
    out = []
    if not root.exists():
        return out
    cutoff = time.time() - days * 86400
    for f in root.glob("*/*/session.v4.jsonl.zstd"):
        try:
            st = f.stat()
        except OSError:
            continue
        if st.st_size < min_bytes or st.st_mtime < cutoff:
            continue
        out.append(f)
    return sorted(out, key=lambda p: p.stat().st_mtime)


def _decompress(path: Path, timeout=120):
    try:
        r = subprocess.run(["zstd", "-dc", "--", str(path)],
                           capture_output=True, timeout=timeout)
        if r.returncode == 0:
            return r.stdout.decode("utf-8", "replace")
    except (OSError, subprocess.TimeoutExpired):
        pass
    return ""


def _dsh_map(rec):
    """把 dsh 一条会话记录翻译成 klio 事件（不认识的就丢，不猜）。"""
    t = rec.get("type") or ""
    d = rec.get("data") or {}
    ts = _iso_ms(rec.get("time"))
    if t == "user/message":
        txt = _flat_text(d.get("content"))
        if not txt.strip() or _skip_injected(txt):
            return None
        return {"kind": "user", "note": redact(txt.strip()), "src": "dsh", "ts": ts}
    if t == "assistant/message":
        msg = d.get("message") if isinstance(d.get("message"), dict) else d
        parts, think = [], []
        for c in msg.get("content") or []:
            if not isinstance(c, dict):
                continue
            txt = c.get("text")
            if not isinstance(txt, str) or not txt.strip():
                continue
            if c.get("type") == "reasoning":
                think.append(txt.strip())
            elif c.get("type") == "text":
                parts.append(txt.strip())
        if parts:
            return {"kind": "say", "note": redact("\n".join(parts)), "src": "dsh", "ts": ts}
        if think:
            return {"kind": "think", "note": redact(" ".join(think)[:300]), "src": "dsh", "ts": ts}
        return None
    if t == "tool/call":
        name = d.get("name") or "tool"
        raw = d.get("arguments")
        if isinstance(raw, str):
            try:
                parsed = json.loads(raw)
            except ValueError:
                parsed = {}
        elif isinstance(raw, dict):
            parsed = raw
        else:
            parsed = {}
        desc = str(parsed.get("description") or "")
        code = str(parsed.get("code") or "")
        body = parsed.get("command") or _code_command(code) or code or parsed.get("path") or \
            parsed.get("query") or raw
        body = str(body or "")
        kind = "write" if re.search(r"(?i)write|edit|patch|create|delete|rename|move|chmod", name) else \
            ("cmd" if re.search(r"(?i)bash|shell|exec|run_code", name) else "tool")
        note = ("%s %s" % (name, desc)).strip()
        return {"kind": kind, "tool": name, "note": redact(note),
                "cmd": redact(body).replace("\n", "⏎"),
                "paths": extract_paths(body + " " + str(raw or "")),
                "src": "dsh", "ts": ts}
    if t == "tool/result":
        txt = _flat_text((d.get("message") or {}).get("content") or d.get("content"))
        m = re.search(r"exited with code (\d+)", txt[:600])
        if not m and not re.search(r"(?i)\b(error|failed|exception)\b", txt[:300]):
            return None
        code = int(m.group(1)) if m else None
        return {"kind": "err" if code not in (None, 0) else "result",
                "note": redact(txt.strip()[:300]), "exit": code, "src": "dsh", "ts": ts}
    if t in ("permission/preset", "sandbox/mode", "approval/policy",
             "agent-preset/selected", "team/mode"):
        val = ", ".join("%s=%s" % (k, v) for k, v in d.items() if isinstance(v, (str, int, bool)))
        return {"kind": "boot", "note": redact("%s %s" % (t, val)), "src": "dsh", "ts": ts}
    return None


def ingest_dsh(a):
    ensure()
    files = dsh_files(a.get("days"), a.get("min-bytes"))
    if not files:
        print("dsh：最近 %d 天没有够格的会话（空壳会被跳过）" % DSH_DAYS)
        return 0
    st = read_json(INGEST_STATE, {})
    total = 0
    for f in files:
        key = "dsh:" + str(f)
        try:
            size = f.stat().st_size
        except OSError:
            continue
        old = st.get(key) or {}
        if old.get("size") == size:
            continue                      # 压缩包没变，跳过（省解压）
        raw = _decompress(f)
        if not raw:
            print("dsh：解压失败，跳过 %s" % f.parent.name)
            continue
        recs = []
        for line in raw.splitlines():
            line = line.strip()
            if not line.startswith("{"):
                continue
            try:
                recs.append(json.loads(line))
            except ValueError:
                continue
        if not recs:
            continue
        head = recs[0] if recs[0].get("type") == "session" else {}
        sid = str(head.get("id") or f.parent.name)
        short = re.sub(r"^session-", "", sid)[:6]
        cwd = str(head.get("cwd") or "")
        created = head.get("createdAt") or 0
        stamp = time.strftime("%Y%m%d-%H%M", time.localtime(int(created) / 1000)) if created \
            else time.strftime("%Y%m%d-%H%M", time.localtime(f.stat().st_mtime))
        tid = "dsh-%s-%s-%s" % (stamp, clean_label(Path(cwd).name or "dsh"), short)
        d = trace_dir(tid)
        d.mkdir(parents=True, exist_ok=True)
        idx = read_json(d / "index.json", {})
        if not idx:
            idx = {"id": tid, "kind": "ingest", "label": "dsh 会话回捞",
                   "started": _iso_ms(created) if created else now_iso(),
                   "sealed": False, "sources": ["dsh"], "events": 0,
                   "source_file": str(f), "cwd": cwd,
                   "window": [_iso_ms(created) if created else now_iso(), now_iso()]}
        else:
            idx.setdefault("sources", ["dsh"])
            if "dsh" not in idx["sources"]:
                idx["sources"].append("dsh")
            idx.setdefault("cwd", cwd)
        skip_seq = int(old.get("seq") or -1)
        added = 0
        for rec in recs:
            seq = rec.get("seq")
            if isinstance(seq, int) and seq <= skip_seq:
                continue
            ev = _dsh_map(rec)
            if not ev:
                continue
            append(tid, ev)
            added += 1
        st[key] = {"size": size, "seq": max([r.get("seq") for r in recs
                                            if isinstance(r.get("seq"), int)] or [skip_seq]),
                   "at": now_iso(), "trace": tid, "source": "dsh"}
        write_json(INGEST_STATE, st)
        idx["events"] = int(idx.get("events") or 0) + added
        idx.setdefault("window", [now_iso(), now_iso()])[1] = now_iso()
        write_json(d / "index.json", idx)
        total += added
        if added:
            print("dsh %s → %s（+%d 条）" % (short, tid, added))
    if total == 0:
        print("dsh：没有新增内容")
    return total


def cmd_ingest(a):
    src = str(a.get("source") or "all")
    total = 0
    if src in ("all", "traj", "trajectory"):
        total += ingest_trajectory()
    if src in ("all", "dsh"):
        total += ingest_dsh(a)
    print("本次新增 %d 条" % total)
    return 0


# ---------------- 留存 ----------------
def cmd_gc(a):
    raw_days = int(a.get("days") or RAW_DAYS)
    keep_days = int(a.get("keep") or KEEP_DAYS)
    now = time.time()
    gz_n = rm_n = 0
    for d in TRACES.iterdir() if TRACES.exists() else []:
        if not d.is_dir():
            continue
        idx = read_json(d / "index.json", {})
        age_days = (now - d.stat().st_mtime) / 86400
        ev = d / "events.jsonl"
        if ev.exists() and age_days > raw_days and not (d / "events.jsonl.gz").exists():
            with ev.open("rb") as fi, gzip.open(d / "events.jsonl.gz", "wb") as fo:
                shutil.copyfileobj(fi, fo)
            ev.unlink()
            gz_n += 1
        if age_days > keep_days:
            gz = d / "events.jsonl.gz"
            if gz.exists():
                gz.unlink()
                rm_n += 1
            if not (d / "note.md").exists() and idx.get("kind") != "declared":
                shutil.rmtree(d, ignore_errors=True)
    print("压缩 %d 份原始流水；清理 %d 份过期压缩包（门槛 %d 天 / %d 天）" % (gz_n, rm_n, raw_days, keep_days))
    return 0


# ---------------- 与 Polaris 合流 ----------------
def cmd_trace(a):
    tid = a.get("id") or cur_id()
    if not tid:
        print("没有 trace id")
        return 5
    print("== Polaris 事实（changes.jsonl）==")
    n = 0
    if AS_LEDGER.exists():
        for line in AS_LEDGER.read_text(encoding="utf-8", errors="replace").splitlines():
            if '"trace": "%s"' % tid in line or '"trace":"%s"' % tid in line:
                try:
                    r = json.loads(line)
                except ValueError:
                    continue
                tgt = r.get("target") or r.get("dest") or ""
                if not tgt:
                    for t in r.get("targets") or []:
                        tgt += (t.get("target") or "") + " "
                print("  %s %-10s %-6s %s" % (r.get("ts", "")[5:19], r.get("event") or r.get("decision") or "",
                                              r.get("id", ""), tgt.strip()[:90]))
                n += 1
    if n == 0:
        print("  （这一 trace 名下没有账目记录）")
    print("== Klio 过程 ==")
    hits = [r for r in list_traces(200) if r.get("id") == tid or r.get("as_trace") == tid]
    if not hits:
        print("  （没有过程记录；先 klio new 再用 klio step 记录，或事后 klio ingest）")
    for r in hits:
        d = trace_dir(r["id"])
        for ev in list(iter_events(d))[-15:]:
            print("  %-8s %s" % (ev.get("kind", ""), (ev.get("cmd") or ev.get("note") or "")[:110]))
    note = trace_dir(tid) / "note.md"
    if note.exists():
        print("== note.md ==")
        print(note.read_text(encoding="utf-8").strip()[:1200])
    return 0


def cmd_grep(a):
    """跨所有 trace 搜关键词（给别的 AI 按线索倒查用）。"""
    kw = str(a.get("text") or "").strip().lower()
    if not kw:
        print("用法：klio grep <关键词> [-n 20]")
        return 2
    limit = int(a.get("n") or 20)
    hits = 0
    for r in list_traces(1000):
        for ev in iter_events(trace_dir(r["id"])):
            blob = "%s %s %s" % (ev.get("kind", ""), ev.get("note", ""), ev.get("cmd", ""))
            if kw in blob.lower():
                body = (ev.get("cmd") or ev.get("note") or "").replace("\n", " ")
                print("%-26s %-6s %s" % (r["id"], ev.get("kind", ""), body[:110]))
                hits += 1
                if hits >= limit:
                    return 0
    if not hits:
        print("没有匹配：%s" % a.get("text"))
    return 0


def cmd_doctor(a):
    ensure()
    rows = list_traces(5)
    print("过程库：%s" % ROOT)
    print("  trace 数：%d" % len(list(TRACES.iterdir())))
    print("  当前 Polaris trace：%s" % ((as_trace() or {}).get("id") or "（未设）"))
    print("  Polaris 账：%s" % ("在位" if AS_LEDGER.exists() else "缺失"))
    st = read_json(INGEST_STATE, {})
    print("  回捞源：trajectory %d 个 / dsh 会话 %d 个（%d 个有进度）"
          % (len(sources()), len(dsh_files()), len(st)))
    for r in rows:
        print("  · %-26s %s %s 条" % (r["id"], "封" if r.get("sealed") else "开", r.get("events", 0)))
    return 0


# ---------------- CLI ----------------
USAGE = """klio —— 过程库（只记过程，不判对错）

  klio new [--label 窗口C]          跟 Polaris 领号，开一条新 trace
  klio now                          当前 trace
  klio step "说明" [--cmd "..."] [--exit 0] [--kind note|cmd|write|err]
  klio list [-n 20]                 最近 traces
  klio show [id|last] [-n 40] [--events]
  klio seal [--note "..."] [--file f]   写 note.md（目标/做法/结果/为什么）
  klio ingest [--source all|traj|dsh] [--days 14] [--min-bytes 8192]
                                    回捞 trajectory.jsonl 与 dsh 会话（增量）
  klio grep "关键词" [-n 20]         跨全部 trace 搜（别的 AI 按线索倒查）
  klio gc [--days 7] [--keep 90]    压缩/清理
  klio trace [id]                   Polaris 事实 + 本库过程合并看
  klio doctor
"""


def main(argv):
    if not argv or argv[0] in ("-h", "--help", "help"):
        print(USAGE)
        return 0
    cmd, rest = argv[0], argv[1:]
    a = {}
    i = 0
    while i < len(rest):
        t = rest[i]
        if t.startswith("--"):
            k = t.lstrip("-")
            if i + 1 < len(rest) and not rest[i + 1].startswith("--"):
                a[k] = rest[i + 1]
                i += 2
            else:
                a[k] = True
                i += 1
        else:
            a.setdefault("text", t)
            i += 1
    fn = {"new": lambda a: new_trace(a.get("label") or "sess"),
          "now": lambda a: (print(cur_id() or "（未设）") or 0),
          "step": cmd_step, "list": cmd_list, "show": cmd_show, "seal": cmd_seal,
          "ingest": cmd_ingest, "gc": cmd_gc, "trace": cmd_trace,
          "grep": cmd_grep, "doctor": cmd_doctor}.get(cmd)
    if cmd == "new":
        new_trace(a.get("label") or "sess")
        return 0
    if not fn:
        print(USAGE)
        return 2
    return fn(a)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
