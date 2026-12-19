#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""undo_moves.py —— 把一份移动清单反着搬回去。

为什么要有它：清理靠"只移动不删除"才敢做，但敢做的前提是**能一键还原**。
没有还原命令，那份 JSONL 清单就只是安慰。

用法：
  python undo_moves.py                       # 列出所有清单，显示条数与时间
  python undo_moves.py --list moves-xxx.jsonl            # 预演（默认，不动文件）
  python undo_moves.py --list moves-xxx.jsonl --apply    # 真搬回去
  python undo_moves.py --all --apply                     # 所有清单都还原
  python undo_moves.py --list moves-xxx.jsonl --apply --keep-manifest
                                                         # 还原后保留清单记录

规则：
  - 目标位置已存在同名文件 → 跳过并报告，绝不覆盖（宁可少还原，不可毁文件）。
  - 源位置（当初挪走的地方）的父目录若不存在，会自动创建。
  - 还原成功的条目写进同名 `.undone.jsonl`，再跑一次不会重复折腾。
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import paths as P  # noqa: E402

ROOT = P.LIB          # 内容根（唯一权威在 gate/rules.json）
GATE = P.GDATA        # 移动清单在 00_ATLAS/gate/data


def load(name):
    p = GATE / name
    if not p.exists():
        sys.exit(f"找不到清单：{p}")
    rows = []
    for line in p.read_text(encoding="utf-8").splitlines():
        if line.strip():
            rows.append(json.loads(line))
    return p, rows


def undo(p, rows, apply=False, keep_manifest=True):
    done_p = p.with_suffix(".undone.jsonl")
    already = set()
    if done_p.exists():
        for line in done_p.read_text(encoding="utf-8").splitlines():
            try:
                already.add(json.loads(line)["dst"])
            except Exception:
                pass

    ok = skip = fail = 0
    out = []
    for r in rows:
        dst, src = ROOT / r["dst"], ROOT / r["src"]
        if r["dst"] in already:
            skip += 1
            continue
        if not dst.exists():
            print(f"  缺件：{r['dst']}")
            fail += 1
            continue
        if src.exists():
            print(f"  已占位，跳过：{r['src']}")
            skip += 1
            continue
        if apply:
            src.parent.mkdir(parents=True, exist_ok=True)
            dst.replace(src)
            out.append(r)
            print(f"  还原 {r['src']}")
        else:
            print(f"  [预演] {r['dst']}  ->  {r['src']}")
        ok += 1

    if apply and out:
        with open(done_p, "a", encoding="utf-8") as f:
            for r in out:
                f.write(json.dumps(r, ensure_ascii=False) + "\n")
        if not keep_manifest and len(out) == len(rows):
            p.unlink()
    return ok, skip, fail


def main():
    args = sys.argv[1:]
    apply = "--apply" in args
    keep = "--keep-manifest" in args
    if "--all" in args:
        names = sorted(x.name for x in GATE.glob("moves-*.jsonl") if not x.name.endswith(".undone.jsonl"))
    elif "--list" in args:
        names = [args[args.index("--list") + 1]]
    else:
        print("现有清单：")
        for x in sorted(GATE.glob("moves-*.jsonl")):
            if x.name.endswith(".undone.jsonl"):
                continue
            n = sum(1 for l in x.read_text(encoding="utf-8").splitlines() if l.strip())
            print(f"  {x.name}  {n} 条")
        print("\n预演：python undo_moves.py --list <清单名>")
        print("执行：python undo_moves.py --list <清单名> --apply")
        return

    total = [0, 0, 0]
    for n in names:
        p, rows = load(n)
        print(f"\n== {p.name}（{len(rows)} 条，{'执行' if apply else '预演'}）")
        a, b, c = undo(p, rows, apply=apply, keep_manifest=keep)
        print(f"  结果：还原/可还原 {a}，跳过 {b}，缺件 {c}")
        total = [total[0] + a, total[1] + b, total[2] + c]
    print(f"\n合计：{total[0]} / 跳过 {total[1]} / 缺件 {total[2]}")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    main()