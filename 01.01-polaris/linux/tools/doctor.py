#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""doctor.py — 一条命令判断"现在能不能开工"（POSIX 版，替代 doctor.ps1）

doctor.ps1 依赖 pwsh 与 Windows 服务接口，Linux 上跑不了；而 AGENTS.md / CLAUDE.md
要求"动手前先跑自检"，所以必须有个等价物。本脚本不另写一套探针，直接调用
service/bin/heartbeat.py 现算一遍，再按同一套判据输出：

    doctor.py           人读：一句结论 + 非 OK 的条目
    doctor.py --json    机读：完整 doctor 块
退出码：有 BAD → 1；否则 0。
"""
import argparse
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SYS = os.path.dirname(HERE)                           # 机制根 = polaris
HB = os.path.join(SYS, 'service', 'bin', 'heartbeat.py')
STATUS = os.path.join(SYS, 'service', 'state', 'status.json')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--json', action='store_true')
    ap.add_argument('--full', action='store_true', help='连审计与服务体检一起跑（约 7 秒）')
    a = ap.parse_args()

    cmd = ['/usr/bin/python3', HB, '--quiet'] + (['--full'] if a.full else [])
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
    except subprocess.TimeoutExpired:
        print('heartbeat 体检超过 300s，本轮放弃')
        return 1
    if not os.path.exists(STATUS):
        print('自检没跑起来：%s' % (r.stderr or r.stdout)[:300])
        return 1
    d = json.load(open(STATUS, encoding='utf-8'))
    doc = d.get('doctor') or {}
    bad, warn = doc.get('bad', 99), doc.get('warn', 0)

    if a.json:
        print(json.dumps(doc, ensure_ascii=False, indent=1))
        return 1 if bad else 0

    print('%s　（%s）' % (d.get('conclusion'), d.get('at')))
    for i in doc.get('items') or []:
        if i.get('level') != 'OK':
            print('  %-4s %s' % (i['level'], i['msg']))
    if bad == 0 and warn == 0:
        print('  （全部探针 OK）')
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main())
