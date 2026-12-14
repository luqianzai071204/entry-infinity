"""
build_index.py — 检索评测台的索引构建
------------------------------------------------------------
目的：在本地复刻 PDLM 的朴素检索形态（CJK 二元组 + chunk 级 + bm25），
      用来回答一个具体问题：**换成措辞完全不同的查询，字面检索还找得到吗？**

做法与服务器 pdlm_index.py 对齐的三点：
  1. 分词 = 二元组滑窗（s[i:i+2]），不是单字、不是词级
  2. 检索单位 = chunk（约 400 字），不是整篇——2026-12-11 那次实测已证明按篇会崩
  3. 排序 = bm25

故意不做的：不做标题加权、不做 IDF、不做四路 RRF。
理由同上那份实测：这些加权在本库都是负收益。评测台要测的是"字面 vs 语义"的差距，
不是再验证一遍加权，所以基线越朴素越干净。

用法：
  python build_index.py --dump 12
"""
import argparse
import os
import random
import re
import sqlite3
import sys

ROOT = r'<content-root>'

# 语料范围：只取"我会真的去检索"的工程与治理文档
CORPUS_DIRS = [
    (r'20_WORK\21_工程\entry-infinity', 1),          # 1 = 递归
    (r'20_WORK\21_工程\设定集\work', 1),
    (r'20_WORK\21_工程\设定集\Archive\01_Plan', 1),
    (r'20_WORK\21_工程\设定集\Archive\02_Analysis', 1),
    (r'20_WORK\21_工程\设定集\Archive\03_Synthesis', 1),
    (r'_REGISTRY', 1),
]

CHUNK_CHARS = 400     # 目标块长
MIN_CHARS = 120       # 太短的块不要（标题、空段）
OVERLAP = 100         # 相邻块重叠，避免答案被切断

# 语料污染的教训：第一版没排除构建产物，随机抽 14 块里 10 块是 Gradle 缓存的
# Apache 许可证模板 —— 这种文本会把"有效字数"撑起来，同时让评测失去意义。
# 凡是可重建、非人写的目录，一律不进语料。
EXCLUDE_PARTS = ('.cache', '.gradle', '.cxx', 'node_modules', '__pycache__', '.git',
                 'build', 'dist', 'release', 'intermediates', 'transforms',
                 'llama.cpp', 'cpp', 'ui-variants')
EXCLUDE_FILES = ('CMakeLists.txt', 'CMakeCache.txt', 'NEW-ASSETS.txt')
MAX_FILE_KB = 400

# 只保留"有内容"的字符：中英数字。标点、空白全部剔除，否则会污染二元组
KEEP = re.compile(r'[\u4e00-\u9fffA-Za-z0-9]+')


def clean(text: str) -> str:
    """去掉所有非内容字符，只留下连续的内容串。"""
    return ''.join(KEEP.findall(text))


def bigrams(s: str) -> list:
    if len(s) < 2:
        return [s] if s else []
    return [s[i:i + 2] for i in range(len(s) - 1)]


def iter_files():
    for rel, recurse in CORPUS_DIRS:
        base = os.path.join(ROOT, rel)
        if not os.path.isdir(base):
            continue
        if recurse:
            for dirpath, dirnames, filenames in os.walk(base):
                dirnames[:] = [d for d in dirnames
                               if d not in ('.git', 'node_modules', '__pycache__')
                               and d not in EXCLUDE_PARTS]
                for fn in filenames:
                    if not fn.lower().endswith(('.md', '.txt')):
                        continue
                    if fn in EXCLUDE_FILES:
                        continue
                    p = os.path.join(dirpath, fn)
                    low = p.lower()
                    if any(part in low.split(os.sep) for part in EXCLUDE_PARTS):
                        continue
                    try:
                        if os.path.getsize(p) > MAX_FILE_KB * 1024:
                            continue
                    except OSError:
                        continue
                    yield p
        else:
            for fn in os.listdir(base):
                p = os.path.join(base, fn)
                if os.path.isfile(p) and fn.lower().endswith(('.md', '.txt')):
                    yield p


def chunk_file(path: str):
    """按段落累积成块，超长段落硬切。返回 [(ord, 原文块)]。"""
    try:
        with open(path, 'r', encoding='utf-8', errors='ignore') as f:
            raw = f.read()
    except OSError:
        return []
    paras = [p.strip() for p in re.split(r'\n\s*\n', raw) if p.strip()]
    out, buf = [], ''
    ordn = 0
    for p in paras:
        if len(buf) + len(p) + 1 <= CHUNK_CHARS:
            buf = (buf + '\n' + p).strip() if buf else p
        else:
            if len(buf) >= MIN_CHARS:
                out.append((ordn, buf))
                ordn += 1
            # 超长段落硬切
            if len(p) > CHUNK_CHARS:
                step = CHUNK_CHARS - OVERLAP
                for i in range(0, len(p), step):
                    piece = p[i:i + CHUNK_CHARS]
                    if len(piece) >= MIN_CHARS:
                        out.append((ordn, piece))
                        ordn += 1
                buf = ''
            else:
                # 重叠：带上一块尾部，避免答案跨块丢失
                buf = (buf[-OVERLAP:] + '\n' + p).strip() if buf else p
    if len(buf) >= MIN_CHARS:
        out.append((ordn, buf))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--db', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), 'eval.sqlite'))
    ap.add_argument('--dump', type=int, default=0, help='随机导出 N 个块到 sample.txt')
    ap.add_argument('--seed', type=int, default=20261212)
    args = ap.parse_args()

    if os.path.exists(args.db):
        os.remove(args.db)
    con = sqlite3.connect(args.db)
    con.execute('PRAGMA journal_mode=WAL')
    con.execute('''
        CREATE VIRTUAL TABLE chunks USING fts5(
            path UNINDEXED, ord UNINDEXED, body UNINDEXED, tokens
        )
    ''')
    meta = con.execute('CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT)').connection

    files = n_chunks = n_chars = 0
    rows = []
    for path in iter_files():
        rel = os.path.relpath(path, ROOT)
        cks = chunk_file(path)
        if not cks:
            continue
        files += 1
        for ordn, body in cks:
            c = clean(body)
            if len(c) < 40:
                continue
            rows.append((rel, ordn, body, ' '.join(bigrams(c))))
            n_chunks += 1
            n_chars += len(c)
        if len(rows) >= 8000:
            break

    con.executemany('INSERT INTO chunks (path, ord, body, tokens) VALUES (?,?,?,?)', rows)
    con.execute('INSERT INTO meta VALUES (?,?)', ('built_at', '2026-12-12'))
    con.execute('INSERT INTO meta VALUES (?,?)', ('chunk_chars', str(CHUNK_CHARS)))
    con.commit()

    print(f'文件 {files}　块 {n_chunks}　有效字 {n_chars:,}　库 {os.path.getsize(args.db)/1024/1024:.1f} MB')

    if args.dump:
        random.seed(args.seed)
        pick = random.sample(range(n_chunks), min(args.dump, n_chunks))
        out = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'sample.txt')
        with open(out, 'w', encoding='utf-8') as f:
            for i in pick:
                rel, ordn, body, _ = rows[i]
                f.write(f'### IDX={i}  {rel} #{ordn}\n{body[:600]}\n\n')
        print(f'抽样 {len(pick)} 块 → {out}')
    con.close()


if __name__ == '__main__':
    sys.exit(main())