#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
assetcli —— AI Agent 用的唯一命令行接触面
所有写操作都走本机调度器（127.0.0.1:8898）→ 门禁 → 落盘。本 CLI 自己不写文件。

常用：
  assetcli status                     系统状态（1 秒）
  assetcli health                     调度器活着没
  assetcli find "守门模型"            反查"这东西叫什么、在哪"
  assetcli propose --intent create --target "30_OUTPUT\\31_交付\\工程\\x.md" --reason "……"
  assetcli apply --token ID --target "…" --file C:\\Temp\\x.md
  assetcli write --target "…" --file C:\\Temp\\x.md --reason "…"      # propose+apply 一步版（仍走门）
  assetcli audit                      未走门写入
  assetcli log --type changes -n 20   看日志（changes|sched|watch|heartbeat|ocr）
  assetcli doc constitution           读宪法/STATUS/入口/教训
  assetcli open                       打开网页控制台

退出码：0 成功；2 参数/用法错；3 调度器不可达；4 门禁 DENY/OWNER；5 服务端报错。
"""
import argparse
import base64
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
import webbrowser

SVC = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))   # …\service
SYS = os.path.dirname(SVC)
sys.path.insert(0, SYS)
import paths as P                                           # noqa: E402
REG = P.ATLAS_S
BASE = os.environ.get('ASSET_SCHED', 'http://127.0.0.1:8898')
PANEL = os.environ.get('ASSET_PANEL', 'http://127.0.0.1:8899')

try:
    sys.stdout.reconfigure(encoding='utf-8')
except Exception:
    pass


def key():
    k = os.environ.get('ASSET_KEY')
    if k:
        return k.strip()
    p = os.path.join(SVC, 'state', 'sched.key')
    if os.path.exists(p):
        return open(p, 'r', encoding='utf-8-sig').read().strip()
    die('找不到调度器 key（%s）。检查 asset-sched.service 是否已启动' % p, 3)


def die(msg, code=5):
    print('✗ ' + msg)
    sys.exit(code)


def call(path, payload=None, timeout=120):
    url = BASE + path
    data = None
    headers = {'Accept': 'application/json'}
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        headers['Content-Type'] = 'application/json'
    headers['X-Asset-Key'] = key()
    req = urllib.request.Request(url, data=data, headers=headers, method='POST' if data else 'GET')
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode('utf-8', 'replace'))
    except urllib.error.HTTPError as e:
        body = e.read().decode('utf-8', 'replace')
        if e.code in (401, 403):
            # key 不对时以前会把空对象当结果返回，命令照样 exit 0 —— 最坏的一种"假成功"。
            die('鉴权失败（HTTP %s）：ASSET_KEY 和调度器的不一致。key 在 service\\state\\sched.key'
                '（跨机时把它设进环境变量 ASSET_KEY）' % e.code, 3)
        try:
            d = json.loads(body)
        except Exception:
            die('HTTP %s：%s' % (e.code, body[:300]), 5)
        if isinstance(d, dict) and d.get('ok') is False:
            die('服务端报错（HTTP %s）：%s' % (e.code, d.get('error') or d), 5)
        return d
    except (urllib.error.URLError, ConnectionError, OSError) as e:
        die('调度器不可达（%s）。检查 asset-sched.service（systemctl --user status asset-sched）\n  原因：%s' % (BASE, e), 3)


# ---------- 命令 ----------
def cmd_health(a):
    try:
        with urllib.request.urlopen(BASE + '/health', timeout=5) as r:
            d = json.loads(r.read().decode('utf-8', 'replace'))
    except Exception as e:
        die('调度器不可达（%s）：%s' % (BASE, e), 3)
    print('调度器在线  pid=%s  内容根=%s' % (d.get('pid'), d.get('root')))
    return d


def cmd_status(a):
    d = call('/status')
    if d.get('ok') is False and not d.get('doctor'):
        die('拿不到状态：%s' % (d.get('error') or d.get('hint') or d), 5)
    if a.json:
        print(json.dumps(d, ensure_ascii=False, indent=2))
        return d
    doc = d.get('doctor') or {}
    idx = d.get('index') or {}
    con = d.get('content') or {}
    gate = d.get('gate') or {}
    aud = d.get('audit') or {}
    wat = d.get('watch') or {}
    inb = d.get('inbox') or {}
    ses = d.get('sessions') or {}
    git = d.get('git') or {}
    dirty = sum(int((git.get(k) or {}).get('dirty') or 0) for k in git)
    age_h = (d.get('status_age_s') or 0) / 3600.0
    when = d.get('status_at') or d.get('at') or ''
    from_when = ('（%.1f 小时前的快照）' % age_h) if age_h >= 0.5 else ''
    print('── 状态 ──  %s %s' % (when, from_when))
    print('  结论　　 %s' % (d.get('conclusion') or '?'))
    print('  体检　　 FAIL %s / WARN %s%s' % (doc.get('bad', '?'), doc.get('warn', '?'), from_when))
    print('  索引　　 %s 条（摘要 %s · 仅名字 %s）  %s 小时前%s' % (
        idx.get('files', '?'), idx.get('with_summary', '?'), idx.get('named', '-'),
        idx.get('age_h', '?'), '（现算）' if idx.get('live') else ''))
    print('  内容层　 %s 册 / %s 万字' % (con.get('docs', '?'), round((con.get('chars') or 0) / 10000)))
    print('  门禁　　 变更记录 %s 条 ｜ 提案 %s 份' % (gate.get('changes', '?'), gate.get('proposals_total', '?')))
    ung = len(aud.get('ungated') or []) + len(aud.get('ungated_deleted') or [])
    print('  写入审计 未走门 %s 条（%s）' % (ung if aud else '-', aud.get('at') or '未跑'))
    print('  索引自更新 %s 分钟前，重算 %s 条' % (wat.get('age_min', '?'), wat.get('need', '?')))
    print('  收件箱　 %s 个（最老 %s 天）' % (inb.get('count', '?'), inb.get('oldest_days', '?')))
    print('  决策链　 %s 份，最近 %s' % (ses.get('count', '?'), ses.get('latest', '?')))
    print('  未提交　 %s 处' % dirty)
    print('  内容根　 %s' % (d.get('root', '?')))
    return d


def cmd_find(a):
    d = call('/find?q=' + urllib.parse.quote(a.query))
    detail = d.get('detail') or []
    if a.json:
        print(json.dumps(d, ensure_ascii=False, indent=2))
        if d.get('ok') is False:
            sys.exit(5)
        return d
    if d.get('ok') is False:
        # 以前这里会把"检索没跑起来"说成"没找到"，调用方于是以为库里确实没有。
        die('检索失败：%s' % (d.get('error') or d), 5)
    if not detail:
        print('没找到。换个更口语的说法，或者用 index\\content_search.py 搜书里的原话。')
        return d
    blocks = []
    cur = None
    for line in detail:
        st = line.strip()
        if st[:1].isdigit() and '. [' in st[:8]:
            cur = [line.rstrip()]
            blocks.append(cur)
        elif cur is not None:
            cur.append(line.rstrip())
    for b in blocks[:a.limit]:
        for ln in b:
            print(ln)
    return d


def cmd_propose(a):
    payload = {
        'agent': a.agent,
        'intent': a.intent,
        'targets': [t.strip() for t in a.target.split(',') if t.strip()] if a.target else [],
        'reason': a.reason,
    }
    d = call('/propose', payload)
    dec = d.get('decision')
    print('判定 %s' % dec)
    if d.get('token'):
        print('令牌 %s（24 小时内有效，一次性）' % d['token'])
        print('下一步：assetcli apply --token %s --target "%s" --file <本地文件>' % (d['token'], payload['targets'][0] if payload['targets'] else ''))
    if d.get('why') or d.get('reason'):
        print('依据 %s' % (d.get('why') or d.get('reason')))
    if dec != 'ALLOW':
        sys.exit(4)
    return d


def _content(a):
    if a.file:
        p = os.path.abspath(a.file)
        if not os.path.exists(p):
            die('文件不存在：%s' % p, 2)
        return open(p, 'rb').read(), None
    if a.text is not None:
        return a.text.encode('utf-8'), None
    if a.base64:
        return None, a.base64
    die('要给内容：--file <路径> 或 --text "..."', 2)


def cmd_owner(a):
    d = call('/owner', {'proposal': a.proposal, 'owner': a.by})
    dec = d.get('decision')
    print('人确认结果 %s' % dec)
    if d.get('token'):
        print('令牌 %s（24 小时、一次性；现在可以 apply/delete/move 了）' % d['token'])
    for line in (d.get('detail') or []):
        print('  %s' % line)
    if dec != 'ALLOW':
        sys.exit(4)
    return d


def cmd_apply(a):
    payload = {'agent': a.agent, 'token': a.token, 'target': a.target}
    if getattr(a, 'move_to', None):
        payload['move_to'] = a.move_to
    if a.file or (getattr(a, 'text', None) is not None) or getattr(a, 'base64', None):
        raw, b64 = _content(a)
        if b64:
            payload['content_base64'] = b64
        else:
            payload['content'] = raw.decode('utf-8', 'replace')
    d = call('/apply', payload)
    if not d.get('ok', False):
        die('落盘失败：%s' % (d.get('error') or d.get('detail') or d), 5)
    print('✓ 已执行 %s' % a.target)
    for line in (d.get('detail') or []):
        print('  %s' % line)
    return d


def cmd_delete(a):
    p = call('/propose', {'agent': a.agent, 'intent': 'delete',
                          'targets': [t.strip() for t in a.target.split(',') if t.strip()],
                          'reason': a.reason})
    if p.get('decision') != 'ALLOW':
        print('判定 %s —— 没动。%s' % (p.get('decision'), p.get('why') or p.get('reason') or ''))
        if p.get('proposal_id'):
            print('人确认后继续：assetcli owner --proposal %s --by "<确认人>"，再重跑本命令' % p['proposal_id'])
        sys.exit(4)
    d = call('/apply', {'agent': a.agent, 'token': p['token'], 'target': a.target.split(',')[0].strip()})
    if not d.get('ok', False):
        die('弃置失败：%s' % (d.get('error') or d.get('detail') or d), 5)
    print('✓ 已弃置（进 TRASH，不真删） %s' % a.target)
    for line in (d.get('detail') or []):
        print('  %s' % line)
    return d


def cmd_move(a):
    targets = [a.target.strip(), a.dest.strip()]
    p = call('/propose', {'agent': a.agent, 'intent': a.intent, 'targets': targets, 'reason': a.reason})
    if p.get('decision') != 'ALLOW':
        print('判定 %s —— 没动。%s' % (p.get('decision'), p.get('why') or p.get('reason') or ''))
        if p.get('proposal_id'):
            print('人确认后继续：assetcli owner --proposal %s --by "<确认人>"，再重跑本命令' % p['proposal_id'])
        sys.exit(4)
    d = call('/apply', {'agent': a.agent, 'token': p['token'], 'target': targets[0], 'move_to': targets[1]})
    if not d.get('ok', False):
        die('搬移失败：%s' % (d.get('error') or d.get('detail') or d), 5)
    print('✓ 已搬移 %s → %s' % (targets[0], targets[1]))
    for line in (d.get('detail') or []):
        print('  %s' % line)
    return d


def cmd_write(a):
    targets = [t.strip() for t in a.target.split(',') if t.strip()]
    p = call('/propose', {'agent': a.agent, 'intent': a.intent, 'targets': targets, 'reason': a.reason})
    if p.get('decision') != 'ALLOW':
        print('判定 %s —— 没写。%s' % (p.get('decision'), p.get('why') or p.get('reason') or ''))
        sys.exit(4)
    raw, b64 = _content(a)
    payload = {'agent': a.agent, 'token': p['token'], 'target': targets[0]}
    if b64:
        payload['content_base64'] = b64
    else:
        payload['content'] = raw.decode('utf-8', 'replace')
    d = call('/apply', payload)
    if not d.get('ok', False):
        die('落盘失败：%s' % (d.get('error') or d), 5)
    print('✓ ALLOW → 已落盘 %s' % targets[0])
    for line in (d.get('detail') or [])[:2]:
        print('  %s' % line)
    return d


def _walk_src(src, include, exclude):
    """递归取文件，带着相对路径。--include/--exclude 按文件名或相对路径匹配。"""
    import fnmatch
    inc = [x.strip() for x in (include or '').split(',') if x.strip()]
    exc = [x.strip() for x in (exclude or '').split(',') if x.strip()]
    out = []
    for root, dirs, names in os.walk(src):
        dirs.sort()
        for n in sorted(names):
            full = os.path.join(root, n)
            rel = os.path.relpath(full, src).replace('/', '\\')
            if inc and not any(fnmatch.fnmatch(n, g) or fnmatch.fnmatch(rel, g) for g in inc):
                continue
            if exc and any(fnmatch.fnmatch(n, g) or fnmatch.fnmatch(rel, g) for g in exc):
                continue
            out.append((full, rel, os.path.getsize(full)))
    return out


def _limits():
    """门禁的上限就在 rules.json 里，别在客户端再写一份容易过期的常量。"""
    n, mb = 50, 20
    sysroot = os.environ.get('ASSET_SYS') or SYS
    f = str(P.RULES_PATH)
    try:
        j = json.load(open(f, encoding='utf-8'))
        lim = j.get('limits') or {}
        n = int(lim.get('max_files') or n)
        mb = int(lim.get('max_mb') or mb)
    except Exception:
        pass
    return n, mb


def _put_one_group(items, dest, a, stats, depth=0):
    """提一次案、落一批盘。被拦就拆成单件重试——一个 .reg/.zip 不该拖死整批。"""
    ind = '  ' * depth
    targets = [dest + '\\' + rel for _, rel, _ in items]
    p = call('/propose', {'agent': a.agent, 'intent': a.intent,
                          'targets': targets, 'reason': a.reason})
    dec = p.get('decision')
    print('%s判定 %s（%d 个文件）' % (ind, dec, len(items)))
    if dec == 'ALLOW':
        tok = p['token']
        for full, rel, size in items:
            tgt = dest + '\\' + rel
            raw = open(full, 'rb').read()
            payload = {'agent': a.agent, 'token': tok, 'target': tgt}
            try:
                payload['content'] = raw.decode('utf-8')
            except UnicodeDecodeError:
                payload['content_base64'] = base64.b64encode(raw).decode('ascii')
            d = call('/apply', payload)
            if d.get('ok'):
                stats['written'] += 1
                print('%s  ✓ %s（%d B）' % (ind, tgt, size))
            else:
                stats['failed'] += 1
                stats['failed_list'].append(tgt)
                print('%s  ✗ %s —— %s' % (ind, tgt, d.get('error') or d.get('detail') or '未知错误'))
        return

    if a.split and len(items) > 1:
        print('%s被拦 → 拆成单件重试（要整批严格同进同退，加 --no-split）' % ind)
        for it in items:
            _put_one_group([it], dest, a, stats, depth + 1)
        return

    stats['blocked'] += len(items)
    stats['blocked_list'].append((targets[0], dec))
    for line in (p.get('detail') or []):
        print('%s  %s' % (ind, line))
    # 只有 OWNER 能靠人签字放行；DENY 是硬拦，签字也没用，别给错指引。
    if dec == 'OWNER' and p.get('proposal_id'):
        stats['hints'].append(p['proposal_id'])


def cmd_put(a):
    """整目录入库：一批文件一次提案，然后逐件 apply。

    存在的理由：一次 write 只吃一个文件，42 个文件就是 42 次提案，
    调用方很容易只看到最后一条退出码，中间被拦的没人处理；
    而整目录一次提案又会因为一个 .reg/.zip 整单 DENY、看不出谁卡住。
    所以这里两头都躲开：按门禁上限分批提案，被拦的批自动拆成单件重试。
    """
    src = os.path.abspath(a.src)
    if not os.path.isdir(src):
        die('--src 要目录；单个文件用 write --file', 2)
    dest = (a.dest or '').strip().strip('\\/').replace('/', '\\')
    if not dest:
        die('--dest 是库内目标目录，例如 20_WORK\\23_草稿\\网络分流', 2)

    files = _walk_src(src, a.include, a.exclude)
    if not files:
        die('没匹配到文件：%s（检查 --include/--exclude）' % src, 2)

    lim_n, lim_mb = _limits()
    lim_b = lim_mb * 1024 * 1024
    chunks, cur, cur_b = [], [], 0
    for item in files:
        if cur and (len(cur) >= lim_n or cur_b + item[2] > lim_b):
            chunks.append(cur); cur, cur_b = [], 0
        cur.append(item); cur_b += item[2]
    if cur:
        chunks.append(cur)

    total_mb = sum(x[2] for x in files) / 1048576.0
    print('来源 %s' % src)
    print('目标 %s —— %d 个文件 / %.1f MB；按门禁上限 %d 个 · %d MB 分 %d 批'
          % (dest, len(files), total_mb, lim_n, lim_mb, len(chunks)))

    if a.dry_run:
        for i, ch in enumerate(chunks, 1):
            print('  批 %d（%d 个）：' % (i, len(ch)))
            for _, rel, size in ch:
                print('    %s\\%s（%d B）' % (dest, rel, size))
        print('（--dry-run：没提案、没落盘）')
        return

    stats = {'written': 0, 'blocked': 0, 'failed': 0,
             'blocked_list': [], 'failed_list': [], 'hints': []}
    for i, ch in enumerate(chunks, 1):
        print('第 %d/%d 批 ——' % (i, len(chunks)))
        _put_one_group(ch, dest, a, stats, depth=1)

    print('')
    print('结果：写入 %d　被拦 %d　失败 %d' % (stats['written'], stats['blocked'], stats['failed']))
    if stats['blocked_list']:
        print('被拦的（原样留在来源目录，没动）：')
        for tgt, dec in stats['blocked_list']:
            print('  [%s] %s' % (dec, tgt))
    if stats['hints']:
        print('判 OWNER 的要人签字：assetcli owner --proposal %s --by "<确认人>"，再重跑本命令'
              % stats['hints'][0])
    if any(dec == 'DENY' for _, dec in stats['blocked_list']):
        print('判 DENY 的签字也没用：换个可回溯的格式（先打包成 md/txt 或解包），或由人直接搬。')
    if stats['failed']:
        sys.exit(5)
    if stats['blocked']:
        sys.exit(4)
    return


def cmd_audit(args):
    d = call('/audit', {'snapshot': bool(args.snapshot),
                     'no_atlas': bool(getattr(args, 'no_atlas', False)),
                     'no_sys': bool(getattr(args, 'no_sys', False))}, timeout=900)
    if args.json:
        print(json.dumps(d, ensure_ascii=False, indent=2))
        return d
    au = d.get('audit') or d
    ungated = (list(au.get('ungated') or []) + list(au.get('ungated_deleted') or [])
               + list(au.get('atlas_drift') or []) + list(au.get('sys_drift') or []))
    v = len(ungated)
    print('未记账改动 %s 条（含账区/代码区）｜ 变更 %s ｜ 消失 %s ｜ 扫 %s 文件' % (v, au.get('changed', '?'), au.get('removed', '?'), au.get('scanned', '?')))
    for s in ungated[:10]:
        print('  ! %s' % s)
    if args.snapshot:
        print('基线已重立。')
    if v:
        sys.exit(5)
    return d


def cmd_trace(a):
    """过程 trace：Polaris 发号，Klio 跟随。--new 开一条，无参数看当前。"""
    import time as _t
    tf = P.TRACE_FILE
    if getattr(a, 'new', False):
        label = (a.label or 'sess').strip()
        import re as _re
        label = _re.sub(r'[^\w\u4e00-\u9fa5-]+', '', label)[:12] or 'sess'
        info = {'id': _t.strftime('%Y%m%d-%H%M') + '-' + label,
                'label': label, 'by': a.by or 'main-agent',
                'started': _t.strftime('%Y-%m-%dT%H:%M:%S%z')}
        tf.parent.mkdir(parents=True, exist_ok=True)
        tmp = tf.with_suffix('.json.tmp')
        tmp.write_text(json.dumps(info, ensure_ascii=False, indent=2), encoding='utf-8')
        tmp.replace(tf)
        if a.json:
            print(json.dumps(info, ensure_ascii=False))
        else:
            print('新 trace：%s' % info['id'])
        return info
    try:
        info = json.loads(tf.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        info = {}
    if a.json:
        print(json.dumps(info, ensure_ascii=False))
    else:
        print(info.get('id') or '（未设 trace；asset trace --new --label 窗口X）')
        if info:
            print('  标签 %s　起于 %s　发起 %s' % (info.get('label'), info.get('started'), info.get('by')))
    return info


def cmd_note(a):
    """机制产物自记：generated / declared / drift。写进 changes.jsonl。"""
    import sys as _s
    _s.path.insert(0, os.path.join(SYS, 'gate'))
    import gate_core as G
    r = G.note_event(a.event or 'generated', (a.target or '').split(','), tool=a.tool or '',
                     extra={'reason': a.reason} if a.reason else None,
                     agent=a.agent or 'mechanism')
    if not r:
        die('没写成（目标为空或不可读）')
    print('已记 %s：%d 个目标 → changes.jsonl' % (a.event, len(r['targets'])))
    return r


def cmd_watch(a):
    d = call('/watch', {})
    print(json.dumps(d, ensure_ascii=False))
    return d


def _tail(path, n):
    if not os.path.exists(path):
        return []
    with open(path, 'r', encoding='utf-8-sig', errors='replace') as f:
        lines = [x for x in f.read().splitlines() if x.strip()]
    return lines[-n:][::-1]


def cmd_log(a):
    m = {
        'changes': os.path.join(REG, 'gate', 'changes.jsonl'),
        'sched': os.path.join(SVC, 'state', 'sched.jsonl'),
        'watch': os.path.join(SVC, 'state', 'watch.jsonl'),
        'heartbeat': os.path.join(SVC, 'state', 'heartbeat.jsonl'),
        'ocr': os.path.join(SVC, 'state', 'ocr_drip.jsonl'),
    }
    if a.type not in m:
        die('日志类型只能是：%s' % ', '.join(m), 2)
    rows = _tail(m[a.type], a.n)
    if not rows:
        # 不在本机（或本机没这份日志）：问调度器要，跨机也能看
        d = call('/log?type=%s&n=%d' % (a.type, a.n))
        rows = d.get('rows') or []
    for r in rows:
        try:
            o = json.loads(r)
            print(json.dumps(o, ensure_ascii=False))
        except Exception:
            print(r)
    if not rows:
        print('（空）')
    return rows


DOCS = {
    'constitution': str(P.DOCS / 'CONSTITUTION.md'),
    'status': str(P.DOCS / 'STATUS.md'),
    'lessons': str(P.DOCS / '教训.md'),
    'rules': str(P.DOCS / 'RULES.md'),
}


def cmd_doc(a):
    if a.name == 'entry':
        p = os.path.join(P.LIB_S, '_入口.md')
    else:
        p = DOCS.get(a.name)
    if not p or not os.path.exists(p):
        # 不在本机：从调度器取
        d = call('/doc?name=%s' % a.name)
        if d.get('text'):
            print(d['text'])
            return d.get('path')
        die('没有这份文档：%s（可选 constitution|status|entry|lessons|rules）' % a.name, 2)
    print(open(p, 'r', encoding='utf-8-sig', errors='replace').read())
    return p


def cmd_open(a):
    url = PANEL
    print('打开 %s' % url)
    try:
        webbrowser.open(url)
    except Exception:
        pass
    return url


def main():
    ap = argparse.ArgumentParser(prog='assetcli', description='资产库 AI 接触面（唯一动手入口：调度器 → 门禁）')
    sub = ap.add_subparsers(dest='cmd')

    sub.add_parser('health').set_defaults(f=cmd_health)
    p = sub.add_parser('status'); p.add_argument('--json', action='store_true'); p.set_defaults(f=cmd_status)
    p = sub.add_parser('find'); p.add_argument('query'); p.add_argument('--limit', type=int, default=10)
    p.add_argument('--json', action='store_true'); p.set_defaults(f=cmd_find)

    p = sub.add_parser('propose')
    p.add_argument('--agent', default='main-agent')
    p.add_argument('--intent', default='create', choices=['create', 'update', 'delete', 'move', 'rename'])
    p.add_argument('--target', required=True, help='库内相对路径，多个用逗号')
    p.add_argument('--reason', required=True, help='≥15 字，写清为什么')
    p.set_defaults(f=cmd_propose)

    p = sub.add_parser('owner', help='人确认：把 OWNER 提案变成可用令牌（delete/move 用）')
    p.add_argument('--proposal', required=True, help='提案 id')
    p.add_argument('--by', required=True, help='确认人（写进账本）')
    p.set_defaults(f=cmd_owner)

    p = sub.add_parser('apply')
    p.add_argument('--agent', default='main-agent')
    p.add_argument('--token', required=True)
    p.add_argument('--target', required=True)
    p.add_argument('--move-to', dest='move_to')
    p.add_argument('--file'); p.add_argument('--text'); p.add_argument('--base64')
    p.set_defaults(f=cmd_apply)

    p = sub.add_parser('delete', help='提案→弃置到 TRASH（不真删）')
    p.add_argument('--agent', default='main-agent')
    p.add_argument('--target', required=True)
    p.add_argument('--reason', required=True)
    p.set_defaults(f=cmd_delete)

    p = sub.add_parser('move', help='提案→搬移/改名（新旧路径都进令牌）')
    p.add_argument('--agent', default='main-agent')
    p.add_argument('--intent', default='move', choices=['move', 'rename'])
    p.add_argument('--target', required=True)
    p.add_argument('--dest', required=True)
    p.add_argument('--reason', required=True)
    p.set_defaults(f=cmd_move)

    p = sub.add_parser('write', help='propose+apply 一步版（仍然走门）')
    p.add_argument('--agent', default='main-agent')
    p.add_argument('--intent', default='create', choices=['create', 'update'])
    p.add_argument('--target', required=True)
    p.add_argument('--reason', required=True)
    p.add_argument('--file'); p.add_argument('--text'); p.add_argument('--base64')
    p.set_defaults(f=cmd_write)

    p = sub.add_parser('put', help='整目录入库：一次提案 + 逐件落盘（别再用 42 次 write）')
    p.add_argument('--agent', default='main-agent')
    p.add_argument('--src', required=True, help='本地目录（递归）')
    p.add_argument('--dest', required=True, help='库内目标目录（相对库根）')
    p.add_argument('--include', help='只收这些：*.ps1,*.json（逗号分隔，匹配文件名或相对路径）')
    p.add_argument('--exclude', help='排除这些，写法同上')
    p.add_argument('--intent', default='create', choices=['create', 'update'])
    p.add_argument('--reason', required=True, help='≥15 字，写清为什么')
    p.add_argument('--dry-run', dest='dry_run', action='store_true')
    p.add_argument('--no-split', dest='split', action='store_false',
                   help='整批严格同进同退；默认被拦会拆成单件重试')
    p.set_defaults(f=cmd_put)

    p = sub.add_parser('trace', help='过程 trace：发号/查看')
    p.add_argument('--new', action='store_true'); p.add_argument('--label')
    p.add_argument('--by'); p.add_argument('--json', action='store_true')
    p.set_defaults(f=cmd_trace)

    p = sub.add_parser('note', help='机制产物自记（generated/declared/drift）')
    p.add_argument('--event', default='generated')
    p.add_argument('--target', required=True, help='库根相对路径或绝对路径，逗号分隔')
    p.add_argument('--tool'); p.add_argument('--reason'); p.add_argument('--agent')
    p.set_defaults(f=cmd_note)

    p = sub.add_parser('audit'); p.add_argument('-Snapshot', '--snapshot', action='store_true')
    p.add_argument('--no-atlas', dest='no_atlas', action='store_true', help='不查账区 00_ATLAS')
    p.add_argument('--no-sys', dest='no_sys', action='store_true', help='不查机制代码 02-polaris')
    p.add_argument('--json', action='store_true'); p.set_defaults(f=cmd_audit)
    sub.add_parser('watch').set_defaults(f=cmd_watch)

    p = sub.add_parser('log'); p.add_argument('--type', default='changes')
    p.add_argument('-n', type=int, default=20); p.set_defaults(f=cmd_log)
    p = sub.add_parser('doc'); p.add_argument('name', nargs='?', default='constitution'); p.set_defaults(f=cmd_doc)
    sub.add_parser('open').set_defaults(f=cmd_open)

    a = ap.parse_args()
    if not getattr(a, 'f', None):
        ap.print_help()
        print('\n提示：不知道从哪开始就跑 assetcli status')
        return 0
    a.f(a)
    return 0


if __name__ == '__main__':
    import urllib.parse  # noqa: E402  （cmd_find 用到）
    sys.exit(main())