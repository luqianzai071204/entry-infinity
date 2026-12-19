"""build.py — 内容导航索引生成器（阶段 2）

要解决的不是"全文检索"，是**想不起用词时找不到文件**：
每份文档一句话摘要 + 3 个标签，先选文件、再进段。

三条设计：
  1. 只摘要"人写的、有判断价值的"文件（Tier A），第三方文档只做目录级登记。
     全库 2227 份 md/txt，全摘要要 50 分钟且大部分是 node 包 README，不值。
  2. 增量：记录 size+mtime 作为签名，没变就不重跑。改一个文件只重算一个。
  3. 模型只说"这份文件在讲什么"，不评价、不建议。摘要错了顶多搜不到，
     不会污染任何资产——索引是派生数据，随时可重建。

用法：
  python build.py            # 增量跑
  python build.py --full     # 全量重算
  python build.py --limit 20 # 只跑前 20 个（试水）
"""
import argparse
import json
import os
import re
import subprocess
import sys
import time
import urllib.request

from paths import SYS, LIB_S as ROOT, IDX
OUT = str(IDX)
FILES = os.path.join(OUT, 'files.jsonl')
UNITS = os.path.join(OUT, 'units.jsonl')
GK = os.path.join(ROOT, '20_WORK', '23_草稿', 'gatekeeper')
PORT = 18086
MODEL = '4b-q8'
_STARTED = False   # 本次运行是否自己拉起了模型服务（是则收尾要关掉）
_PROC = None       # POSIX 下由本进程 Popen 的服务句柄

EXT = ('.md', '.txt')          # 读正文、生成摘要（Tier A/B）
# 只登记名字、不读正文（Tier C）：省模型调用，但"按文件名找得到"
NAME_EXT = ('.pdf', '.epub', '.mobi', '.azw3', '.djvu', '.doc', '.docx', '.xls', '.xlsx',
            '.ppt', '.pptx', '.csv', '.rtf', '.odt', '.ods', '.odp', '.html', '.htm')
# 代码/配置同样只登记名字；但硬禁区内那些是工具自带的vendor代码，登进去只会淹没搜索
CODE_EXT = ('.ps1', '.psm1', '.py', '.js', '.ts', '.java', '.c', '.h', '.cpp', '.go', '.rs',
            '.sh', '.sql', '.bat', '.cmd', '.vbs', '.json', '.yaml', '.yml')
NOISE_ZONE = ('03_工具与环境/', '07_设备与系统/')   # 也是 gate 的 hard_deny 区，agent 打不开
KW = ('交接|总览|方案|规划|报告|说明|README|判定|复盘|清单|计划|索引|规范|制度|流程'
      '|readme|overview|handoff|plan|report|index|notes|guide')
# 2026-12-15 POSIX 修正：原版用反斜杠拼正则，Linux 上 rel 是 "/"，
# '\' + rel + '\' 拼出 \a/b/c\，排除规则全线失效（索引从 12,451 涨到 114,685）。
# 现在按"目录名"判定，与分隔符无关；路径级规则单独用一个 "/" 版本的正则。
SKIP_DIRS = {'.git', 'node_modules', '_repos', 'TRASH', '_PRIVATE', 'models',
             '_sources', 'edge-wbos', '.venv', 'site-packages', 'dist',
             '_baas_system32_quarantine', '__pycache__', 'sdists-v9', 'cache'}
SKIP = (r'(^|/)(\.git|node_modules|_repos|TRASH|_PRIVATE|models|bin/llama|_sources|edge-wbos|\.venv'
        r'|00_ATLAS/index|site-packages|dist|_baas_system32_quarantine|__pycache__|sdists-v9|uv/cache)(/|$)'
        r'|^00_ATLAS/gate/data/')
SPECIAL_PREFIX = ('30_OUTPUT/', '90_INBOX/', '00_ATLAS/',
                  '20_WORK/21_工程/设定集/', '20_WORK/23_草稿/',
                  '20_WORK/21_工程/chat-infinity/', '20_WORK/22_工具/')

