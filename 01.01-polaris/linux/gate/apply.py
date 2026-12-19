#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""apply.py — 令牌消费方（POSIX 版，行为对齐 apply.ps1）

验令牌 → 核 rules.json 指纹 → 核过期 → 单次消费 → 落盘/搬移/弃置 → 记账。

用法：
  python3 apply.py -Token <approval id> -Payload <暂存文件绝对路径> [-Target <相对库根路径>]
  python3 apply.py -Token <approval id> -Target <相对路径> -MoveTo <新相对路径>
  python3 apply.py -Token <approval id> -Target <相对路径>          # delete：弃置到 TRASH
  [-Agent 名字] [-DryRun]

退出码：0 已写入　2 令牌不可用（过期/指纹不符/目标不在令牌内）　3 已消费或校验失败
"""
import hashlib
import json
import os
import re
import shutil
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gate_core as G

USAGE = """apply.py —— 令牌消费方（唯一按规矩写文件的入口）

  python3 apply.py -Token <approval id> -Payload <暂存文件绝对路径> [-Target <相对库根路径>]
  python3 apply.py -Token <approval id> -Target <相对路径> -MoveTo <新相对路径>

  -Target  令牌里有多个目标时必填；只有一个目标时可省
  -MoveTo  仅 move/rename：新路径（必须也在令牌 targets 里）
  -DryRun  只验令牌、不写盘
  delete 不需要 -Payload：会弃置到 TRASH/<日期>-<理由>/<原路径>，不真删。
