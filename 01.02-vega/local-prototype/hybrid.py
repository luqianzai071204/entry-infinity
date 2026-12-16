"""
hybrid.py — 语义路与混合路评测
------------------------------------------------------------
对比三路，同一批查询、同一批目标：
  lexical  二元组 FTS（loose/OR，已给足上限）
  vector   bge-small-zh 句向量余弦
  hybrid   两路 RRF 融合（k=60）

不用 BGE 的 query instruction：v1.5 说它是可选增强，而我这里的目标是
"用最少的活动部件拿到可信的下限"，且一旦加指令就等于在测试集上做了选择。
不加指令还能命中，说明收益是实的。
"""
import argparse
import json
import os
import sqlite3
import sys

import numpy as np

from build_index import bigrams, clean
from embed_numpy import BERT, Tok, load_safetensors, SNAP
from eval import norm, make_match

HERE = os.path.dirname(os.path.abspath(__file__))
K_RRF = 60


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--k', type=int, default=10)
    ap.add_argument('--deep', type=int, default=50)
    args = ap.parse_args()

    vecs = np.load(os.path.join(HERE, 'vecs.npy'))
    vids = np.load(os.path.join(HERE, 'vec_ids.npy'))
    con = sqlite3.connect(os.path.join(HERE, 'eval.sqlite'))
    qs = json.load(open(os.path.join(HERE, 'queries.json'), encoding='utf-8'))

    tok = Tok(os.path.join(SNAP, 'vocab.txt'))
    bert = BERT(load_safetensors(os.path.join(SNAP, 'model.safetensors')))

    # 目标块的 rowid，以及它在向量矩阵里的位置
    pos_of = {int(rid): i for i, rid in enumerate(vids)}
    tgt_rid = {}
    for q in qs:
        row = con.execute('SELECT rowid FROM chunks WHERE path=? AND ord=?',
                          (q['target_path'].replace('/', '\\'), q['target_ord'])).fetchone()
        tgt_rid[q['id']] = int(row[0]) if row else None

    # 向量路：一次算完所有查询向量
    # 每个查询长度不同，不能直接 np.array(list_of_lists)，要手动 pad
    raw_ids = [tok.encode(q['q']) for q in qs]
    T = max(len(x) for x in raw_ids)
    pad = np.zeros((len(raw_ids), T), dtype=np.int64)
    for i, x in enumerate(raw_ids):
        pad[i, :len(x)] = x
    ids = pad
    qv = bert.embed(pad)                     # (Q, 512) 已归一
    sims = qv @ vecs.T                       # (Q, N)

    rows = []
    for i, q in enumerate(qs):
        rid = tgt_rid[q['id']]
        rec = {'id': q['id'], 'kind': q['kind']}

        # --- vector ---
        order = np.argsort(-sims[i])[:args.deep]
        vlist = [int(vids[j]) for j in order]
        rec['vector_rank'] = vlist.index(rid) + 1 if rid in vlist else None

        # --- lexical ---
        m = make_match(q['q'], 'loose')
        llist = [r[0] for r in con.execute(
            'SELECT rowid FROM chunks WHERE chunks MATCH ? ORDER BY bm25(chunks) LIMIT ?',
            (m, args.deep)).fetchall()] if m else []
        rec['lexical_rank'] = llist.index(rid) + 1 if rid in llist else None

        # --- hybrid: RRF ---
        acc = {}
        for lst in (llist, vlist):
            for r, rid2 in enumerate(lst, 1):
                acc[rid2] = acc.get(rid2, 0.0) + 1.0 / (K_RRF + r)
        fused = [r for r, _ in sorted(acc.items(), key=lambda kv: -kv[1])][:args.deep]
        rec['hybrid_rank'] = fused.index(rid) + 1 if rid in fused else None
        rows.append(rec)

    print(f'库内块数 {len(vids)}　查询 {len(qs)} 条　RRF k={K_RRF}\n')
    print(f'{"ID":<4}{"类型":<6}{"字面":<8}{"向量":<8}{"混合":<8}')
    print('-' * 36)
    for r in rows:
        f = lambda x: str(x) if x else '>%d' % args.deep
        print(f'{r["id"]:<4}{("字面" if r["kind"]=="literal" else "语义"):<6}'
              f'{f(r["lexical_rank"]):<8}{f(r["vector_rank"]):<8}{f(r["hybrid_rank"]):<8}')

    print('\n' + '=' * 48)
    print(f'{"":<14}{"recall@10":<12}{"MRR@10":<10}')
    for kind, label in (('literal', '字面查询'), ('paraphrase', '语义查询')):
        sel = [r for r in rows if r['kind'] == kind]
        for route in ('lexical', 'vector', 'hybrid'):
            hit = [r for r in sel if r[route + '_rank']]
            r10 = sum(1 for r in hit if r[route + '_rank'] <= args.k) / len(sel)
            mrr = sum(1 / r[route + '_rank'] for r in hit) / len(sel)
            print(f'{label+"-"+route:<14}{r10:>8.2f}   {mrr:>6.3f}')
    con.close()
    return 0


if __name__ == '__main__':
    sys.exit(main())