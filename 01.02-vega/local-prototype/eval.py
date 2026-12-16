"""
eval.py — 检索评测：字面查询 vs 语义改写
------------------------------------------------------------
只回答一个问题：**同一个目标，把查询换成完全不同的说法，还找得到吗？**

两种模式都跑，因为差额本身就是结论：
  strict(AND) —— 服务器 PDLM 的实际做法（2-gram 全 AND）
  loose(OR)   —— 故意放宽的上限，给字面检索最好的条件
如果连 loose 都找不回来，就没有"再调调参"的余地了。

用法：python eval.py [--k 10]
"""
import argparse
import json
import os
import sqlite3
import sys

from build_index import bigrams, clean

HERE = os.path.dirname(os.path.abspath(__file__))
DB = os.path.join(HERE, 'eval.sqlite')
QJ = os.path.join(HERE, 'queries.json')


def norm(p: str) -> str:
    return p.replace('/', '\\').lower()


def make_match(q: str, mode: str) -> str:
    bs = [b for b in bigrams(clean(q)) if len(b) == 2]
    seen, uniq = set(), []
    for b in bs:
        if b not in seen:
            seen.add(b)
            uniq.append(b)
    if not uniq:
        return ''
    return (' AND ' if mode == 'strict' else ' OR ').join(f'"{b}"' for b in uniq)


def run(con, q, mode, k):
    m = make_match(q, mode)
    if not m:
        return []
    sql = 'SELECT path, ord, bm25(chunks) AS s FROM chunks WHERE chunks MATCH ? ORDER BY s LIMIT ?'
    try:
        return con.execute(sql, (m, k)).fetchall()
    except sqlite3.OperationalError as e:
        return []


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--k', type=int, default=10)
    args = ap.parse_args()

    if not os.path.exists(DB):
        print('先跑 build_index.py')
        return 1
    con = sqlite3.connect(DB)
    total_chunks = con.execute('SELECT count(*) FROM chunks').fetchone()[0]
    qs = json.load(open(QJ, encoding='utf-8'))

    # 目标的二元组集合，用来量化"这条查询到底借了多少原文措辞"
    # 注意：索引里存的是反斜杠路径，这里必须同样用反斜杠去查。
    # 第一版用正斜杠查，永远查不到，于是"措辞重合率"恒为 0 —— 分母错了，
    # 结论就会变成"语义查询全都不沾原文"，这是我自己的 bug 而不是检索的问题。
    tgt_tokens = {}
    for q in qs:
        key = (norm(q['target_path']), int(q['target_ord']))
        if key not in tgt_tokens:
            row = con.execute('SELECT tokens FROM chunks WHERE path=? AND ord=?',
                              (q['target_path'].replace('/', '\\'), q['target_ord'])).fetchone()
            if row is None:
                print(f'!! 找不到目标块 {q["id"]} {q["target_path"]} #{q["target_ord"]}')
            tgt_tokens[key] = set(row[0].split()) if row else set()

    rows = []
    for q in qs:
        key = (norm(q['target_path']), q['target_ord'])
        qb = set(b for b in bigrams(clean(q['q'])) if len(b) == 2)
        overlap = len(qb & tgt_tokens.get(key, set())) / max(1, len(qb))

        rec = {'id': q['id'], 'kind': q['kind'], 'overlap': overlap}
        for mode in ('strict', 'loose'):
            hits = run(con, q['q'], mode, args.k)
            rank = None
            for i, (p, o, s) in enumerate(hits, 1):
                if norm(p) == key[0] and int(o) == int(key[1]):
                    rank = i
                    break
            rec[mode + '_rank'] = rank
            rec[mode + '_n'] = len(hits)
        rows.append(rec)

    def summ(kind, mode):
        sel = [r for r in rows if r['kind'] == kind]
        hit = [r for r in sel if r[mode + '_rank']]
        r10 = sum(1 for r in hit if r[mode + '_rank'] <= 10) / len(sel)
        mrr = sum(1 / r[mode + '_rank'] for r in hit) / len(sel)
        empty = sum(1 for r in sel if r[mode + '_n'] == 0) / len(sel)
        return r10, mrr, empty

    print(f'库内块数 {total_chunks}　查询 {len(qs)} 条（{sum(1 for q in qs if q["kind"]=="literal")} 字面 / '
          f'{sum(1 for q in qs if q["kind"]=="paraphrase")} 语义）\n')
    print(f'{"ID":<4}{"类型":<6}{"措辞重合":<10}{"strict名次":<12}{"loose名次":<12}')
    print('-' * 46)
    for r in rows:
        st = r['strict_rank'] or ('无结果' if r['strict_n'] == 0 else '>10')
        lo = r['loose_rank'] or ('无结果' if r['loose_n'] == 0 else '>10')
        print(f'{r["id"]:<4}{("字面" if r["kind"]=="literal" else "语义"):<6}'
              f'{r["overlap"]*100:>6.0f}%   {str(st):<12}{str(lo):<12}')

    print('\n' + '=' * 46)
    print(f'{"":<6}{"recall@10":<12}{"MRR@10":<10}{"零结果率":<10}')
    for kind, label in (('literal', '字面'), ('paraphrase', '语义'), ('expanded', '改写')):
        for mode in ('strict', 'loose'):
            r10, mrr, empty = summ(kind, mode)
            print(f'{label+"-"+mode:<6}{r10:>8.2f}   {mrr:>6.3f}   {empty:>8.0%}')
    con.close()
    return 0


if __name__ == '__main__':
    sys.exit(main())