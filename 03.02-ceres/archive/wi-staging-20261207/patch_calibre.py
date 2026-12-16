import shutil, subprocess, sys, pathlib

P = pathlib.Path("/etc/nginx/sites-enabled/entryinfinity.xyz")
BAK = pathlib.Path("/etc/nginx/sites-enabled/entryinfinity.xyz.bak-20261207-calibreskin")
src = P.read_text(encoding="utf-8", errors="replace")

if "sub_filter" in src:
    print("SKIP: sub_filter already present")
    sys.exit(0)

anchor_loc = "location ^~ /calibre/ {\n"
if anchor_loc not in src:
    print("FAIL: calibre location anchor not found")
    sys.exit(2)

inject = anchor_loc + (
    '        proxy_set_header Accept-Encoding "";\n'
    '        sub_filter \'</head>\' \'<link rel="stylesheet" href="/calibre-theme.css">\\n</head>\';\n'
    "        sub_filter_once on;\n"
)

anchor_308 = "location = /calibre { return 308 /calibre/; }"
extra = (
    anchor_308 + "\n"
    "    location = /calibre-theme.css {\n"
    "        alias <srv-dir>/entryinfinity-theme/ei-calibre.css;\n"
    "        default_type text/css;\n"
    '        add_header Cache-Control "public, max-age=300";\n'
    "    }\n"
)

if anchor_308 not in src:
    print("FAIL: calibre 308 anchor not found")
    sys.exit(2)

shutil.copy2(P, BAK)
dst = src.replace(anchor_loc, inject, 1).replace(anchor_308, extra, 1)

# calibre 段内缓冲必须开启，sub_filter 才稳定生效；只改这一段
start = dst.index(anchor_loc)
end = dst.index("# END Calibre-Web", start)
seg = dst[start:end].replace("proxy_buffering off;", "proxy_buffering on;")
dst = dst[:start] + seg + dst[end:]

P.write_text(dst, encoding="utf-8")
print("PATCHED, backup:", BAK)

r = subprocess.run(["nginx", "-t"], capture_output=True, text=True)
print("nginx -t:", r.stdout.strip(), r.stderr.strip())
if r.returncode != 0:
    shutil.copy2(BAK, P)
    print("REVERTED due to nginx -t failure")
    sys.exit(3)
