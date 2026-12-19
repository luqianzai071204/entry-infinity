r"""nav.py — 在内容导航索引里找东西（阶段 2）

为什么不用向量：上一轮实测词法字面组 recall@10 0.88、语义组 0.12，缺口在文档级就发生了；
而真正的痛点是"想不起原文用词"。摘要 + 标签正好补这个口子——摘要用的是别人写过的说法，
不一定和你记得的词一样，所以按摘要、标签、路径三处分别加权命中。

打分是带 IDF 的：像"服务器""说明"这种到处都有的词权重会被压到接近 0，
"迁移""守门"这种稀有的词才有分量。没有 IDF 时搜"服务器迁移"会被一堆测试用例顶掉。
"""
import argparse
import json
import os
import re
import subprocess
import sys
import time

import paths as P                       # 唯一路径出处：索引数据在 00_ATLAS/index
IDX = str(P.IDX)
FILES = str(P.IDX / 'files.jsonl')
STAMP = str(P.IDX / 'stamp.json')
UNITS = str(P.IDX / 'units.jsonl')
QUERIES = str(P.IDX / 'queries.jsonl')
BUILD = str(P.INDEX_C / 'build.py')
from paths import LIB as _LIB
GK = os.path.join(str(_LIB), '20_WORK', '23_草稿', 'gatekeeper')
ROOT = str(_LIB)


def load(p):
    if not os.path.exists(p):
        return []
    return [json.loads(x) for x in open(p, encoding='utf-8')]


def terms_of(q):
    """中英混合切词：中文取 2-gram（短查询再补 1-gram），英文/数字取词。"""
    q = q.strip().lower()
    out = set()
    for w in re.findall(r'[a-z0-9_.#\-]{2,}', q):
        out.add(w)
    for run in re.findall(r'[\u4e00-\u9fff]+', q):
        if len(run) <= 2:
            out.add(run)
            continue
        for i in range(len(run) - 1):
            out.add(run[i:i + 2])
        if len(run) <= 4:
            out.add(run)
    return {t for t in out if t}


def text_terms(rec):
    """把一条记录变成词集合，用于算 IDF（和查询走同一套切词，口径一致）。"""
    txt = rec['path'] + ' ' + (rec.get('s') or '') + ' ' + ' '.join(rec.get('tags') or [])
    return terms_of(txt)


def build_df(rows):
    df = {}
    for r in rows:
        for t in text_terms(r):
            df[t] = df.get(t, 0) + 1
    return df


def score(rec, ts, q, df=None, n=1):
    import math
    s = (rec.get('s') or '').lower()
    tags = [t.lower() for t in rec.get('tags') or []]
    path = rec['path'].lower()
    name = os.path.basename(path)
    v = 0.0
    if q in s:
        v += 10
    if any(q in t for t in tags):
        v += 8
    if q in name:
        v += 6
    for t in ts:
        # IDF：到处都有的词（服务器、说明）几乎不加分；稀有的词（迁移、守门）才有分量
        w = 1.0 if df is None else (math.log((n + 1) / (df.get(t, 0) + 1)) + 1.0)
        if t in name:
            v += 5 * w
        if t in path:
            v += 1.5 * w
        if t in s:
            v += 3 * w
        if any(t == x or t in x for x in tags):
            v += 4 * w
    return v / (1 + 0.25 * len(ts))


def _stamp_at():
    try:
        d = json.load(open(STAMP, encoding='utf-8'))
        return d, float(d.get('at_ts') or 0)
    except Exception:
        return {}, 0.0


def stale_reason(rows, at_ts):
    """判断索引是否需要增量补。返回 (是否陈旧, 说明)。

    两步：一是有没有已入册的文件被改过；二是有没有目录新增/删除了文件
    （目录 mtime 会变，所以不用遍历文件）。两者都只 stat，不读内容。
    """
    if not at_ts:
        return True, '缺 stamp.json'
    newest = 0.0
    for r in rows:
        p = os.path.join(ROOT, r['path'])
        try:
            m = os.stat(p).st_mtime
        except OSError:
            continue
        if m > newest:
            newest = m
    if newest > at_ts:
        return True, f'有文件比索引新 {time.strftime("%m-%d %H:%M", time.localtime(newest))}'
    units = load(UNITS)
    dn = 0.0
    for u in units:
        try:
            m = os.stat(os.path.join(ROOT, u['dir'])).st_mtime
        except OSError:
            continue
        if m > dn:
            dn = m
    if dn > at_ts:
        return True, '有目录的成员变了（可能新增文件）'
    return False, ''


def server_up(port=18086):
    import urllib.request
    try:
        with urllib.request.urlopen(f'http://127.0.0.1:{port}/health', timeout=2) as r:
            return r.status == 200
    except Exception:
        return False


def refresh(verbose=True):
    """增量补索引。模型服务原先没起，补完就关掉，不占显存。"""
    was_up = server_up()
    if verbose:
        print('索引有点旧，先增量补一下（只算变了的文件）……')
    try:
        r = subprocess.run([sys.executable, BUILD], cwd=IDX, capture_output=True, text=True,
                           encoding='utf-8', errors='replace', timeout=900)
    except subprocess.TimeoutExpired:
        if verbose:
            print('  索引 build 超过 900s，本轮放弃（下一轮计划任务重来）')
        return False
    tail = [x for x in (r.stdout or '').strip().splitlines() if x.strip()][-2:]
    if verbose:
        for t in tail:
            print('  ' + t)
    if not was_up and os.name == 'nt':
        subprocess.run(['pwsh', '-NoProfile', '-File', os.path.join(GK, 'bin', 'start-server.ps1'), '-Stop'],
                       capture_output=True)
        if verbose:
            print('  模型服务已关闭')
    return r.returncode == 0


