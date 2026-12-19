#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""scan.ps1 的 Linux 移植版：扫库 → 单元统计（不写 registry.json，不覆盖 Windows 口径）。

为什么要有这个：scan.ps1 用 Split('\\') 和 '(?i)\\\\.git\\\\' 判路径，在 POSIX 上
每个相对路径只有一段，单元会退化成"一个文件一个单元"，.git 也剔不掉。
所以这里按同样的口径重写一遍，分隔符用 '/'。

口径（与 scan.ps1 一致）：
- 单元 = 相对路径前两层；DEEP 里的区下探到第三层
- 统计是 roll-up：单元合计 = 自身 + 所有下级单元
- .git 内部文件不算资产
- 生成目录（node_modules/build/dist/__pycache__/...）计入 gen_*，仍算体积

输出：
  00_ATLAS/data/units-linux.csv
  00_ATLAS/data/units-linux.json
  00_ATLAS/index/files-linux.jsonl   （path 为 POSIX 相对路径）
  00_ATLAS/reports/scan-linux-<日期>.json （汇总 + 库外散落目录）

用法：
  python3 scan_linux.py [--root @HOME@/个人资产库] [--out /tmp/x]
"""
import argparse
import csv
import json
import os
import re
import sys
import time
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import paths as _P  # noqa: E402  唯一路径出处：内容根 / 账都在这里查

SKIP_TOP = {'00_ATLAS', '_ALIAS', 'TRASH', '$RECYCLE.BIN', 'System Volume Information'}
DEEP = {
    '10_SOURCE/11_素材', '10_SOURCE/12_导入', '10_SOURCE/13_参考', '10_SOURCE/14_设备',
    '20_WORK/21_工程', '30_OUTPUT/31_交付',
}
GEN_DIRS = {
    'node_modules', '.git', '.gradle', '.kotlin', 'build', 'dist', '.idea', '.cache',
    '__pycache__', '.venv', 'venv', 'chrome-profile', 'chrome-shot-profile',
    'tmp', 'temp', 'logs', 'log', 'caches', 'cache',
}
GEN_RE = re.compile(r'/(?:' + '|'.join(re.escape(d) for d in GEN_DIRS) + r')(?:/|$)')


def unit_of(rel_dir: str):
    """相对目录 → 所属单元；None 表示不登记。"""
    if not rel_dir or rel_dir == '.':
        return None
    parts = rel_dir.split('/')
    if len(parts) == 1:
        return parts[0]
    two = parts[0] + '/' + parts[1]
    if two in DEEP:
        if len(parts) >= 3:
            return two + '/' + parts[2]
        return two
    return two


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--root', default=str(_P.LIB))
    ap.add_argument('--out', default=str(_P.ATLAS))
    a = ap.parse_args()

    root = os.path.realpath(a.root)
    if not os.path.isdir(root):
        print(f'root 不存在: {root}', file=sys.stderr)
        return 2
    out = a.out
    data_dir = os.path.join(out, 'data')
    idx_dir = os.path.join(out, 'index')
    rep_dir = os.path.join(out, 'reports')
    for d in (data_dir, idx_dir, rep_dir):
        os.makedirs(d, exist_ok=True)

    # unit -> 累加器
    files = defaultdict(int)
    nbytes = defaultdict(int)
    gen_files = defaultdict(int)
    gen_bytes = defaultdict(int)
    mn = {}
    mx = {}
    ext = defaultdict(lambda: defaultdict(int))
    has_git = set()
    all_units = set()

    t0 = time.time()
    entries = []  # files-linux.jsonl 行
    for top in sorted(os.listdir(root)):
        if top in SKIP_TOP or top.startswith('.'):
            continue
        top_path = os.path.join(root, top)
        if not os.path.isdir(top_path) or os.path.islink(top_path):
            continue
        all_units.add(top)
        for dirpath, dirnames, filenames in os.walk(top_path, followlinks=False):
            rel_dir = os.path.relpath(dirpath, root).replace(os.sep, '/')
            if rel_dir.startswith('..'):
                continue
            # 记目录本身（空目录也要可见），并检查 .git
            u = unit_of(rel_dir)
            if u:
                all_units.add(u)
                if '.git' in dirnames:
                    has_git.add(u)
            dirnames[:] = [d for d in dirnames if not d.startswith('.git')]
            for fn in filenames:
                fp = os.path.join(dirpath, fn)
                try:
                    st = os.lstat(fp)
                except OSError:
                    continue
                if not os.path.isfile(fp) or os.path.islink(fp):
                    continue
                if '/.git/' in fp:
                    continue
                u = unit_of(rel_dir)
                if not u:
                    continue
                all_units.add(u)
                files[u] += 1
                nbytes[u] += st.st_size
                if GEN_RE.search('/' + rel_dir + '/'):
                    gen_files[u] += 1
                    gen_bytes[u] += st.st_size
                fx = st.st_mtime
                if u not in mn or fx < mn[u]:
                    mn[u] = fx
                if u not in mx or fx > mx[u]:
                    mx[u] = fx
                e = os.path.splitext(fn)[1].lower()
                if e:
                    ext[u][e] += 1
                entries.append({
                    'path': (rel_dir + '/' + fn) if rel_dir != '.' else fn,
                    'size': st.st_size,
                    'mtime': int(fx),
                    'tier': '',
                    's': '',
                    'tags': [],
                    'date': time.strftime('%Y-%m-%d', time.localtime(fx)),
                })

    # roll-up
    rows = []
    for k in sorted(all_units):
        pre = k + '/'
        f = b = gf = gb = 0
        lo, hi = None, None
        exts = defaultdict(int)
        for j in all_units:
            if j == k or j.startswith(pre):
                f += files[j]; b += nbytes[j]
                gf += gen_files[j]; gb += gen_bytes[j]
                if j in mn and (lo is None or mn[j] < lo):
                    lo = mn[j]
                if j in mx and (hi is None or mx[j] > hi):
                    hi = mx[j]
                for e2, c2 in ext[j].items():
                    exts[e2] += c2
        top_ext = ' '.join([e2 for e2, _ in sorted(exts.items(), key=lambda x: -x[1])[:4]])
        rows.append({
            'unit': k,
            'level': k.count('/') + 1,
            'files': f,
            'mb': round(b / 1048576, 1),
            'gen_files': gf,
            'gen_mb': round(gb / 1048576, 1),
            'oldest': time.strftime('%Y-%m-%d', time.localtime(lo)) if lo else '',
            'newest': time.strftime('%Y-%m-%d', time.localtime(hi)) if hi else '',
            'git': k in has_git,
            'top_ext': top_ext,
        })

    rows.sort(key=lambda r: (r['level'], r['unit']))

    with open(os.path.join(data_dir, 'units-linux.csv'), 'w', newline='', encoding='utf-8') as fp:
        w = csv.DictWriter(fp, fieldnames=list(rows[0].keys()) if rows else ['unit'])
        w.writeheader()
        w.writerows(rows)
    with open(os.path.join(data_dir, 'units-linux.json'), 'w', encoding='utf-8') as fp:
        json.dump(rows, fp, ensure_ascii=False, indent=1)
    with open(os.path.join(idx_dir, 'files-linux.jsonl'), 'w', encoding='utf-8') as fp:
        for e in entries:
            fp.write(json.dumps(e, ensure_ascii=False) + '\n')

    t1 = [r for r in rows if r['level'] == 1]
    summary = {
        'root': root,
        'generated_at': time.strftime('%Y-%m-%d %H:%M:%S'),
        'elapsed_s': round(time.time() - t0, 1),
        'units': len(rows),
        'units_l1': len(t1),
        'files': sum(r['files'] for r in t1 if r['level'] == 1) and sum(
            r['files'] for r in rows if r['unit'] in {x['unit'] for x in t1}),
        'total_mb': round(sum(r['mb'] for r in t1), 1),
        'zones': [{'unit': r['unit'], 'files': r['files'], 'mb': r['mb'], 'git': r['git']} for r in t1],
    }
    with open(os.path.join(rep_dir, f"scan-linux-{time.strftime('%Y%m%d')}.json"), 'w', encoding='utf-8') as fp:
        json.dump(summary, fp, ensure_ascii=False, indent=1)

    print(json.dumps(summary, ensure_ascii=False, indent=1))
    return 0


if __name__ == '__main__':
    sys.exit(main())
