#!/usr/bin/env python3
"""know_build.py —— 端侧知识库的构建器（P3）。

背景：原来端侧拉的是 /var/www/ei-models/know/snapshot.json.gz 一个 5.88MB 的
静态文件，生成时间是 Dec 7，没有任何 timer 管它，等于手机上的知识库一次性冻结。
现在改成「服务器出清单 + 端侧按需拉」：

    manifest.json            清单：版本、生成时间、片数、每块 sha256
    blocks/bNNNN.json.gz     分块正文，每块 ≤500 片，每片 ≤800 字
    snapshot.json.gz         兼容入口（老版本 APK 直接拉整个文件，schema 不变）

数据源只有一处：PDLM 的 chunk 索引（<srv-dir>/library/_search/pdlm.sqlite）。
语料、档案、库都在 PDLM 这套索引里，这里不再另建口径。

用法：
    python3 know_build.py --dry     只统计，不写文件
    python3 know_build.py           构建（写 /var/www/ei-models/know）
"""
import gzip
import hashlib
import json
import os
import shutil
import sqlite3
import sys
import time

DB = os.environ.get("PDLM_INDEX_DB", "<srv-dir>/library/_search/pdlm.sqlite")
OUT = os.environ.get("EI_KNOW_OUT", "/var/www/ei-models/know")
BLOCK_SIZE = int(os.environ.get("EI_KNOW_BLOCK", "500"))   # 每块片数
MAX_CHARS = int(os.environ.get("EI_KNOW_CHARS", "800"))    # 每片字数上限
VERSION = 2

DRY = "--dry" in sys.argv


def split_text(text, limit=MAX_CHARS):
    """把长片切成 ≤limit 的几段，优先在句末断开。"""
    text = (text or "").strip()
    if not text:
        return []
    if len(text) <= limit:
        return [text]
    parts, buf = [], ""
    for seg in text.replace("\n", " ").split("。"):
        seg = seg + "。"
        if len(buf) + len(seg) <= limit:
            buf += seg
            continue
        if buf:
            parts.append(buf.strip())
        while len(seg) > limit:
            parts.append(seg[:limit].strip())
            seg = seg[limit:]
        buf = seg
    if buf.strip():
        parts.append(buf.strip())
    return [p for p in parts if p]


def to_millis(value):
    """端侧读的是 Long（JSONObject.optLong），所以这里必须给毫秒数，不能给日期串。"""
    s = (value or "").strip()[:10]
    if not s:
        return 0
    try:
        return int(time.mktime(time.strptime(s, "%Y-%m-%d")) * 1000)
    except Exception:
        return 0


def load_chunks():
    uri = f"file:{DB}?mode=ro"
    con = sqlite3.connect(uri, uri=True, timeout=20)
    con.row_factory = sqlite3.Row
    rows = con.execute("""
        SELECT c.chunk_id, c.item_id, c.item_type, c.title, c.chunk_index,
               c.text, c.content_hash, m.updated AS updated
        FROM chunks c
        LEFT JOIN items_meta m ON m.item_id = c.item_id
        ORDER BY c.item_id, c.chunk_index
    """).fetchall()
    con.close()
    return rows


