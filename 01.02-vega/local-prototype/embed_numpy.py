"""
embed_numpy.py — 用 numpy 手写 BERT 前向，从 safetensors 直接算句向量
------------------------------------------------------------
为什么不用 torch：网络被封（HF 与镜像都 SSL 超时），装不了 torch/transformers。
但权重就在盘上，safetensors 只是个「8 字节头长 + JSON 头 + 裸张量」的容器，
numpy 能直接读；bge-small-zh 只有 4 层，手写前向是可行的。

这道工序的真正意义：证明"PC 侧算向量、服务器侧只做点积"在架构上成立，
而不是必须给 1.7G 内存的服务器装推理框架。

用法：
  python embed_numpy.py --keys        列出张量名与形状
  python embed_numpy.py --sanity      语义合理性测试（不过就别信后面的数）
  python embed_numpy.py --build       给索引里的块算向量并存 npy
"""
import argparse
import json
import os
import struct
import sys
import time

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
SNAP = (r'<content-root>\20_WORK\22_工具\环境\本地模型'
        r'\models--BAAI--bge-small-zh-v1.5\snapshots'
        r'\7999e1d3359715c523056ef9478215996d62a620')

MAX_LEN = 128
BATCH = 48
EPS = 1e-12


# ---------------- safetensors ----------------
def load_safetensors(path):
    with open(path, 'rb') as f:
        n = struct.unpack('<Q', f.read(8))[0]
        header = json.loads(f.read(n).decode('utf-8'))
        blob = f.read()

    # safetensors 每种张量自带 dtype，不能一律当 float32 解。
    # 第一版就是这么错的：(1,512) 的 bf16 张量被读成 256 个 float，直接 reshape 崩。
    npmap = {'F64': np.float64, 'F32': np.float32, 'F16': np.float16,
             'I64': np.int64, 'I32': np.int32, 'I16': np.int16, 'I8': np.int8,
             'U8': np.uint8, 'BOOL': np.bool_}
    out, dtypes = {}, {}
    for name, info in header.items():
        if name == '__metadata__':
            continue
        s, e = info['data_offsets']
        dt = info['dtype']
        buf = blob[s:e]
        if dt == 'BF16':
            raw = np.frombuffer(buf, dtype=np.uint16).astype(np.uint32) << 16
            arr = raw.view(np.float32)
        else:
            arr = np.frombuffer(buf, dtype=npmap[dt])
        out[name] = arr.reshape(info['shape']).astype(np.float32)
        dtypes[dt] = dtypes.get(dt, 0) + 1
    print('  dtype 分布:', dtypes, file=sys.stderr)
    return out


# ---------------- tokenizer（BERT WordPiece，中文按字）----------------
class Tok:
    def __init__(self, vocab_path):
        self.vocab = {}
        with open(vocab_path, 'r', encoding='utf-8') as f:
            for i, line in enumerate(f):
                self.vocab[line.rstrip('\n')] = i
        self.unk = self.vocab.get('[UNK]', 100)
        self.cls = self.vocab.get('[CLS]', 101)
        self.sep = self.vocab.get('[SEP]', 102)
        self.pad = self.vocab.get('[PAD]', 0)

    def _wordpiece(self, word):
        if not word:
            return []
        if word in self.vocab:
            return [self.vocab[word]]
        pieces, start, n = [], 0, len(word)
        while start < n:
            end, cur = n, None
            while start < end:
                sub = word[start:end]
                if start > 0:
                    sub = '##' + sub
                if sub in self.vocab:
                    cur = self.vocab[sub]
                    break
                end -= 1
            if cur is None:
                return [self.unk]
            pieces.append(cur)
            start = end
        return pieces

    def encode(self, text, max_len=MAX_LEN):
        ids, buf = [], ''
        for ch in text:
            if '\u4e00' <= ch <= '\u9fff':
                if buf:
                    ids += self._wordpiece(buf.lower())
                    buf = ''
                ids.append(self.vocab.get(ch, self.unk))
            elif ch.isalnum():
                buf += ch
            else:
                if buf:
                    ids += self._wordpiece(buf.lower())
                    buf = ''
                if ch in self.vocab:
                    ids.append(self.vocab[ch])
        if buf:
            ids += self._wordpiece(buf.lower())
        ids = ids[:max_len - 2]
        return [self.cls] + ids + [self.sep]


