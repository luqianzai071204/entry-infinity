#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""gc.py —— 资产库的"保洁"

三件事，全部是**搬家/压缩**，没有一处真删：

1. 令牌归档：已消费或已过期的审批单，从 gate\\data\\approvals 移到
   gate\\data\\approvals-archive\\<YYYYMM>\\。令牌文件只增不减会带来两个问题：
   目录越扫越慢，以及"这堆东西里到底哪个还有效"根本看不出来。
2. 日志轮转：state\\*.jsonl 与 gate\\changes.jsonl 超过阈值就 gzip 到
   state\\archive\\ 或 gate\\data\\archive\\，原文件清空继续写。证据不丢，只是换了存放形态。
3. 弃置区体检：只统计 TRASH 的文件数 / 体积 / 最老一件多久，写 state\\trash.json。
   按宪法"只移动不删除"，这里**绝不清理** TRASH，只把事实摆到面板上。

用法：
    python gc.py            # 日常
    python gc.py --dry      # 只报告，不动手

产物：state\\gc.json（最近一次结果，含计数与耗时）
退出码：0 正常；1 有单项失败（其余照做）
"""
import gzip
import io
import json
import os
import shutil
import sys
import time
from datetime import datetime, timedelta

SVC = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))   # 50_SERVICE
SYS = os.path.dirname(SVC)                                          # <install-dir>
REG = os.path.join(SYS, '_REGISTRY')
GATE = os.path.join(REG, 'gate')
STATE = os.path.join(SVC, 'state')
APPROVALS = os.path.join(GATE, 'data', 'approvals')
ARCH_APPROVALS = os.path.join(GATE, 'data', 'approvals-archive')

DRY = '--dry' in sys.argv
LIMITS = {                                   # 单文件阈值（字节）
    'sched.jsonl': 2 * 1024 * 1024,
    'heartbeat.jsonl': 1024 * 1024,
    'watch.jsonl': 1024 * 1024,
    'ocr_drip.jsonl': 1024 * 1024,
    'panel.err.log': 1024 * 1024,
}
KEEP_CONSUMED_DAYS = 2                       # 已消费令牌留 2 天便于排障
KEEP_EXPIRED_DAYS = 1                        # 过期令牌留 1 天


def _read_json(path, default=None):
    try:
        with io.open(path, encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return default


def _now():
    return datetime.now().astimezone()


def _parse(iso):
    if not iso:
        return None
    try:
        return datetime.fromisoformat(str(iso).replace('Z', '+00:00'))
    except Exception:
        return None


def archive_approvals():
    """已消费/已过期/夹具令牌 → approvals-archive\\YYYYMM\\"""
    moved, kept, failed = 0, 0, []
    if not os.path.isdir(APPROVALS):
        return {'moved': 0, 'kept': 0, 'failed': []}
    now = _now()
    for fn in sorted(os.listdir(APPROVALS)):
        if not fn.endswith('.json'):
            continue
        src = os.path.join(APPROVALS, fn)
        a = _read_json(src, {}) or {}
        reason = None
        used = _parse(a.get('used_at') or a.get('last_apply_at'))
        exp = _parse(a.get('expires'))
        if fn == 'selftest.json' or a.get('id') == 'selftest':
            reason = 'selftest-fixture'
        elif used and (now - used) > timedelta(days=KEEP_CONSUMED_DAYS):
            reason = 'consumed'
        elif exp and (now - exp) > timedelta(days=KEEP_EXPIRED_DAYS):
            reason = 'expired'
        if not reason:
            kept += 1
            continue
        dest_dir = os.path.join(ARCH_APPROVALS, now.strftime('%Y%m'))
        if DRY:
            moved += 1
            continue
        try:
            os.makedirs(dest_dir, exist_ok=True)
            dest = os.path.join(dest_dir, fn)
            if os.path.exists(dest):
                dest = os.path.join(dest_dir, fn.replace('.json', '-%s.json' % now.strftime('%H%M%S')))
            shutil.move(src, dest)
            moved += 1
        except Exception as e:
            failed.append('%s: %s' % (fn, e))
    return {'moved': moved, 'kept': kept, 'failed': failed}


def _rotate(path, limit, dest_dir):
    if not os.path.exists(path):
        return None
    size = os.path.getsize(path)
    if size <= limit:
        return None
    stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
    base = os.path.basename(path)
    name = '%s-%s' % (os.path.splitext(base)[0], stamp)
    if DRY:
        return {'file': base, 'size': size, 'would': name}
    os.makedirs(dest_dir, exist_ok=True)
    dst = os.path.join(dest_dir, name + '.gz')
    with io.open(path, 'rb') as fin, gzip.open(dst, 'wb', compresslevel=6) as fout:
        shutil.copyfileobj(fin, fout)
    # 压缩落盘成功之后才截断；顺序反了就是丢证据
    with io.open(path, 'w', encoding='utf-8'):
        pass
    return {'file': base, 'size': size, 'archived': os.path.basename(dst)}


def rotate_logs():
    out = []
    for fn, lim in LIMITS.items():
        r = _rotate(os.path.join(STATE, fn), lim, os.path.join(STATE, 'archive'))
        if r:
            out.append(r)
    r = _rotate(os.path.join(GATE, 'changes.jsonl'), 5 * 1024 * 1024,
                os.path.join(GATE, 'data', 'archive'))
    if r:
        out.append(r)
    return out


def walk_files(p):
    """只给 (路径, stat) —— 用 scandir 的 DirEntry.stat，省掉每个文件一次额外系统调用。
    TRASH 有 1.6 万件，走 os.walk+stat 冷缓存要 180 秒，这里只要几秒。"""
    try:
        entries = list(os.scandir(p))
    except OSError:
        return
    for e in entries:
        try:
            if e.is_dir(follow_symlinks=False):
                yield from walk_files(e.path)
            elif e.is_file(follow_symlinks=False):
                yield e.path, e.stat(follow_symlinks=False)
        except OSError:
            continue


def trash_report():
    rules = _read_json(os.path.join(GATE, 'rules.json'), {}) or {}
    lib = rules.get('root') or ''
    p = os.path.join(lib, 'TRASH')
    if not os.path.isdir(p):
        return {'files': 0, 'mb': 0.0, 'oldest_days': None}
    n, total, oldest = 0, 0, None
    sane_floor = 946684800          # 2000-01-01：早于它的 mtime 是解压/拷贝带进来的垃圾时间，不参与"最老"
    weird = 0
    cutoff = time.time() - 180 * 86400     # ≥180 天：只统计、只上报，绝不清理
    old_n, old_b = 0, 0
    old_list = []
    for fp, st in walk_files(p):
        n += 1
        total += st.st_size
        if st.st_mtime < sane_floor:
            weird += 1
            continue
        if oldest is None or st.st_mtime < oldest:
            oldest = st.st_mtime
        if st.st_mtime < cutoff:
            old_n += 1
            old_b += st.st_size
            old_list.append((st.st_mtime, st.st_size, os.path.relpath(fp, p)))
    old_list.sort()
    days = round((time.time() - oldest) / 86400.0, 1) if oldest else None
    return {'files': n, 'mb': round(total / 1048576.0, 1), 'oldest_days': days, 'bogus_mtime': weird,
            'over_180_files': old_n, 'over_180_mb': round(old_b / 1048576.0, 1),
            'over_180_sample': [{'p': r, 'days': round((time.time() - m) / 86400.0),
                                 'mb': round(s / 1048576.0, 2)} for m, s, r in old_list[:5]]}


def inbox_report():
    rules = _read_json(os.path.join(GATE, 'rules.json'), {}) or {}
    lib = rules.get('root') or ''
    p = os.path.join(lib, '90_INBOX')
    if not os.path.isdir(p):
        return {'files': 0, 'oldest_days': None}
    n, oldest = 0, None
    for root, _dirs, files in os.walk(p):
        for f in files:
            if f == '.gitkeep':
                continue
            n += 1
            try:
                m = os.stat(os.path.join(root, f)).st_mtime
                if oldest is None or m < oldest:
                    oldest = m
            except OSError:
                pass
    days = round((time.time() - oldest) / 86400.0, 1) if oldest else None
    return {'files': n, 'oldest_days': days}


def main():
    t0 = time.time()
    res = {'at': _now().isoformat(timespec='seconds'), 'dry': DRY}
    res['approvals'] = archive_approvals()
    res['rotated'] = rotate_logs()
    res['trash'] = trash_report()
    res['inbox'] = inbox_report()
    res['sec'] = round(time.time() - t0, 2)
    if not DRY:
        os.makedirs(STATE, exist_ok=True)
        with io.open(os.path.join(STATE, 'gc.json'), 'w', encoding='utf-8') as f:
            json.dump(res, f, ensure_ascii=False, indent=2)
        with io.open(os.path.join(STATE, 'trash.json'), 'w', encoding='utf-8') as f:
            json.dump(res['trash'], f, ensure_ascii=False, indent=2)
    print('令牌归档 %d（保留 %d）｜日志轮转 %d 个｜TRASH %d 文件 %.1f MB 最老 %s 天｜收件箱 %d 文件 最老 %s 天｜%.2fs'
          % (res['approvals']['moved'], res['approvals']['kept'], len(res['rotated']),
             res['trash']['files'], res['trash']['mb'], res['trash']['oldest_days'],
             res['inbox']['files'], res['inbox']['oldest_days'], res['sec']))
    if res['approvals']['failed']:
        for e in res['approvals']['failed']:
            print('  归档失败：' + e, file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())