"""diag.py — 验证"截断导致块向量失真"的假设"""
import os
import sqlite3

import numpy as np

from embed_numpy import BERT, SNAP, Tok, load_safetensors

HERE = os.path.dirname(os.path.abspath(__file__))
tok = Tok(os.path.join(SNAP, 'vocab.txt'))
bert = BERT(load_safetensors(os.path.join(SNAP, 'model.safetensors')))
con = sqlite3.connect(os.path.join(HERE, 'eval.sqlite'))
vecs = np.load(os.path.join(HERE, 'vecs.npy'))
vids = np.load(os.path.join(HERE, 'vec_ids.npy'))
pos = {int(r): i for i, r in enumerate(vids)}

CASES = [
    ('A1', r'20_WORK\21_工程\entry-infinity\sessions\2026-12-12-8elite线程适配.md', 2,
     'BigCores.count 0.818 prime 核'),
    ('B1', r'20_WORK\21_工程\entry-infinity\sessions\2026-12-12-8elite线程适配.md', 2,
     '手机跑模型时线程数被算少了是什么原因'),
    ('B6', r'20_WORK\21_工程\entry-infinity\entry-infinity-audit\29-PH-7a实施记录.md', 8,
     '备份一直坏的话会反复提醒吗，会不会刷屏'),
]

for cid, path, ordn, q in CASES:
    row = con.execute('SELECT rowid, body FROM chunks WHERE path=? AND ord=?', (path, ordn)).fetchone()
    if not row:
        print(f'找不到 {cid}：{path} #{ordn}')
        continue
    rid, body = row
    qv = bert.embed(np.array([tok.encode(q, max_len=128)], dtype=np.int64))[0]
    print(f'--- {cid}　块长 {len(body)} 字 ---')
    for ml in (128, 192, 256, 512):
        cv = bert.embed(np.array([tok.encode(body, max_len=ml)], dtype=np.int64))[0]
        print(f'  max_len={ml:<4} 查询-目标 {float(qv @ cv):.3f}')
    print(f'  已存向量(按128编码) 查询-目标 {float(qv @ vecs[pos[int(rid)]]):.3f}')