"""


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def parse_iso(s: str):
    s = str(s).strip()
    s = re.sub(r"\.\d+", "", s)
    m = re.match(r"^(.*[+-]\d{2})(\d{2})$", s)
    if m:
        s = m.group(1) + ":" + m.group(2)
    s = s.replace("Z", "+00:00")
    d = datetime.fromisoformat(s)
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def size_of(p: Path) -> int:
    if p.is_file():
        return p.stat().st_size
    total = 0
    for r, _, files in os.walk(p):
        for f in files:
            try:
                total += os.path.getsize(os.path.join(r, f))
            except OSError:
                pass
    return total


def inside(root: Path, p: Path) -> bool:
    try:
        Path(os.path.normpath(str(p))).relative_to(Path(os.path.normpath(str(root))))
        return True
    except ValueError:
        return False


def main(argv):
    a = G.parse_args(argv)
    token = str(a.get("token") or "")
    payload = str(a.get("payload") or "")
    target_arg = str(a.get("target") or "")
    move_to = str(a.get("moveto") or "")
    agent = str(a.get("agent") or "").strip() or "main-agent"
    if a.get("help") or (not token and not payload and not move_to):
        print(USAGE)
        return 0
    if not token:
        print("缺 -Token（gate 签发的那串 id）")
        return 3

    rules = G.load_rules()
    root = Path(rules["root"]).resolve()
    now = datetime.now().astimezone()

    ap_path = G.APPROVALS / ("%s.json" % token)
    if not ap_path.exists():
        print("令牌不存在：%s" % token)
        print("  enforce 模式下，ALLOW 才会签发 approval；record 模式不签发。")
        return 2
    ap = json.loads(ap_path.read_text(encoding="utf-8-sig"))

    cur_sha = G.rules_sha()
    if ap.get("rules_sha") != cur_sha:
        print("令牌失效：rules.json 已变更（令牌 %s / 当前 %s）"
              % (str(ap.get("rules_sha"))[:8], cur_sha[:8]))
        print("  规则变了就得重新提案——这是设计，不是故障。")
        return 2

    try:
        expires = parse_iso(ap["expires"])
    except Exception as e:
        print("令牌过期字段无法解析：%s（%s）" % (ap.get("expires"), e))
        return 2
    if now > expires:
        print("令牌已过期：%s" % ap.get("expires"))
        return 2

    targets = [G.norm(t) for t in (ap.get("targets") or [])]
    applied = [G.norm(t) for t in (ap.get("applied") or [])]
    pending = [t for t in targets if t not in applied]

    if target_arg:
        want = G.norm(target_arg).strip().strip("/")
        hit = [t for t in pending if t.lower() == want.lower()]
        if not hit:
            print("目标不在令牌内（或已消费）：%s" % want)
            print("  令牌待消费目标：" + ("、".join(pending) if pending else "（无，全部已消费）"))
            return 2
        target = hit[0]
    else:
        if not pending:
            print("令牌已全部消费完：%s" % token)
            return 3
        if len(pending) > 1:
            print("令牌含 %d 个目标，必须用 -Target 指定本次写哪一个：" % len(pending))
            for t in pending:
                print("  %s" % t)
            return 2
        target = pending[0]

    intent = str(ap.get("intent") or "update")
    is_move = intent in ("delete", "move", "rename")
    pay_sha = "-"
    size = 0
    src = root / target

    if not is_move:
        if not payload:
            print("动作 %s 需要 -Payload（要写入的正文文件，绝对路径）" % intent)
            return 3
        pf = Path(payload)
        if not pf.exists():
            print("找不到 -Payload：%s" % payload)
            return 3
        pf = pf.resolve()
        if inside(root, pf):
            print("暂存文件不能放在库里（否则它自己成了一次未走门的写入）：%s" % pf)
            return 3
        size = pf.stat().st_size
        pay_sha = sha256(pf)
        dest = root / target
        dest_rel = target
    else:
        if not src.exists():
            print("源不存在：%s" % target)
            return 3
        if intent == "delete":
            why = str(ap.get("reason") or "")
            slug = re.sub(r'[\\/:*?"<>|\s]+', "-", why).strip("-")
            slug = slug[:24] or "no-reason"
            dest_rel = "TRASH/%s-%s/%s" % (time.strftime("%Y%m%d-%H%M%S"), slug, target)
        else:
            if not move_to:
                print("动作 %s 需要 -MoveTo <相对库根的新路径>" % intent)
                return 3
            dest_rel = G.norm(move_to).strip().strip("/")
            if dest_rel.lower() not in [t.lower() for t in targets]:
                print("新路径不在令牌内：%s" % dest_rel)
                print("  提案时把新旧路径都写进 -Targets（逗号分隔），令牌才覆盖这次搬移。")
                return 2
        dest = root / dest_rel
        size = size_of(src)
        if intent != "delete":
            pay_sha = sha256(src) if src.is_file() else "-"

    if not inside(root, dest):
        print("目标越界：%s" % target)
        return 3

    if a.get("dryrun"):
        if is_move:
            print("DryRun 通过：%s %s → %s" % (intent, target, dest_rel))
        else:
            print("DryRun 通过：令牌可用，目标 %s，正文 %.1f KB" % (target, size / 1024))
        return 0

    if is_move and dest.exists():
        print("目标已存在，拒绝覆盖：%s" % dest_rel)
        return 3
    dest.parent.mkdir(parents=True, exist_ok=True)
    if is_move:
        # 同一文件系统内 rename 是原子的；跨盘才退化 copy+del
        shutil.move(str(src), str(dest))
    else:
        shutil.copy2(str(pf), str(dest))

    done = applied + [target]
    if is_move and intent != "delete":
        done.append(dest_rel)
    ap["applied"] = done
    ap["last_apply_at"] = G.now_iso()
    if not [t for t in targets if t not in done]:
        ap["used_at"] = G.now_iso()
    ap_path.write_text(json.dumps(ap, ensure_ascii=False, indent=2), encoding="utf-8")

    entry = {
        "ts": G.now_iso(), "id": token, "agent": agent, "event": "applied",
        "trace": G.trace_now(), "action": intent,
        "target": dest_rel if (is_move and intent != "delete") else target,
        "bytes": size, "sha256": pay_sha,
    }
    if is_move:
        entry["src"] = target
        entry["dest"] = dest_rel
    with G.LOG.open("a", encoding="utf-8") as f:
        f.write(json.dumps(entry, ensure_ascii=False) + "\n")

    # M0 闭环：落盘动作反向写 Klio 过程流（fail-open，不阻断落盘）
    klio_kind = "move" if intent == "move" else "write"
    klio_text = "applied %s: %s" % (intent, dest_rel if is_move else target)
    G.klio_step(klio_kind, klio_text, cmd="%s %s" % (intent, target), exit_code=0)

    if is_move:
        print("已%s：%s → %s（%.1f KB）"
              % ("弃置" if intent == "delete" else "搬移", target, dest_rel, size / 1024))
    else:
        print("已写入：%s（%.1f KB，sha %s）" % (target, size / 1024, pay_sha[:8]))
    left = [t for t in targets if t not in done]
    if left:
        print("  令牌还剩 %d 个目标未消费：%s" % (len(left), "、".join(left)))
    else:
        print("  本令牌已消费完毕（一次性审批令牌，正常收尾）；下次写入会重新提案、另签新令牌，不是配额耗尽。")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
