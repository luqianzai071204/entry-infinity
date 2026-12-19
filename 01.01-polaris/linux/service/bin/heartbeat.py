#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""heartbeat.py — 系统心跳（POSIX 版）：把"现在什么状态"落成 state/status.json

heartbeat.ps1 在 Linux 上跑不起来（doctor.ps1 / pwsh / 计划任务都是 Windows 的东西），
而 `assetcli status` 读的就是 state/status.json —— 不改，界面和 agent 永远看到
`root: E:\\个人资产库` 的旧快照。本脚本按同一套 schema 重写探针，产物仍是：
    state/status.json      最新一次快照
    state/heartbeat.jsonl  历史流水（留最近 1000 行）

与 ps1 的口径差异（有意为之）：
  · doctor 的每条结论由 Python 现算，不依赖 doctor.ps1；
  · tasks/mirror/check 三个 Windows 专属段留空，不伪造；
  · 本地摘要模型缺席记为 OK（按需起，Linux 侧本来就只走兜底摘要）。

用法：
    /usr/bin/python3 heartbeat.py          # 轻量（约 1–3 秒）
    /usr/bin/python3 heartbeat.py --full   # 连索引新鲜度、审计、服务体检一起算
退出码：有 BAD → 1，否则 0。
"""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))          # service/bin
SVC = os.path.dirname(HERE)                                # service
SYS = os.path.dirname(SVC)                                 # 机制根 = polaris
STATE = os.path.join(SVC, 'state')
sys.path.insert(0, SYS)
import paths as P                                           # 唯一路径出处
REG = P.ATLAS_S                                             # 账：$LIB/00_ATLAS
RULES = str(P.RULES_PATH)
FP = os.path.join(REG, 'gate', 'data', 'fingerprint.json')
FILES = os.path.join(REG, 'index', 'files.jsonl')
STAMP = os.path.join(REG, 'index', 'stamp.json')
CMETA = os.path.join(REG, 'index', 'content', 'meta.jsonl')
CSTAMP = os.path.join(REG, 'index', 'content', 'stamp.json')
CHANGES = os.path.join(REG, 'gate', 'changes.jsonl')
PROPOSALS = os.path.join(REG, 'gate', 'data', 'proposals')
AUDIT = os.path.join(REG, 'gate', 'data', 'audit.json')
WATCH = os.path.join(STATE, 'watch.json')

sys.path.insert(0, os.path.join(SYS, 'index'))
from paths import LIB                                        # noqa: E402

ITEMS = []


def add(level, msg):
    ITEMS.append({'level': level, 'msg': msg})
    return level


def owner_probe():
    """活跃写目标若被 root 占用，lu 身份追加会被 PermissionError 拒掉。

    根因是历史上有 root 进程写过这些位置；root 直跑本探针时不判，避免误报。
    """
    if os.getuid() == 0:
        return
    klio_traces = str(P.KLIO / 'data' / 'traces')
    targets = [
        os.path.join(REG, 'gate', 'data'),
        CHANGES, AUDIT, klio_traces,
    ]
    bad = []
    for t in targets:
        if not os.path.exists(t):
            continue
        try:
            if os.stat(t).st_uid == 0:
                bad.append(t)
        except OSError:
            pass
    if bad:
        add('BAD', '写目标被 root 占用（lu 无法追加，须 chown lu:lu）：' + '、'.join(bad))
    else:
        add('OK', '账区与过程库写目标属主正常')


def sha256(p):
    h = hashlib.sha256()
    with open(p, 'rb') as fh:
        for b in iter(lambda: fh.read(1 << 20), b''):
            h.update(b)
    return h.hexdigest()


def systemctl_unit(name):
    # 先查用户单元，再查系统单元：asset-sched / ei-pdlm-gateway 真实跑在系统级，
    # 只查 --user 会把 active 误判成 inactive（2026-12-17 08:30 心跳因此误报 BAD）。
    def _probe(user_scope):
        cmd = ['systemctl']
        if user_scope:
            cmd.append('--user')
            if os.getuid() == 0:
                cmd += ['-M', 'lu@']
        cmd += ['is-active', name]
        try:
            r = subprocess.run(cmd, capture_output=True, text=True, timeout=5)
            return r.stdout.strip()
        except Exception:
            return ''

    last = 'unknown'
    for user_scope in (True, False):
        st = _probe(user_scope)
        if st == 'active':
            return 'active'
        if st:
            last = st
    return last



def net_block():
    """代理可用性 / 订阅更新结果 / 失败的用户单元。

    代理要真发一次请求：内核活着但节点全挂时 is-active 依然是 active，
    2026-12-19 的教训就是"看着在跑"和"真能出网"是两件事。
    """
    out = {'proxy': None, 'proxy_s': 0.0, 'sub': None, 'sub_detail': None, 'failed_units': []}
    t0 = time.time()
    try:
        r = subprocess.run(['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}',
                            '-x', 'http://127.0.0.1:7890', '-m', '4',
                            'http://www.gstatic.com/generate_204'],
                           capture_output=True, text=True, timeout=8)
        out['proxy'] = r.stdout.strip() in ('200', '204')
        out['proxy_s'] = round(time.time() - t0, 1)
    except Exception:
        out['proxy'] = False
    try:
        r = subprocess.run(['systemctl', '--user', 'show', 'ei-sub',
                            '-p', 'Result', '-p', 'ExecMainStatus'],
                           capture_output=True, text=True, timeout=5)
        d = dict(l.split('=', 1) for l in r.stdout.strip().splitlines() if '=' in l)
        if d.get('Result') == 'success':
            out['sub'] = 'ok'
        elif d.get('Result'):
            out['sub'] = 'failed'
            out['sub_detail'] = 'Result=%s exit=%s' % (d.get('Result'), d.get('ExecMainStatus'))
    except Exception:
        pass
    try:
        r = subprocess.run(['systemctl', '--user', 'list-units', '--state=failed',
                            '--no-legend', '--plain'],
                           capture_output=True, text=True, timeout=5)
        out['failed_units'] = [l.split()[0] for l in r.stdout.splitlines() if l.strip()]
    except Exception:
        pass
    return out


def doctor(full):
    root = str(LIB)
    if os.path.isdir(root):
        add('OK', '库根在：%s' % root)
        if os.access(root, os.W_OK):
            add('OK', '库根可写')
        else:
            add('BAD', '库根不可写：%s' % root)
    else:
        add('BAD', '库根不存在：%s（rules.json 的 root 指向错了）' % root)

    try:
        rules = json.load(open(RULES, encoding='utf-8'))
    except Exception as e:
        add('BAD', 'rules.json 读不了：%s' % str(e)[:60])
        rules = {}
    scopes = rules.get('scopes') or {}
    if rules:
        add('OK', '门禁模式 %s，%d 个登记区' % (rules.get('mode', '?'), len(scopes)))
    try:
        fp = json.load(open(FP, encoding='utf-8'))
        now = sha256(RULES)
        if fp.get('rules_sha256') == now:
            add('OK', '门禁规则指纹未变')
        else:
            add('BAD', 'rules.json 已改但指纹没重钉（令牌会全部失效）——跑 gate/pin_rules.py')
    except Exception:
        add('WARN', '没有指纹文件（gate/data/fingerprint.json）')

    if os.path.exists(STAMP):
        st = json.load(open(STAMP, encoding='utf-8'))
        age = (time.time() - float(st.get('at_ts') or 0)) / 3600 if st.get('at_ts') else None
        msg = '索引 %s 条（摘要 %s），%.1f 小时前重建' % (st.get('files'), st.get('summarized'), age or 0)
        # 三档：24 小时内正常；超过 24 小时说明夜间重建没跑（WARN）；超过 72 小时
        # 检索已经实质过期，判 BAD，避免"索引很旧但心跳仍说干净"（2026-12-19 曾 58.7 小时仍 OK）。
        if age is None:
            add('WARN', msg)
        elif age <= 24:
            add('OK', msg)
        elif age <= 72:
            add('WARN', msg + '——夜间重建可能没跑，查 asset-index.timer')
        else:
            add('BAD', msg + '——索引已过期，检索结果不可信，跑 index/build.py')
        ta, tas, tam = index_tier_a()
        if ta and tas * 10 < ta * 9:
            add('WARN', 'Tier A 只有 %d/%d 有摘要（其余空着），跑 index/build.py' % (tas, ta))
        elif ta:
            add('OK', '摘要：Tier A %d 份全部有内容，其中模型写的 %d 份、其余为标题+首段兜底'
                % (ta, tam))
    else:
        add('WARN', '索引没构建过（index/stamp.json 不存在），跑 index/build.py')

    if os.path.exists(CSTAMP):
        cn = json.load(open(CSTAMP, encoding='utf-8'))
        add('OK', '内容层 %s 份 / %s 万字（%s）' % (cn.get('docs'), round((cn.get('chars') or 0) / 10000), cn.get('at')))
    elif os.path.exists(CMETA):
        add('WARN', '内容层有 meta 但没 stamp，未收尾')
    else:
        add('WARN', '内容层未构建（书里的正文搜不到，只有文件名可搜）')

    owner_probe()

    add('OK', '本地摘要模型已归档（~/cold-archive/20261219-summary-models），摘要走云端/兜底')

    # 网络侧：代理与订阅。2026-12-19 发现 ei-sub 从 04:16 起连续失败（机场订阅域名挂了），
    # 心跳却一直报"干净"——外网抓取悄悄退化成直连，没人知道。这里补上。
    net = net_block()
    if net['proxy'] is True:
        add('OK', '本机代理 7890 通（%.1fs，节点组自动测速在跑）' % net['proxy_s'])
    elif net['proxy'] is False:
        add('WARN', '本机代理 7890 不通，外网抓取会退化成直连：systemctl --user restart mihomo')
    if net['sub'] == 'failed':
        add('WARN', '订阅自动更新上次失败（%s）：机场域名可能失效，查 journalctl --user -u ei-sub'
            % (net['sub_detail'] or 'ei-sub'))
    elif net['sub'] == 'ok':
        add('OK', '订阅自动更新上次成功')
    if net['failed_units']:
        add('WARN', '失败的用户单元 %d 个：%s'
            % (len(net['failed_units']), '、'.join(net['failed_units'][:4])))

    # 订阅"多久没成功过"：systemd 的 Result 会被 reset-failed 洗掉，时间戳骗不了人。
    # >36h 说明两次机会（04:12 / 04:52）都没成，该去看机场是不是换域名了。
    lk = os.path.expanduser('~/network-router/state/last-ok.txt')
    if os.path.exists(lk):
        try:
            txt = open(lk, encoding='utf-8').read().split()
            ts = time.mktime(time.strptime(txt[0], '%Y-%m-%dT%H:%M:%S'))
            hours = (time.time() - ts) / 3600
            if hours > 36:
                add('WARN', '订阅已 %.0f 小时没成功跑通（%s）：先跑 ei-sub domains 看机场是否换域名'
                    % (hours, txt[1] if len(txt) > 1 else '?'))
            else:
                add('OK', '订阅最近成功 %.1f 小时前（%s）' % (hours, txt[1] if len(txt) > 1 else '?'))
        except Exception:  # noqa
            add('WARN', '订阅成功时间戳读不出来：%s' % lk)
    else:
        add('WARN', '缺订阅成功时间戳（~/network-router/state/last-ok.txt），更新链没跑通过')

    # 冷归档在备份盘上：盘没挂载时 ~/cold-archive 软链会断，模型恢复/长期归档都指着它
    ca = os.path.expanduser('~/cold-archive/20261219-summary-models')
    if os.path.exists(ca):
        real = os.path.realpath(ca)
        add('OK', '冷归档可达（%s）' % ('备份盘' if real.startswith('/media/') else '本机'))
    else:
        add('WARN', '冷归档不可达：~/cold-archive/20261219-summary-models（备份盘 /media/lu/EI-BACKUP 没挂？）')

    du = shutil.disk_usage('/')
    pct = du.used / du.total * 100
    add('OK' if pct < 90 else 'BAD', '系统盘已用 %.0f%%（剩 %.1f GB）' % (pct, du.free / 1024 ** 3))

    st = systemctl_unit('asset-sched.service')
    add('OK' if st == 'active' else 'BAD', '调度器 asset-sched：%s' % st)
    if full:
        for u in ('mihomo.service', 'dsh-web.service', 'ei-pdlm-gateway.service', 'ei-tunnel.service'):
            s = systemctl_unit(u)
            add('OK' if s == 'active' else 'WARN', '%s：%s' % (u, s))
    return rules


def index_block():
    idx = {'files': 0, 'with_summary': 0, 'age_h': None, 'at': None}
    if os.path.exists(STAMP):
        st = json.load(open(STAMP, encoding='utf-8'))
        idx['at'] = st.get('at')
        idx['files'] = st.get('files') or 0
        if st.get('at_ts'):
            idx['age_h'] = round((time.time() - float(st['at_ts'])) / 3600, 1)
    if os.path.exists(FILES):
        n = s = 0
        for ln in open(FILES, encoding='utf-8'):
            if not ln.strip():
                continue
            n += 1
            # 必须解出 s 的**内容**再判空：索引里没有摘要是写成 "s": ""，
            # 用子串 '"s": "' 判断会把空摘要也算成有摘要（曾因此报 100% 覆盖，
            # 实际只有 563/11872）。
            try:
                if (json.loads(ln).get('s') or '').strip():
                    s += 1
            except ValueError:
                pass
        if n:
            idx['files'] = n
        idx['with_summary'] = s
    return idx


def index_tier_a():
    """Tier A（.md/.txt）的摘要有多少、其中多少是模型写的（m==1）。"""
    ta = tas = tam = 0
    if not os.path.exists(FILES):
        return (0, 0, 0)
    for ln in open(FILES, encoding='utf-8'):
        if not ln.strip():
            continue
        try:
            r = json.loads(ln)
        except ValueError:
            continue
        if r.get('tier') != 'A':
            continue
        ta += 1
        if (r.get('s') or '').strip():
            tas += 1
            if r.get('m') == 1:
                tam += 1
    return (ta, tas, tam)


def content_block():
    c = {'docs': 0, 'chars': 0, 'text_layer': 0, 'no_text': 0,
         'ocr_pages': 0, 'need_pages': 0, 'age_h': None, 'at': None}
    if os.path.exists(CMETA):
        n = ch = tl = nt = ocr = need = 0
        for ln in open(CMETA, encoding='utf-8'):
            if not ln.strip():
                continue
            try:
                o = json.loads(ln)
            except Exception:
                continue
            n += 1
            ch += int(o.get('chars') or 0) + int(o.get('ocr_chars') or 0)
            if o.get('text_layer') is True:
                tl += 1
            if not o.get('chars') and not o.get('ocr_chars'):
                nt += 1
            ocr += int(o.get('ocr_pages') or 0)
        c.update(docs=n, chars=ch, text_layer=tl, no_text=nt, ocr_pages=ocr, need_pages=need)
    if os.path.exists(CSTAMP):
        try:
            cs = json.load(open(CSTAMP, encoding='utf-8'))
            c['at'] = cs.get('at')
            if cs.get('chars') is not None:
                c['chars'] = int(cs['chars'])
            if cs.get('at_ts'):
                c['age_h'] = round((time.time() - float(cs['at_ts'])) / 3600, 1)
        except Exception:
            pass
    return c


def gate_block():
    g = {'changes': 0, 'last': None, 'proposals_total': 0, 'proposals_unjudged': 0}
    judged = set()
    if os.path.exists(CHANGES):
        lines = [ln for ln in open(CHANGES, encoding='utf-8') if ln.strip()]
        g['changes'] = len(lines)
        for ln in lines:
            try:
                o = json.loads(ln)
            except Exception:
                continue
            if o.get('at'):
                g['last'] = o['at']
            if o.get('proposal'):
                judged.add(os.path.splitext(os.path.basename(o['proposal']))[0])
    if os.path.isdir(PROPOSALS):
        names = [f for f in os.listdir(PROPOSALS) if f.endswith('.json')]
        g['proposals_total'] = len(names)
        g['proposals_unjudged'] = len([f for f in names if os.path.splitext(f)[0] not in judged])
    return g


def inbox_block(root):
    ib = {'count': 0, 'oldest_days': None, 'over_limit': False}
    d = os.path.join(root, '90_INBOX')
    if os.path.isdir(d):
        cnt = 0
        oldest = None
        for dp, dn, fn in os.walk(d):
            for f in fn:
                if f == '.gitkeep':
                    continue
                cnt += 1
                try:
                    m = os.path.getmtime(os.path.join(dp, f))
                except OSError:
                    continue
                oldest = m if oldest is None or m < oldest else oldest
        ib['count'] = cnt
        ib['over_limit'] = cnt > 20
        if oldest:
            ib['oldest_days'] = int((time.time() - oldest) / 86400)
    return ib


def sessions_block():
    s = {'count': 0, 'latest': None, 'latest_days': None}
    d = os.path.join(REG, 'sessions')
    if os.path.isdir(d):
        ms = [f for f in os.listdir(d) if f.endswith('.md') and f != 'README.md']
        s['count'] = len(ms)
        if ms:
            last = sorted(ms)[-1]
            s['latest'] = last
            try:
                s['latest_days'] = int((time.time() - os.path.getmtime(os.path.join(d, last))) / 86400)
            except OSError:
                pass
    return s


def git_block(root):
    out = {}
    repos = (('sys', SYS), ('library', root),
             ('output', os.path.join(root, '30_OUTPUT')),
             ('frozen', os.path.join(os.path.expanduser('~'),
                                     'projects', 'entry-infinity')))
    for name, path in repos:
        if not os.path.isdir(os.path.join(path, '.git')):
            out[name] = {'git': False, 'dirty': 0}
            continue
        try:
            r = subprocess.run(['git', '-c', 'safe.directory=*', '-C', path,
                                'status', '--porcelain'],
                               capture_output=True, text=True, timeout=20)
            out[name] = {'git': True,
                         'dirty': len([x for x in r.stdout.splitlines() if x.strip()])}
        except Exception:
            out[name] = {'git': True, 'dirty': None}
    return out


def _map_audit(d):
    """audit_writes.py 的字段名和 ps1 版不一样（ungated/ungated_deleted 而不是 violations），
    这里翻译成 status.json 的老口径，免得界面显示 None。"""
    bad = (d.get('ungated') or []) + (d.get('ungated_deleted') or [])
    return {'ran': True,
            'violations': len(bad) if d.get('mode') == 'compare' else None,
            'changed': d.get('changed'),
            'at': d.get('at'),
            'samples': bad[:5],
            'mode': d.get('mode')}


def audit_block(full):
    a = {'ran': False, 'violations': None, 'changed': None, 'at': None, 'samples': []}
    if not full:
        if os.path.exists(AUDIT):
            try:
                a.update(_map_audit(d))
            except Exception:
                pass
        return a
    try:
        subprocess.run(['/usr/bin/python3', os.path.join(SYS, 'tools', 'audit_writes.py'), '--quiet'],
                       capture_output=True, text=True, timeout=240)
        d = json.load(open(AUDIT, encoding='utf-8'))
        a.update(_map_audit(d))
    except Exception as e:
        a['error'] = str(e)[:80]
    return a


def watch_block():
    w = {'at': None, 'need': None, 'age_min': None}
    if os.path.exists(WATCH):
        try:
            d = json.load(open(WATCH, encoding='utf-8'))
            w['at'] = d.get('at')
            w['need'] = d.get('need')
            if d.get('at'):
                w['age_min'] = int((time.time() - time.mktime(time.strptime(d['at'][:19], '%Y-%m-%dT%H:%M:%S'))) / 60)
        except Exception:
            pass
    return w


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--full', action='store_true')
    ap.add_argument('--quiet', action='store_true')
    a = ap.parse_args()
    t0 = time.time()

    root = str(LIB)
    os.makedirs(STATE, exist_ok=True)
    rules = doctor(a.full)

    bad = len([i for i in ITEMS if i['level'] == 'BAD'])
    warn = len([i for i in ITEMS if i['level'] == 'WARN'])
    concl = ('不能开工（%d 个 BAD / %d 个 WARN）' % (bad, warn) if bad else
             ('可以开工（%d 个提醒）' % warn if warn else '干净，可以开工'))

    status = {
        'at': time.strftime('%Y-%m-%d %H:%M:%S'),
        'at_ts': int(time.time()),
        'root': root,
        'ok': bad == 0,
        'conclusion': concl,
        'site': 'linux',
        'doctor': {'bad': bad, 'warn': warn, 'items': ITEMS},
        'index': index_block(),
        'content': content_block(),
        'gate': gate_block(),
        'audit': audit_block(a.full),
        'watch': watch_block(),
        'inbox': inbox_block(root),
        'sessions': sessions_block(),
        'git': git_block(root),
        'gc': {'ran': False},
        'tasks': [],
        'mirror': None,
        'check': None,
    }
    status['duration_ms'] = int((time.time() - t0) * 1000)

    with open(os.path.join(STATE, 'status.json'), 'w', encoding='utf-8') as fh:
        json.dump(status, fh, ensure_ascii=False, indent=1)

    hb = os.path.join(STATE, 'heartbeat.jsonl')
    line = json.dumps({'at': status['at'], 'ok': status['ok'], 'bad': bad, 'warn': warn,
                       'inbox': status['inbox']['count'], 'index_files': status['index']['files'],
                       'ms': status['duration_ms']}, ensure_ascii=False)
    with open(hb, 'a', encoding='utf-8') as fh:
        fh.write(line + '\n')
    try:
        lines = open(hb, encoding='utf-8').read().splitlines()
        if len(lines) > 1000:
            with open(hb, 'w', encoding='utf-8') as fh:
                fh.write('\n'.join(lines[-1000:]) + '\n')
    except OSError:
        pass

    if not a.quiet:
        print('心跳已写：%s' % os.path.join(STATE, 'status.json'))
        print('  %s  %s  索引 %s 条  收件箱 %s 件  用时 %d ms'
              % (status['at'], concl, status['index']['files'],
                 status['inbox']['count'], status['duration_ms']))
        for i in ITEMS:
            if i['level'] != 'OK':
                print('  %-4s %s' % (i['level'], i['msg']))
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main())
