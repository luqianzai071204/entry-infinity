import pathlib, shutil, sys

CONF = pathlib.Path("/etc/nginx/sites-enabled/entryinfinity.xyz")
TEXT = CONF.read_text(encoding="utf-8")
BLOCK = """
    # MiSans 内置字体（Node 侧不提供 /fonts/，由 nginx 直接静态服务）
    location ^~ /fonts/ {
        alias <srv-dir>/web-entryinfinity/releases/20261205-knowledge-p3/public/fonts/;
        types { font/woff2 woff2; }
        default_type font/woff2;
        add_header Cache-Control "public, max-age=31536000, immutable";
    }
"""

if "/fonts/" in TEXT and "alias <srv-dir>/web-entryinfinity" in TEXT:
    print("already patched")
    sys.exit(0)

ANCHOR = "    location = /calibre { return 308 /calibre/; }"
if ANCHOR not in TEXT:
    print("anchor missing")
    sys.exit(1)

shutil.copy2(CONF, str(CONF) + ".bak-20261208-fonts")
TEXT = TEXT.replace(ANCHOR, BLOCK + "\n" + ANCHOR, 1)
CONF.write_text(TEXT, encoding="utf-8")
print("patched")