def log_query(q, zone, hit, took_ms):
    """把每次查询记下来。没找到的时候，就是以后最值钱的那条数据——
    真实问法比任何构造的题都准。标答案用 --found。"""
    rec = {'at': time.strftime('%Y-%m-%dT%H:%M:%S'), 'q': q, 'zone': zone,
           'ms': int(took_ms), 'n': len(hit),
           'top': [h['path'] for _, h in hit[:3]], 'found': None}
    with open(QUERIES, 'a', encoding='utf-8') as fh:
        fh.write(json.dumps(rec, ensure_ascii=False) + '\n')


def mark_found(path):
    """把"我最后在哪找到的"贴到最近一条还没标的查询上。"""
    if not os.path.exists(QUERIES):
        print('还没有查询记录。')
        return
    rows = [json.loads(x) for x in open(QUERIES, encoding='utf-8') if x.strip()]
    for r in reversed(rows):
        if not r.get('found'):
            r['found'] = path
            with open(QUERIES, 'w', encoding='utf-8') as fh:
                for x in rows:
                    fh.write(json.dumps(x, ensure_ascii=False) + '\n')
            print(f'已标记：{r["q"]} → {path}')
            return
    print('最近的查询都已标记过。')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('query', nargs='?')
    ap.add_argument('--top', type=int, default=10)
    ap.add_argument('--zone', default='')
    ap.add_argument('--dirs', action='store_true')
    ap.add_argument('--md', default='')
    ap.add_argument('--json', action='store_true')
    ap.add_argument('--found', default='', help='贴到最近一条查询上：我最后是在这个文件里找到的')
    ap.add_argument('--no-refresh', action='store_true', help='不做懒更新，直接用现有索引')
    ap.add_argument('--quiet', action='store_true')
    a = ap.parse_args()

    if a.found:
        mark_found(a.found)
        return

    if a.md:
        files = load(FILES)
        A = [f for f in files if f.get('s')]
        A.sort(key=lambda r: (r['path'].split('/')[0], r['path']))
        lines = ['# 导航索引',
                 '',
                 f'> 共 {len(files)} 个文本文件入册，其中 {len(A)} 份有一句话摘要（Tier A）。',
                 '> 由 `nav.py --md` 生成，模型只写"这份文件在讲什么"。**此文件可重新生成，不要手改。**',
                 '']
        cur = None
        for r in A:
            z = r['path'].split('/')[0]
            if z != cur:
                lines += ['', f'## {z}', '']
                cur = z
            tag = ('　`' + '/'.join(r['tags']) + '`') if r.get('tags') else ''
            lines.append(f"- **{r['path']}**（{r.get('date','')}）— {r['s']}{tag}")
        out = os.path.abspath(a.md)
        with open(out, 'w', encoding='utf-8') as fh:
            fh.write('\n'.join(lines) + '\n')
        # 生成即记账：账区文件由脚本写，但必须留账，否则审计会当成"人偷偷改的"
        try:
            sys.path.insert(0, str(P.SYS / 'gate'))
            import gate_core as _G
            _G.note_event('generated', out, tool='nav.py --md')
        except Exception:
            pass
        print(f'已导出 {out}（{len(A)} 条摘要）')
        return

    if not a.query:
        ap.error('给一个查询，或用 --md 导出')

    if a.dirs:
        rows = load(UNITS)
        ts = terms_of(a.query)
        if a.zone:
            rows = [r for r in rows if r['dir'].startswith(a.zone)]
        df = build_df([{'path': r['dir'], 's': '', 'tags': []} for r in rows])
        sc = [(score({'path': r['dir'], 's': '', 'tags': []}, ts, a.query.lower(), df, len(rows)), r) for r in rows]
        sc = sorted([x for x in sc if x[0] > 0], key=lambda x: -x[0])
        for s, r in sc[:a.top]:
            print(f"[{s:>4.1f}] {r['n']:>4} 个 {r['kb']:>6} KB  {r['mt']}  {r['dir']}")
        if not sc:
            print('没匹配到目录。')
        return

    rows = load(FILES)
    if not a.no_refresh and os.environ.get('NAV_NO_REFRESH') != '1':
        st, why = _stamp_at()
        stale, reason = stale_reason(rows, st.get('at_ts') or 0)
        if stale:
            if not a.quiet:
                print(f'（{reason}）')
            refresh(verbose=not a.quiet)
            rows = load(FILES)
    t0 = time.time()
    ts = terms_of(a.query)
    if a.zone:
        rows = [r for r in rows if r['path'].startswith(a.zone)]
    df = build_df(rows)
    scored = [(score(r, ts, a.query.lower(), df, len(rows)), r) for r in rows]
    scored = [x for x in scored if x[0] > 0]
    scored.sort(key=lambda x: (-x[0], x[1].get('date', '')))
    hit = scored[:a.top]
    if not a.json:
        log_query(a.query, a.zone, hit, (time.time() - t0) * 1000)

    if a.json:
        print(json.dumps([{'score': round(s, 1), **r} for s, r in hit], ensure_ascii=False, indent=1))
        return
    if not hit:
        print('没匹配到。试试更短的词，或用 --dirs 看目录级。')
        return
    for i, (s, r) in enumerate(hit, 1):
        print(f'{i:>2}. [{s:>4.0f}] {r["path"]}')
        if r.get('s'):
            print(f'      {r["s"]}' + (f'　〔{"/".join(r["tags"])}〕' if r.get('tags') else ''))
        print(f'      {r.get("date","")}  {r.get("size",0)//1024} KB')


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    main()