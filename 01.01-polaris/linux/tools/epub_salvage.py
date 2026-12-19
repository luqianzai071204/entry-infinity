#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""epub_salvage.py — 从截断的 EPUB（ZIP 缺中央目录）里把能救的条目抠出来重封。

原理：截断的 zip 仍保留完整的 local file header 序列，只是最后没有 central
directory。按 PK\\x03\\x04 顺序扫头、逐个 inflate 到下一个头或 EOF，再按原条目名
重新打包成合法 zip。mimetype 按 EPUB 规范放第一个且不压缩。

局限：断口所在的那个条目（通常是最后一个 xhtml/图片）只能拿到前半截，内容缺尾。
所以救回来的是"能打开、能读大部分章节"的版本，不是完整原版。

用法：python3 epub_salvage.py <坏文件> [-o 输出.epub]
"""
import struct
import sys
import zipfile
import zlib
from pathlib import Path

SIG = b"PK\x03\x04"


def salvage(src: Path):
    data = src.read_bytes()
    entries = []          # (name, bytes)
    pos = 0
    n = len(data)
    truncated_entry = None
    while True:
        pos = data.find(SIG, pos)
        if pos < 0:
            break
        if pos + 30 > n:
            break
        (_sig, _ver, flags, method, _t, _d, _crc, csize, _usize,
         nlen, elen) = struct.unpack("<4sHHHHHIIIHH", data[pos:pos + 30])
        name = data[pos + 30:pos + 30 + nlen].decode("utf-8", "replace")
        start = pos + 30 + nlen + elen
        # 下一个头部的位置 = 本条目数据的结束（data descriptor / 截断都落在这里）
        nxt = data.find(SIG, start)
        if nxt < 0:
            nxt = n
        body = data[start:nxt]
        # 去掉可能的 data descriptor（PK\x07\x08）
        dd = body.find(b"PK\x07\x08")
        if flags & 0x08 and dd >= 0:
            body = body[:dd]
        pos = nxt
        if name.endswith("/"):
            continue
        out = None
        if method == 0:
            out = body
        elif method == 8:
            d = zlib.decompressobj(-15)
            try:
                out = d.decompress(body)
                if not d.eof:
                    truncated_entry = name
            except zlib.error:
                truncated_entry = name
                continue   # 头都解不出来，跳过
        else:
            continue       # 其它压缩方式（bzip2/lzma）罕见，跳过
        if out:
            entries.append((name, out))
    if truncated_entry:
        print("  末段被截断的条目：%s" % truncated_entry)
    return entries, truncated_entry


def rebuild(entries, dst: Path):
    names = {n for n, _ in entries}
    if "mimetype" not in names:
        print("  ! 没找到 mimetype，可能不是 epub")
    order = sorted(entries, key=lambda e: (e[0] != "mimetype",))
    with zipfile.ZipFile(dst, "w") as z:
        for name, blob in order:
            comp = zipfile.ZIP_STORED if name == "mimetype" else zipfile.ZIP_DEFLATED
            z.writestr(name, blob, compress_type=comp)


def main():
    src = Path(sys.argv[1])
    out = None
    if "-o" in sys.argv:
        out = Path(sys.argv[sys.argv.index("-o") + 1])
    else:
        out = src.with_name(src.stem + ".salvaged.epub")
    entries, trunc = salvage(src)
    total = sum(len(b) for _, b in entries)
    print("  救回 %d 个条目，解压后 %.1f KB" % (len(entries), total / 1024))
    rebuild(entries, out)
    print("  → %s" % out)


if __name__ == "__main__":
    main()
