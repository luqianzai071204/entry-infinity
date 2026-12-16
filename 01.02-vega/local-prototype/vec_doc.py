"""vec_doc.py — 向量路的文档级召回（用已存好的 vecs.npy，不重算块向量）

用途：和 eval_doc.py 的"词法文档级"对照，判断向量路能不能补上
"换个说法就连文件都找不到"这个缺口。
"""
import json
import os
import sqlite3

import numpy as np

from embed_numpy import BERT, SNAP, Tok, load_safetensors

HERE = os.path.dirname(os.path.abspath(__file__))
tok = Tok(os.path.join(SNAP, 'vocab.txt'))
bert = BERT(load_safetensors(os.path.join(SNAP, 'model.safetensors')))
con = sqlite3.connect(os.path.join(HERE, 'eval.sqlite'))
vecs = np.load(os.path.join(HERE, 'vecs.npy'))
vids = np.load(os.path.join(HERE, 'vec_ids.npy')).astype(np.int64)

paths = {rid: p for rid, p in con.execute('SELECT rowid, path FROM chunks')}

qs = json.load(open(os.path.join(HERE, 'queries.json'), encoding='utf-8'))
rows = []
for q in qs:
    qv = bert.embed(np.array([tok.encode(q['q'], max_len=128)], dtype=np.int64))[0]
    sims = vecs @ qv                       # (8256,) 已归一化
    top = np.argsort(-sims)[:200]          # 前 200 块足够把候选文件都覆盖
    best = {}
    for i in top:
        p = paths.get(int(vids[i]))
        if p is None:
            continue
        s = float(sims[i])
        if p not in best or s > best[p]:
            best[p] = s
    order = [p for p, _ in sorted(best.items(), key=lambda kv: -kv[1])]
    tgt = q['target_path'].replace('/', '\\')
    rows.append((q['id'], q['kind'], order.index(tgt) + 1 if tgt in order else 999))

kinds = {'literal': '字面', 'paraphrase': '语义', 'expanded': '改写'}
print(f'{"组":<8}{"向量路 文档级 recall":<36}')
for kind, label in kinds.items():
    sub = [r[2] for r in rows if r[1] == kind]
    if not sub:
        continue
    parts = [f'@{k}={sum(1 for r in sub if r <= k)/len(sub):.2f}' for k in (1, 3, 5, 10)]
    print(f'{label:<8}{"  ".join(parts)}')

print('\n逐条：')
for qid, kind, rank in rows:
    print(f'  {qid}  {kinds[kind]}  第 {rank} 个文档')