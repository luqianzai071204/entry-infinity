r"""nav_smart.py — 让小模型替你把口语问题改写成能搜的词（原型，实验台）

动机：`nav.py` 只做字面匹配。口语问法（"怎么防止别的AI乱改文件"）里没有一个词
出现在摘要里，于是分数普遍很低且彼此相近，排序接近噪声。

做法不是"让模型回答"，而是"让模型翻译"：
  1. 让模型把问题改写成 4 条检索关键词（用文档里更可能出现的正式说法）；
  2. 每条改写各跑一遍 `nav.py` 的打分（完全复用，不另造一套）；
  3. 用 RRF（倒数名次融合）合并，原查询也算一路。

为什么用改写真而不是让模型直接读文件：读文件是 O(库大小) 的成本，
改写是 O(1) 成本——一次调用 1 秒，之后仍是本地字面检索。

用法：
  python nav_smart.py "怎么防止别的AI乱改文件"
  python nav_smart.py "显卡能塞多大模型" --top 5 --port 18086 --show-variants
"""
import argparse
import json
import os
import sys
import time
import urllib.request

IDX = r'<content-root>\_REGISTRY\index'
sys.path.insert(0, IDX)
import nav  # noqa: E402

SYS = ('你是检索词改写器。用户会给一句口语问题，你要把它改写成 4 条检索关键词，'
       '供一个只做字面匹配的索引使用。\n'
       '规则：\n'
       '1. 每条一行，2 到 6 个词，词之间用空格分开；\n'
       '2. 用词要像正式文档里的写法，不要口语、不要"怎么""为什么"这类虚词；\n'
       '3. 四条之间角度要不同：一条用同义词、一条用上位概念、一条用可能的专名或数字、一条用反义/对比说法；\n'
       '4. 只输出四行关键词，不要编号，不要解释，不要引号。\n'
       '不要写出你不确定的具体文件名。')

# 语料词表模式：这个库有大量自造词（写入口 / 提案 / 守门 / 复盘 / 单元），
# 模型凭空想只会给出"数据安全策略"这种通用词。把库自己的词表塞给它，让它做"翻译"而不是"联想"。
SYS_VOCAB = ('你是检索词改写器。用户会给一句口语问题，你要把它翻译成这个私人资料库里实际使用的词，'
             '供一个只做字面匹配的索引使用。\n'
             '下面这个库自造了很多词，口语问题里的说法往往对不上。你只能从词表里挑词（可加一个词表里没有但明确同义的词）。\n'
             '输出 4 行，每行 2 到 4 个词，空格分开，不要编号、不要解释、不要引号。\n'
             '四行分别用不同角度：最直接对应的词、上位概念、相关机制或文件名里可能出现的词、对比/反面的词。\n\n'
             '词表：\n{vocab}')