def main():
    t0 = time.time()
    rows = load_chunks()
    docs = set()
    pieces = []
    for r in rows:
        item_id = r["item_id"] or ""
        title = (r["title"] or "").strip()
        docs.add(item_id)
        base = f"{item_id}#{r['chunk_index'] if r['chunk_index'] is not None else 0}"
        for k, part in enumerate(split_text(r["text"])):
            pieces.append({
                "id": base if k == 0 else f"{base}~{k}",
                "kind": "chunk",
                "itemId": item_id,
                "itemType": r["item_type"] or "",
                "title": title,
                "text": part,
                "updated": to_millis(r["updated"]),
            })

    total_chars = sum(len(p["text"]) for p in pieces)
    blocks = [pieces[i:i + BLOCK_SIZE] for i in range(0, len(pieces), BLOCK_SIZE)]

    # 内容指纹：一天一跑，没变就不重写 24MB，也别让端侧白拉一遍。
    h = hashlib.sha256()
    for p in pieces:
        h.update(p["id"].encode("utf-8"))
        h.update(p["text"].encode("utf-8"))
    digest = h.hexdigest()

    print(f"docs={len(docs)} chunks_raw={len(rows)} pieces={len(pieces)} "
          f"blocks={len(blocks)} chars={total_chars} load={time.time()-t0:.1f}s")

    if not DRY and "--force" not in sys.argv:
        try:
            with open(os.path.join(OUT, "manifest.json"), encoding="utf-8") as f:
                old = json.load(f)
            if old.get("digest") == digest and len(old.get("blocks") or []) == len(blocks):
                print(f"UNCHANGED digest={digest[:12]} — 跳过写入")
                return 0
        except Exception:
            pass

    if DRY:
        for b in blocks[:2]:
            raw = json.dumps({"chunks": b}, ensure_ascii=False).encode()
            print(f"  sample block: pieces={len(b)} raw={len(raw)/1024:.0f}KB "
                  f"gz={len(gzip.compress(raw))/1024:.0f}KB")
        whole = json.dumps({"docs": pieces}, ensure_ascii=False).encode()
        print(f"  snapshot raw={len(whole)/1048576:.1f}MB gz={len(gzip.compress(whole))/1048576:.1f}MB")
        print("DRY OK")
        return 0

    os.makedirs(os.path.join(OUT, "blocks"), exist_ok=True)
    tmp = os.path.join(OUT, ".tmp")
    shutil.rmtree(tmp, ignore_errors=True)
    os.makedirs(os.path.join(tmp, "blocks"), exist_ok=True)

    generated = int(time.time() * 1000)
    manifest = {
        "version": VERSION,
        "generated": generated,
        "digest": digest,
        "docs": len(docs),
        "chunks": len(pieces),
        "blockSize": BLOCK_SIZE,
        "maxChars": MAX_CHARS,
        "blocks": [],
    }

    keep = set()
    for i, block in enumerate(blocks):
        bid = f"b{i:04d}"
        keep.add(bid)
        body = {"version": VERSION, "generated": generated, "block": bid,
                "count": len(block), "chunks": block}
        raw = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        gz = gzip.compress(raw, 6)
        sha = hashlib.sha256(gz).hexdigest()
        with open(os.path.join(tmp, "blocks", bid + ".json.gz"), "wb") as f:
            f.write(gz)
        manifest["blocks"].append({"id": bid, "sha256": sha, "count": len(block), "bytes": len(gz)})

    # 兼容入口：老 APK 直接拉整包，schema 保持 version 1 / docs[]
    snap = {
        "version": 1,
        "generated": generated,
        "count": len(pieces),
        "docs": [{"id": p["id"], "kind": "chunk", "title": p["title"],
                  "text": p["text"], "updated": p["updated"]} for p in pieces],
    }
    snap_raw = json.dumps(snap, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    with open(os.path.join(tmp, "snapshot.json.gz"), "wb") as f:
        f.write(gzip.compress(snap_raw, 6))
    with open(os.path.join(tmp, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=1)

    # 原子替换：先清旧块，再搬新的
    old_blocks = os.path.join(OUT, "blocks")
    for name in os.listdir(old_blocks) if os.path.isdir(old_blocks) else []:
        stem = name.split(".json.gz")[0]
        if stem not in keep:
            os.remove(os.path.join(old_blocks, name))
    for name in os.listdir(os.path.join(tmp, "blocks")):
        shutil.move(os.path.join(tmp, "blocks", name), os.path.join(old_blocks, name))
    shutil.move(os.path.join(tmp, "snapshot.json.gz"), os.path.join(OUT, "snapshot.json.gz"))
    shutil.move(os.path.join(tmp, "manifest.json"), os.path.join(OUT, "manifest.json"))
    shutil.rmtree(tmp, ignore_errors=True)

    for root, dirs, files in os.walk(OUT):
        os.chmod(root, 0o755)
        for f in files:
            os.chmod(os.path.join(root, f), 0o644)

    print(f"WROTE manifest: docs={manifest['docs']} chunks={manifest['chunks']} "
          f"blocks={len(manifest['blocks'])} takes={time.time()-t0:.1f}s")
    return 0


if __name__ == "__main__":
    sys.exit(main())