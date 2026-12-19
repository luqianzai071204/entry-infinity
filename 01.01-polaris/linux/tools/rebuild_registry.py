#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""rebuild_registry.py — 用 POSIX 扫描结果重建 registry.json（登记总账）

为什么要有这个脚本：registry.json 原本是 Windows 侧 scan.ps1 的产物，
root 写着 E:\\个人资产库、单元名全是反斜杠，迁到 Linux 后既读不准也不可写。
本脚本把 `data/units-linux.json`（scan_linux.py 产出）覆盖成 entries，
同时保留旧表里的治理字段（class/status/ttl_days/verified_at），
不认识的旧单元不硬删，标 status=stale 留痕。

用法：
    /usr/bin/python3 rebuild_registry.py            # 写回 registry.json（先留 .bak-日期）
    /usr/bin/python3 rebuild_registry.py --dry-run  # 只打印，不落盘
    /usr/bin/python3 rebuild_registry.py --verify   # 只核对现有 registry 与实际是否一致
"""
import argparse
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)                   # 机制根 = polaris
sys.path.insert(0, ROOT)
import paths as P                              # noqa: E402  唯一路径出处
LIB = P.LIB_S
UNITS = os.path.join(P.ATLAS_S, 'data', 'units-linux.json')
REGISTRY = str(P.REGISTRY)

# 库外但必须登记在案的东西：路径相对 $HOME
EXTERNAL = {
    '库外-private-vault': '~/private-vault',
    '库外-电子书': '~/电子书',
    '库外-backup': '~/backup',
    '库外-dsh-migrate': '~/dsh-migrate',
    '库外-Android': '~/Android',
}

# 2026-12-15 调查结论：这几个单元在 Windows 侧是空壳（0 文件），迁移时没有实体可搬。
# 不能在账本上继续标 missing——它们不是丢了，是本来就没东西。
EMPTY_ON_WIN = {
    '10_SOURCE/14_设备': 'Windows 侧最大深度到子目录，0 文件；设备实体在 07_设备与系统 与 10_SOURCE/12_导入',
    '10_SOURCE/14_设备/刷机解锁': '同上级：Windows 侧空目录',
    '10_SOURCE/14_设备/固件驱动': '同上级：Windows 侧空目录',
    '10_SOURCE/14_设备/恢复镜像': '同上级：Windows 侧空目录',
    '20_WORK/21_工程/site': 'Windows 侧空目录；站点成品在 40_ARCHIVE/06_站点与构建快照',
}

# 2026-12-15 已收编进库的库外散落目录：不在本机留原目录，账本上留一条“去过哪里”
MERGED = {
    '库外-文档': '10_SOURCE/13_参考/桌面指引-20261215',
    '库外-server-snapshot': '40_ARCHIVE/05_服务器快照/2026-12-15',
    '库外-聊天记录': '私有仓 ~/private-vault/04_聊天记录（700 权限，不进主库）',
}

GOV_KEYS = ('class', 'status', 'ttl_days', 'verified_at', 'note')


def norm(name):
    return name.replace('\\', '/').strip('/')


def stat_tree(path):
    """只数文件、字节、最早最新 mtime；跳过 .git。"""
    n = 0
    size = 0
    oldest = None
    newest = None
    for dirpath, dirnames, filenames in os.walk(path):
        dirnames[:] = [d for d in dirnames if d != '.git']
        for f in filenames:
            p = os.path.join(dirpath, f)
            try:
                st = os.lstat(p)
            except OSError:
                continue
            if not os.path.isfile(p):
                continue
            n += 1
            size += st.st_size
            d = time.strftime('%Y-%m-%d', time.localtime(st.st_mtime))
            oldest = d if oldest is None or d < oldest else oldest
            newest = d if newest is None or d > newest else newest
    return n, round(size / 1024 / 1024, 1), oldest, newest


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true')
    ap.add_argument('--verify', action='store_true')
    a = ap.parse_args()

    reg = json.load(open(REGISTRY, encoding='utf-8')) if os.path.exists(REGISTRY) else {}
    old = {norm(e['unit']): e for e in reg.get('entries', [])}
    units = json.load(open(UNITS, encoding='utf-8'))

    entries = []
    for u in units:
        name = norm(u['unit'])
        e = {'unit': name, 'level': u.get('level', 1)}
        prev = old.get(name, {})
        for k in GOV_KEYS:
            if k in prev:
                e[k] = prev[k]
        e.setdefault('class', 'work' if name.startswith('20_WORK') else
                     'source' if name.startswith('10_SOURCE') else
                     'archive' if name.startswith('40_ARCHIVE') else
                     'output' if name.startswith('30_OUTPUT') else
                     'inbox' if name.startswith('90_INBOX') else
                     'tool' if name.startswith('03_') else
                     'device' if name.startswith('07_') else 'other')
        e.setdefault('status', 'active')
        e['files'] = u.get('files', 0)
        e['mb'] = u.get('mb', 0.0)
        e['gen_files'] = u.get('gen_files', 0)
        e['gen_mb'] = u.get('gen_mb', 0.0)
        e['oldest'] = u.get('oldest')
        e['newest'] = u.get('newest')
        e['git'] = bool(u.get('git'))
        e['top_ext'] = u.get('top_ext', '')
        # 上次标 missing、这次扫到实体：说明是回填过，不再沿用 missing
        if str(e.get('status', '')).startswith('missing') and e['files'] > 0:
            e['status'] = 'restored（2026-12-15 从 Windows 侧回填）'
        entries.append(e)

    # 库外单元：按实际路径重新数一遍，口径与库内一致（不含 .git）
    seen = {e['unit'] for e in entries}
    for name, real in EXTERNAL.items():
        p = os.path.expanduser(real)
        if not os.path.isdir(p):
            continue
        n, mb, oldest, newest = stat_tree(p)
        prev = old.get(name, {})
        e = {'unit': name, 'level': 1, 'class': 'private',
             'status': 'restricted（库外，不进 git）',
             'ttl_days': prev.get('ttl_days', 365),
             'verified_at': time.strftime('%Y-%m-%d'),
             'files': n, 'mb': mb, 'gen_files': 0, 'gen_mb': 0.0,
             'oldest': oldest, 'newest': newest, 'git': False, 'top_ext': '',
             'note': '实体在 %s，权限 700；资产库内没有 _PRIVATE 目录' % real}
        entries.append(e)
        seen.add(name)

    # 旧表里有、这次扫不到的：不删，标 stale 留痕；数字一律归零，不许拿 Windows 旧数充数
    for name, prev in old.items():
        if name in seen or name.endswith('.git'):
            continue
        if name == '_PRIVATE' or any(name.startswith(x + '/') for x in ('_PRIVATE',)):
            continue      # 旧表里的 _PRIVATE 分支已合并进「库外-private-vault」
        e = dict(prev)
        e['unit'] = name
        e['files'] = 0
        e['mb'] = 0.0
        e['gen_files'] = 0
        e['gen_mb'] = 0.0
        e['status'] = 'missing（Linux 侧不存在，Windows 时代目录）'
        e['note'] = '迁移未带过来；需要时从 ~/backup/ei-cloud-* 或 Windows 侧找回'
        if name in EMPTY_ON_WIN:
            e['status'] = 'placeholder（原机为空目录，无内容可迁）'
            e['note'] = EMPTY_ON_WIN[name]
            e['class'] = 'placeholder'
        if name in MERGED:
            e['status'] = 'merged（2026-12-15 已收编进库）'
            e['note'] = '实体已搬到 %s；原目录不再存在' % MERGED[name]
            e['class'] = 'merged'
        entries.append(e)

    entries.sort(key=lambda e: (e['unit'].split('/')[0], e['unit']))
    # 顶层区（level=1 且无 "/"）互不重叠，只有它们能求和；父子并计会重复计数
    top = [e for e in entries if '/' not in e['unit'] and e['unit'] not in EXTERNAL
           and not str(e.get('status', '')).startswith('missing')]
    total_files = sum(e.get('files', 0) for e in top)
    total_mb = sum(e.get('mb', 0.0) for e in top)
    ext = [e for e in entries if e['unit'] in EXTERNAL]

    new = {
        'generated_at': time.strftime('%Y-%m-%d'),
        'root': str(LIB),
        'schema': 'v3-七区同构 / POSIX 重建',
        'note': ('本表由 00_ATLAS/tools/rebuild_registry.py 用 data/units-linux.json 重建；'
                 '根路径为 Linux 实体路径，单元名一律 "/" 分隔。旧 Windows 表的反斜杠单元名已归一，'
                 '扫描不到的旧单元标 stale 保留痕迹。'),
        'caliber': '文件数与 MB 不含 .git 内部对象；MB = 1,048,576 字节',
        'inbox_baseline': sum(e.get('files', 0) for e in entries if e['unit'].startswith('90_INBOX')),
        'totals': {'units': len(entries), 'files': total_files, 'mb': round(total_mb, 1),
                   'gb': round(total_mb / 1024, 2),
                   'caliber': '只累加 level=1 的顶层区，避免父子单元重复计数；'
                              'units 含子单元与库外单元',
                   'external_files': sum(e.get('files', 0) for e in ext),
                   'external_mb': round(sum(e.get('mb', 0.0) for e in ext), 1)},
        'legacy_map': [{'old': m.get('old'), 'new': norm(m.get('new', ''))}
                       for m in reg.get('legacy_map', [])],
        'entries': entries,
    }

    print('root      :', new['root'])
    print('generated :', new['generated_at'], ' units:', len(entries),
          ' files:', total_files, ' GB:', new['totals']['gb'])
    stale = [e['unit'] for e in entries if str(e.get('status', '')).startswith('stale')]
    if stale:
        print('stale     :', len(stale), stale[:6])

    if a.verify:
        cur = json.load(open(REGISTRY, encoding='utf-8'))
        same_root = cur.get('root') == new['root']
        same_n = len(cur.get('entries', [])) == len(entries)
        print('现有 registry：root 一致=%s 单元数一致=%s（现 %s 条）'
              % (same_root, same_n, len(cur.get('entries', []))))
        return 0 if (same_root and same_n) else 1

    if a.dry_run:
        print(json.dumps(entries[:3], ensure_ascii=False, indent=1))
        return 0

    if os.path.exists(REGISTRY):
        bak = REGISTRY + '.bak-' + time.strftime('%Y%m%d-%H%M%S')
        with open(bak, 'w', encoding='utf-8') as fh:
            json.dump(reg, fh, ensure_ascii=False, indent=1)
        print('旧表已备份：', bak)
    with open(REGISTRY, 'w', encoding='utf-8') as fh:
        json.dump(new, fh, ensure_ascii=False, indent=1)
    print('已写回：', REGISTRY)
    return 0


if __name__ == '__main__':
    sys.exit(main())