# ---------------- BERT 前向 ----------------
def gelu(x):
    return 0.5 * x * (1.0 + np.tanh(0.7978845608 * (x + 0.044715 * x ** 3)))


def layer_norm(x, g, b, eps=EPS):
    mu = x.mean(-1, keepdims=True)
    var = x.var(-1, keepdims=True)
    return (x - mu) / np.sqrt(var + eps) * g + b


class BERT:
    def __init__(self, w):
        self.w = w
        self.n_layer = 4
        self.n_head = 8
        self.hidden = 512
        self.head_dim = self.hidden // self.n_head

    def embed(self, ids):
        """ids: (B, T) int. 返回 CLS 向量 (B, 512)，已 L2 归一。"""
        w = self.w
        B, T = ids.shape
        x = (w['embeddings.word_embeddings.weight'][ids]
             + w['embeddings.position_embeddings.weight'][:T][None, :, :]
             + w['embeddings.token_type_embeddings.weight'][0][None, None, :])
        x = layer_norm(x,
                       w['embeddings.LayerNorm.weight'],
                       w['embeddings.LayerNorm.bias'])

        # padding mask: 真实 token 为 1
        mask = (ids != 0).astype(np.float32)[:, None, None, :]   # (B,1,1,T)
        bias = (1.0 - mask) * -1e9

        for i in range(self.n_layer):
            p = f'encoder.layer.{i}.'
            # --- self attention ---
            q = x @ w[p + 'attention.self.query.weight'].T + w[p + 'attention.self.query.bias']
            k = x @ w[p + 'attention.self.key.weight'].T + w[p + 'attention.self.key.bias']
            v = x @ w[p + 'attention.self.value.weight'].T + w[p + 'attention.self.value.bias']

            def split_heads(t):
                return t.reshape(B, T, self.n_head, self.head_dim).transpose(0, 2, 1, 3)

            q, k, v = split_heads(q), split_heads(k), split_heads(v)
            scores = (q @ k.transpose(0, 1, 3, 2)) / np.sqrt(self.head_dim) + bias
            scores = scores - scores.max(-1, keepdims=True)
            e = np.exp(scores)
            attn = e / e.sum(-1, keepdims=True)
            ctx = (attn @ v).transpose(0, 2, 1, 3).reshape(B, T, self.hidden)
            ctx = ctx @ w[p + 'attention.output.dense.weight'].T + w[p + 'attention.output.dense.bias']
            x = layer_norm(x + ctx,
                           w[p + 'attention.output.LayerNorm.weight'],
                           w[p + 'attention.output.LayerNorm.bias'])
            # --- ffn ---
            h = gelu(x @ w[p + 'intermediate.dense.weight'].T + w[p + 'intermediate.dense.bias'])
            h = h @ w[p + 'output.dense.weight'].T + w[p + 'output.dense.bias']
            x = layer_norm(x + h,
                           w[p + 'output.LayerNorm.weight'],
                           w[p + 'output.LayerNorm.bias'])

        cls = x[:, 0, :]
        n = np.linalg.norm(cls, axis=1, keepdims=True)
        return (cls / np.maximum(n, 1e-9)).astype(np.float32)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--keys', action='store_true')
    ap.add_argument('--sanity', action='store_true')
    ap.add_argument('--build', action='store_true')
    ap.add_argument('--limit', type=int, default=2500)
    args = ap.parse_args()

    st_path = os.path.join(SNAP, 'model.safetensors')
    if args.keys:
        w = load_safetensors(st_path)
        for k, v in w.items():
            print(f'{k:58} {v.shape}')
        print(f'共 {len(w)} 个张量，参数量 {sum(v.size for v in w.values())/1e6:.1f}M')
        return 0

    tok = Tok(os.path.join(SNAP, 'vocab.txt'))
    bert = BERT(load_safetensors(st_path))

    if args.sanity:
        pairs = [
            ('我今天特别累，什么都不想干', '我感到疲惫，缺乏精力', 1),
            ('我今天特别累，什么都不想干', '服务器端口是 8100', 0),
            ('怎么让手机端的模型跑得更快', '移动设备上推理速度的优化办法', 1),
            ('怎么让手机端的模型跑得更快', '阿瓦隆帝国的工业集团设定', 0),
            ('语料被切碎了，检索找不到原文', '分块方式不合理导致搜索结果不准', 1),
            ('语料被切碎了，检索找不到原文', '备份失败会连续告警两次', 0),
        ]
        print('语义合理性测试（判据是分离度，不是绝对阈值）')
        print('理由：BGE 对任意中文句对都有 0.4 左右的基础相似度，')
        print('      拿 0.55/0.45 这种绝对线去卡，会随模型和语料漂移。')
        print('      真正该验的是排序：最差的"相似对"必须高于最好的"无关对"。')
        print('-' * 74)
        sims = []
        for a, b, label in pairs:
            ia = np.array([tok.encode(a)], dtype=np.int64)
            ib = np.array([tok.encode(b)], dtype=np.int64)
            va, vb = bert.embed(ia)[0], bert.embed(ib)[0]
            sim = float(va @ vb)
            sims.append((sim, label))
            print(f'{"相似" if label else "无关"} {sim:+.3f}  {a[:26]:<28}｜{b[:26]}')

        pos = [s for s, l in sims if l == 1]
        neg = [s for s, l in sims if l == 0]
        margin = min(pos) - max(neg)
        print('-' * 74)
        print(f'最差相似 {min(pos):+.3f}　最好无关 {max(neg):+.3f}　分离度 {margin:+.3f}')
        ok = margin > 0.03
        print('测试通过：向量可信，可以出数' if ok else '测试未过：不许拿它出数')
        return 0 if ok else 1

    if args.build:
        import sqlite3
        db = os.path.join(HERE, 'eval.sqlite')
        con = sqlite3.connect(db)
        rows = con.execute('SELECT rowid, body FROM chunks ORDER BY rowid LIMIT ?', (args.limit,)).fetchall()
        con.close()
        print(f'待嵌入 {len(rows)} 块，max_len={MAX_LEN}')

        ids_list = [tok.encode(t) for _, t in rows]
        vecs = np.zeros((len(ids_list), 512), dtype=np.float32)
        t0 = time.time()
        for s in range(0, len(ids_list), BATCH):
            chunk = ids_list[s:s + BATCH]
            T = max(len(x) for x in chunk)
            ids = np.zeros((len(chunk), T), dtype=np.int64)
            for i, x in enumerate(chunk):
                ids[i, :len(x)] = x
            vecs[s:s + len(chunk)] = bert.embed(ids)
            if (s // BATCH) % 10 == 0:
                done = s + len(chunk)
                el = time.time() - t0
                eta = el / done * (len(ids_list) - done)
                print(f'  {done}/{len(ids_list)}　{el:.0f}s　eta {eta:.0f}s', flush=True)
        np.save(os.path.join(HERE, 'vecs.npy'), vecs)
        np.save(os.path.join(HERE, 'vec_ids.npy'),
                np.array([r[0] for r in rows], dtype=np.int64))
        print(f'完成　{(time.time()-t0)/60:.1f} 分钟　→ vecs.npy')
        return 0

    ap.print_help()
    return 0


if __name__ == '__main__':
    sys.exit(main())