def ask(port, q, sys_prompt=None, timeout=60):
    body = json.dumps({
        'model': 'local',
        'messages': [{'role': 'system', 'content': sys_prompt or SYS},
                     {'role': 'user', 'content': q}],
        'temperature': 0.2, 'max_tokens': 120,
        'chat_template_kwargs': {'enable_thinking': False},
    }).encode('utf-8')
    req = urllib.request.Request(f'http://127.0.0.1:{port}/v1/chat/completions', body,
                                 {'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        d = json.load(r)
    return d['choices'][0]['message']['content']


def vocab_of(rows, n):
    """从索引标签里取高频词，组成"库自己的词表"。标签是模型写给这份文件的主题词，
    天然就是库内使用的说法。"""
    cnt = {}
    for r in rows:
        for t in r.get('tags') or []:
            t = t.strip()
            if 2 <= len(t) <= 10:
                cnt[t] = cnt.get(t, 0) + 1
    top = sorted(cnt.items(), key=lambda kv: -kv[1])[:n]
    return '、'.join(t for t, _ in top)


def variants(port, q, sys_prompt=None):
    out = [q]
    try:
        raw = ask(port, q, sys_prompt)
    except Exception as e:
        print(f'  ! 改写失败，退回纯字面：{str(e)[:60]}')
        return out
    for line in raw.splitlines():
        s = line.strip().strip('-*0123456789.、）) ')
        if 2 <= len(s) <= 40:
            out.append(s)
    return out[:5]


SYS_RANK = ('你是检索重排器。用户给一个问题和一批候选文件的摘要，'
            '你要按"哪个文件最可能回答这个问题"从高到低排。\n'
            '规则：\n'
            '1. 只看摘要判断，不要猜测文件不在摘要里的内容；\n'
            '2. 摘要里的说法和问题的说法往往完全不同，要按意思对上，不要按字面对上；\n'
            '3. 只输出 5 行，每行一个编号，从最相关到最不相关；\n'
            '4. 不要解释、不要文件名、不要多余文字。')


def rerank(port, q, cands, top=5, timeout=90):
    lines = [f"{i}. {os.path.basename(r['path'])}｜{r.get('s') or '（无摘要）'}"
             for i, r in enumerate(cands, 1)]
    prompt = f'问题：{q}\n\n候选：\n' + '\n'.join(lines)
    raw = ask(port, prompt, SYS_RANK, timeout=timeout)
    order = []
    for line in raw.splitlines():
        for tok in line.replace('、', ' ').replace(',', ' ').split():
            if tok.isdigit():
                n = int(tok)
                if 1 <= n <= len(cands) and n not in order:
                    order.append(n)
    return order[:top]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('query')
    ap.add_argument('--top', type=int, default=5)
    ap.add_argument('--port', type=int, default=18086)
    ap.add_argument('--show-variants', action='store_true')
    ap.add_argument('--rrf', type=float, default=60.0)
    ap.add_argument('--rerank', action='store_true', help='两段式：字面候选交给模型重排')
    ap.add_argument('--cand', type=int, default=40, help='重排候选数')
    ap.add_argument('--vocab', type=int, default=0, help='>0 时把库里最高频的 N 个标签词塞进提示词')
    a = ap.parse_args()

    rows = nav.load(nav.FILES)
    df = nav.build_df(rows)

    if a.rerank:
        # 两段式：字面先捞出 K 个候选（哪怕噪声多），再让模型读摘要挑真正相关的。
        # 模型不猜词、只读人话，这是它擅长的；让它猜库里的词是让它做它做不到的事。
        ts = nav.terms_of(a.query)
        scored = [(nav.score(r, ts, a.query.lower(), df, len(rows)), r) for r in rows]
        scored = [x for x in scored if x[0] > 0]
        scored.sort(key=lambda x: -x[0])
        cands = [r for _, r in scored[:a.cand]]
        print(f'字面候选 {len(cands)} 个，交给模型重排……\n')
        try:
            order = rerank(a.port, a.query, cands, a.top)
        except Exception as e:
            print(f'  ! 重排失败，退回字面序：{str(e)[:60]}')
            order = list(range(1, min(a.top, len(cands)) + 1))
        for i, n in enumerate(order, 1):
            r = cands[n - 1]
            print(f'{i:>2}. {r["path"]}')
            if r.get('s'):
                print(f'      {r["s"]}')
        return

    sys_p = None
    if a.vocab:
        sys_p = SYS_VOCAB.replace('{vocab}', vocab_of(rows, a.vocab))
    vs = variants(a.port, a.query, sys_p)
    if a.show_variants:
        print('改写结果：')
        for v in vs:
            print('  -', v)
        print()

    fused = {}
    for vi, v in enumerate(vs):
        ts = nav.terms_of(v)
        scored = [(nav.score(r, ts, v.lower(), df, len(rows)), r) for r in rows]
        scored = [x for x in scored if x[0] > 0]
        scored.sort(key=lambda x: -x[0])
        for rank, (s, r) in enumerate(scored[:50], 1):
            # 原查询权重更高：它至少代表用户的真实意图
            w = 1.0 if vi else 1.5
            fused[r['path']] = fused.get(r['path'], 0) + w / (a.rrf + rank)
        if vi == 0:
            base = [r['path'] for _, r in scored[:3]]
            print('纯字面基线前三：', ' / '.join(os.path.basename(p) for p in base), '\n')

    order = sorted(fused.items(), key=lambda kv: -kv[1])[:a.top]
    byp = {r['path']: r for r in rows}
    for i, (p, sc) in enumerate(order, 1):
        r = byp[p]
        print(f'{i:>2}. [{sc:6.4f}] {p}')
        if r.get('s'):
            print(f'      {r["s"]}' + (f'　〔{"/".join(r["tags"])}〕' if r.get('tags') else ''))


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    t = time.time()
    main()
    print(f'\n用时 {time.time() - t:.1f} s')