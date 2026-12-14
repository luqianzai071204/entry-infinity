"""eval_doc.py — 文档级召回评测

问题：语义查询在"块级"几乎全灭（recall@10 = 0.12），
那失败发生在哪一层？是"根本找不到相关文件"，还是"文件找对了但段排不出来"？

做法：同一条 FTS 查询取 top 50 块，按 path 聚合（取该文件最高块分），
看目标文件是否进 top K 文件。若文档级召回高，说明两级检索（先文件后段）即可，
不需要装向量检索。
"""
import json
import os
import sqlite3

HERE = os.path.dirname(os.path.abspath(__file__))
DB = os.path.join(HERE, 'eval.sqlite')

TOKEN_RE = None


def cjk_bigrams(s):
    import re
    out = []
    for seg in re.findall(r'[\u4e00-\u9fff]+|[A-Za-z0-9]+', s):
        if '\u4e00' <= seg[0] <= '\u9fff':
            out += [seg[i:i + 2] for i in range(len(seg) - 1)] or [seg]
        else:
            out.append(seg.lower())
    return out


def build_match(q):
    toks = [t for t in cjk_bigrams(q) if t.strip()]
    seen, uniq = set(), []
    for t in toks:
        if t not in seen:
            seen.add(t)
            uniq.append(t)
    return ' OR '.join(f'"{t}"' for t in uniq)


def main(top_docs=(1, 3, 5, 10), deep=50):
    con = sqlite3.connect(DB)
    qs = json.load(open(os.path.join(HERE, 'queries.json'), encoding='utf-8'))
    rows = []
    for q in qs:
        m = build_match(q['q'])
        hits = con.execute(
            'SELECT path, bm25(chunks) AS s FROM chunks WHERE chunks MATCH ? ORDER BY s LIMIT ?',
            (m, deep)).fetchall()
        # bm25 越小越相关，聚合取每文件最好的（最小）分
        best = {}
        for path, s in hits:
            k = path.replace('/', '\\')
            if k not in best or s < best[k]:
                best[k] = s
        order = [p for p, _ in sorted(best.items(), key=lambda kv: kv[1])]
        tgt = q['target_path'].replace('/', '\\')
        rank = order.index(tgt) + 1 if tgt in order else 999
        rows.append((q['id'], q['kind'], rank))

    kinds = {'literal': '字面', 'paraphrase': '语义', 'expanded': '改写'}
    print(f'{"组":<8}{"文档级 recall":<34}{"中位名次":<10}')
    for kind, label in kinds.items():
        sub = [r for r in rows if r[1] == kind]
        if not sub:
            continue
        ranks = [r[2] for r in sub]
        parts = []
        for k in top_docs:
            hit = sum(1 for r in ranks if r <= k) / len(ranks)
            parts.append(f'@{k}={hit:.2f}')
        med = sorted(ranks)[len(ranks) // 2]
        print(f'{label:<8}{"  ".join(parts):<34}{med:<10}')

    print('\n逐条（文档级名次，999 = 前 50 块里没有该文件）：')
    for qid, kind, rank in rows:
        print(f'  {qid}  {kinds[kind]}  第 {rank} 个文档')


if __name__ == '__main__':
    main()