SYS = ('你是文件目录员。读一段文件开头，输出这份文件在讲什么。\n'
       '只输出 JSON：{"s":"一句话摘要，不超过45字，说清它解决什么问题或记录了什么","t":["标签1","标签2","标签3"]}\n'
       '标签是2到5个字的名词，用文件里真实出现的概念，不要凑。不要评价好坏，不要建议改进。')


def health():
    try:
        with urllib.request.urlopen(f'http://127.0.0.1:{PORT}/health', timeout=2) as r:
            return json.loads(r.read().decode())['status'] == 'ok'
    except Exception:
        return False


def ensure_server():
    global _STARTED, _PROC
    if health():
        return
    if os.name != 'nt':
        # POSIX：直接用本机 llama.cpp 拉一个 gguf（没有 gatekeeper 的 pwsh 启动器）。
        # 之前这里硬报「POSIX 无模型服务」，结果 Linux 侧摘要层永远是兜底文本，
        # 11872 条里只有 563 条真摘要（2026-12-19 心跳才发现，因为统计口径也算错了）。
        if os.environ.get('EI_SUMMARY_SERVER') != '1':
            # 2026-12-19 实测：lu 这颗 CPU 上 1.7B-Q4 只有 ~0.25 token/s，
            # 一条 45 字摘要要跑几分钟。默认不启用，宁可写兜底文本；确实要跑
            # 模型摘要时显式 EI_SUMMARY_SERVER=1（或换到有显卡的机器上跑）。
            raise RuntimeError('POSIX 默认不启用本地摘要模型（太慢）；如要强行启用设 EI_SUMMARY_SERVER=1')
        # 2026-12-19：本机 gguf 与 llama.cpp 二进制已整体归档到
        #   ~/cold-archive/20261219-summary-models/（1.7B 实测 0.25 token/s，留着只占盘）。
        # 要恢复本地摘要：把 models/bin 解归档回来，并显式给这两个环境变量。
        srv = os.environ.get('EI_LLAMA_SERVER', '')
        mdl = os.environ.get('EI_SUMMARY_MODEL', '')
        if not (srv and mdl):
            raise RuntimeError('本地摘要模型已归档到 ~/cold-archive/20261219-summary-models/；'
                               '要启用需设 EI_LLAMA_SERVER 与 EI_SUMMARY_MODEL 指回归档后的实体')
        if not (os.path.exists(srv) and os.path.exists(mdl)):
            raise RuntimeError('EI_LLAMA_SERVER / EI_SUMMARY_MODEL 指向的实体不存在')
        print('启动摘要 %s …' % os.path.basename(mdl))
        _PROC = subprocess.Popen([srv, '-m', mdl, '--host', '127.0.0.1', '--port', str(PORT),
                                  '-c', '4096', '-t', '4'],
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(180):
            if health():
                _STARTED = True
                return
            if _PROC.poll() is not None:
                raise RuntimeError('摘要服务退出（码 %s）' % _PROC.returncode)
            time.sleep(1)
        raise RuntimeError('服务 180 秒没起来')
    print(f'启动 {MODEL} …')
    try:
        subprocess.run(['pwsh', '-NoProfile', '-File', os.path.join(GK, 'bin', 'start-server.ps1'),
                        '-Model', MODEL], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=180)
    except Exception as e:
        raise RuntimeError('起不来：%s' % str(e)[:80])
    for _ in range(120):
        if health():
            _STARTED = True          # 只有真起来了才记，否则收尾会去停一个不存在的服务
            return
        time.sleep(1)
    raise RuntimeError('服务没起来')


def ask(path, head):
    body = json.dumps({
        'model': 'local',
        'messages': [{'role': 'system', 'content': SYS},
                     {'role': 'user', 'content': f'文件：{path}\n---\n{head}'}],
        'temperature': 0.2, 'max_tokens': 160, 'stream': False,
        'chat_template_kwargs': {'enable_thinking': False},
    }).encode()
    req = urllib.request.Request(f'http://127.0.0.1:{PORT}/v1/chat/completions',
                                 data=body, headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.loads(r.read().decode())['choices'][0]['message']['content']


def parse(txt, fallback):
    m = re.search(r'\{.*\}', txt, re.S)
    if m:
        for cand in (m.group(0), re.sub(r'\\(?![\\"/bfnrtu])', r'\\\\', m.group(0))):
            try:
                d = json.loads(cand)
                s = str(d.get('s', '')).strip()
                t = [str(x).strip() for x in d.get('t', []) if str(x).strip()][:4]
                if s:
                    return s[:80], t
            except Exception:
                continue
    return fallback, []


def head_of(p, n=1400):
    try:
        with open(p, encoding='utf-8', errors='replace') as f:
            txt = f.read(n * 2)
    except Exception:
        return ''
    txt = re.sub(r'\n{3,}', '\n\n', txt)
    return txt[:n]


def fallback_summary(rel, txt):
    """模型不可用时的兜底：标题 + 首段。宁可粗糙，也不要索引里出现空行。"""
    lines = [x.strip() for x in txt.split('\n') if x.strip()]
    title = ''
    for x in lines[:12]:
        if x.startswith('#'):
            title = x.lstrip('#').strip()
            break
    if not title:
        title = os.path.splitext(os.path.basename(rel))[0]
    body = ''
    for x in lines:
        if not x.startswith('#') and len(x) > 12:
            body = x
            break
    return (title + ('：' + body if body else ''))[:60]


def tier_a(rel, name):
    return rel.startswith(SPECIAL_PREFIX) or bool(re.search(KW, name, re.I)) or name == '_入口.md'


def zone_rank(rel):
    """先算自己的东西，再算第三方：中途被打断时，索引里先有的应该是最该有的。"""
    order = ['30_OUTPUT', '00_ATLAS', '90_INBOX', '20_WORK', '10_SOURCE', '40_ARCHIVE', '03_工具与环境', '07_设备与系统']
    top = rel.split('/')[0]
    return order.index(top) if top in order else 99


def collect():
    """os.scandir 递归：DirEntry 自带 stat，比 os.walk+stat 少一半系统调用。"""
    out = []
    prune = SKIP_DIRS

    def visit(d, base):
        try:
            entries = list(os.scandir(d))
        except OSError:
            return
        for e in entries:
            rel = base + e.name
            try:
                if e.is_dir(follow_symlinks=False):
                    if e.name in prune or re.search(SKIP, rel + '/'):
                        continue
                    visit(e.path, rel + '/')
                    continue
                if not e.is_file(follow_symlinks=False):
                    continue
            except OSError:
                continue
            ext = os.path.splitext(e.name)[1].lower()
            if not (ext in EXT or ext in NAME_EXT or ext in CODE_EXT):
                continue
            if re.search(SKIP, rel):
                continue
            is_text = ext in EXT
            # 工具/设备区里那些 .html/.csv/.docx 是工具自带资源或隔离区缓存，不是我的东西
            if not is_text and rel.startswith(NOISE_ZONE):
                continue
            try:
                st = e.stat(follow_symlinks=False)
            except OSError:
                continue
            if not is_text:
                if st.st_size > 4 * 1024 ** 3:      # 只登记名字，不设下限；超大件不占位
                    continue
                out.append({'path': rel, 'size': st.st_size, 'mtime': int(st.st_mtime), 'tier': 'C'})
                continue
            if st.st_size < 200 or st.st_size > 300000:
                continue
            out.append({'path': rel, 'size': st.st_size, 'mtime': int(st.st_mtime),
                        'tier': 'A' if tier_a(rel, e.name) else 'B'})

    visit(ROOT, '')
    return out


def units_of(all_files):
    """目录级登记：每个目录的文件数、体积、常见格式、最新时间。Tier B 只到这一层。"""
    agg = {}
    for f in all_files:
        d = os.path.dirname(f['path']) or '.'
        a = agg.setdefault(d, {'dir': d, 'n': 0, 'kb': 0, 'mt': 0, 'ext': {}})
        a['n'] += 1
        a['kb'] += f['size'] // 1024
        a['mt'] = max(a['mt'], f['mtime'])
        e = os.path.splitext(f['path'])[1].lower()
        a['ext'][e] = a['ext'].get(e, 0) + 1
    rows = []
    for a in agg.values():
        exts = sorted(a['ext'].items(), key=lambda x: -x[1])[:3]
        rows.append({'dir': a['dir'], 'n': a['n'], 'kb': a['kb'],
                     'mt': time.strftime('%Y-%m-%d', time.localtime(a['mt'])),
                     'ext': ','.join(e for e, _ in exts)})
    return sorted(rows, key=lambda x: x['dir'])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--full', action='store_true')
    ap.add_argument('--limit', type=int, default=0)
    ap.add_argument('--force-summary', action='store_true',
                    help='Tier A 全部重算（兜底文本升级成模型摘要用）')
    a = ap.parse_args()
    os.makedirs(OUT, exist_ok=True)

    prev = {}
    migrated = 0
    if os.path.exists(FILES) and not a.full:
        for line in open(FILES, encoding='utf-8'):
            r = json.loads(line)
            # Windows 时代的索引是反斜杠路径：统一成 "/" 再接续，摘要不必重算
            if '\\' in r.get('path', ''):
                r['path'] = r['path'].replace('\\', '/')
                migrated += 1
            prev[r['path']] = r
        if migrated:
            print(f'旧索引路径归一：{migrated} 条反斜杠路径转 POSIX（摘要保留）')

    allf = collect()
    todo = [f for f in allf if f['tier'] == 'A']
    todo.sort(key=lambda f: (zone_rank(f['path']), f['path'].count('\\'), f['path']))
    changed = [f for f in todo
               if a.full or a.force_summary or f['path'] not in prev
               or not prev[f['path']].get('s')          # 从 Tier B 升上来的（先前没摘要）
               or prev[f['path']].get('size') != f['size']
               or prev[f['path']].get('mtime') != f['mtime']]
    print(f'收集 {len(allf)} 份，Tier A {len(todo)}，需重算 {len(changed)}')
    if a.limit:
        changed = changed[:a.limit]

    ok = fail = 0
    t0 = time.time()
    for i, f in enumerate(changed, 1):
        txt = head_of(os.path.join(ROOT, f['path']))
        src = 0                      # 0=兜底（标题+首段），1=模型写的
        if len(txt) < 80:
            s, tags = fallback_summary(f['path'], txt), []
            ok += 1
        else:
            if not health():
                # Linux 上没有 gatekeeper 的 llama 服务；起不来就退回"标题+首段"。
                # 宁可摘要粗糙，也不要整个索引构建因为一个 4B 模型缺席而崩掉。
                try:
                    ensure_server()
                except Exception as e:
                    print(f'  ! 本地摘要模型不可用（{str(e)[:60]}），本轮全部走兜底摘要')
            try:
                s, tags = parse(ask(f['path'], txt), fallback_summary(f['path'], txt))
                ok += 1
                src = 1
            except Exception as e:
                s, tags = fallback_summary(f['path'], txt), []
                fail += 1
                print(f'  ! {f["path"]}: {str(e)[:60]}')
        prev[f['path']] = {'path': f['path'], 'size': f['size'], 'mtime': f['mtime'],
                           'tier': 'A', 's': s, 'tags': tags, 'm': src,
                           'date': time.strftime('%Y-%m-%d', time.localtime(f['mtime']))}
        if i % 20 == 0:
            el = time.time() - t0
            print(f'  {i}/{len(changed)}  {el/i:.1f}s/个  剩约 {(len(changed)-i)*el/i/60:.1f} 分')

    # Tier B / C 只留路径与元信息，不留摘要
    for f in allf:
        if f['tier'] == 'B':
            old = prev.get(f['path'])
            prev[f['path']] = {'path': f['path'], 'size': f['size'], 'mtime': f['mtime'],
                              'tier': 'B', 's': (old or {}).get('s', ''), 'tags': [],
                              'm': (old or {}).get('m', 0),
                              'date': time.strftime('%Y-%m-%d', time.localtime(f['mtime']))}
        elif f['tier'] == 'C':
            prev[f['path']] = {'path': f['path'], 'size': f['size'], 'mtime': f['mtime'],
                              'tier': 'C', 's': '', 'tags': [],
                              'date': time.strftime('%Y-%m-%d', time.localtime(f['mtime']))}

    # 库里已经不存在 / 已被排除的文件，从索引里剔掉
    alive = {f['path'] for f in allf}
    gone = [p for p in prev if p not in alive]
    for p in gone:
        prev.pop(p, None)
    if gone:
        print(f'剔出 {len(gone)} 条（已删或被排除）')

    with open(FILES, 'w', encoding='utf-8') as fh:
        for p in sorted(prev):
            fh.write(json.dumps(prev[p], ensure_ascii=False) + '\n')
    with open(UNITS, 'w', encoding='utf-8') as fh:
        for u in units_of(allf):
            fh.write(json.dumps(u, ensure_ascii=False) + '\n')

    tierA = sum(1 for r in prev.values() if r['tier'] == 'A' and r['s'])
    tierC = sum(1 for r in prev.values() if r['tier'] == 'C')
    with open(os.path.join(OUT, 'stamp.json'), 'w', encoding='utf-8') as fh:
        json.dump({'at': time.strftime('%Y-%m-%dT%H:%M:%S'),
                   'at_ts': int(time.time()),
                   'files': len(prev), 'summarized': tierA, 'named': tierC,
                   'pending': 0 if a.limit == 0 else len(changed)}, fh, ensure_ascii=False, indent=1)
    print(f'\n完成：本轮 {ok} 成功 / {fail} 失败，用时 {(time.time()-t0)/60:.1f} 分')
    print(f'索引：{len(prev)} 条（带摘要 {tierA} 条 / 仅登记名字 {tierC} 条）→ {FILES}')
    print(f'目录：{len(units_of(allf))} 条 → {UNITS}')

    # 只关自己起来的那个：4B-Q8 占 5662/6144 MiB，留着会把显卡锁死
    if _STARTED and os.name != 'nt' and _PROC is not None:
        _PROC.terminate()
        try:
            _PROC.wait(timeout=20)
        except Exception:
            _PROC.kill()
        print('摘要服务已关闭（本次由 build.py 启动）')
    elif _STARTED:
        subprocess.run(['pwsh', '-NoProfile', '-File', os.path.join(GK, 'bin', 'start-server.ps1'), '-Stop'],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        print('模型服务已关闭（本次由 build.py 启动）')


LOCK = os.path.join(OUT, '.build.lock')


def _take_lock():
    """同时只许一个构建跑：watch.py 每 10 分钟一次，人手一次，撞一起会写出半截索引。"""
    try:
        fd = os.open(LOCK, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    except FileExistsError:
        age = time.time() - os.path.getmtime(LOCK)
        if age > 1800:                      # 半小时还没完，按死锁处理，清掉重来
            os.remove(LOCK)
            fd = os.open(LOCK, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        else:
            print(f'已有构建在跑（锁 {age:.0f} 秒），本轮跳过')
            sys.exit(3)
    os.write(fd, str(os.getpid()).encode())
    os.close(fd)
    return lambda: (os.path.exists(LOCK) and os.remove(LOCK))


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    _drop = _take_lock()
    try:
        main()
    finally:
        _drop()