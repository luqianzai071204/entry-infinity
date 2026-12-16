import shutil, subprocess, sys, pathlib

P = pathlib.Path("/etc/nginx/sites-enabled/entryinfinity.xyz")
BAK = pathlib.Path("/etc/nginx/sites-enabled/entryinfinity.xyz.bak-20261208-dshskin")
src = P.read_text(encoding="utf-8", errors="replace")

if "ei-dsh.css" in src:
    print("SKIP: already patched")
    sys.exit(0)

# 1) 静态主题文件
anchor_css = "location = /calibre { return 308 /calibre/; }"
css_block = anchor_css + """

    location = /ei-dsh.css {
        alias <srv-dir>/entryinfinity-theme/ei-dsh.css;
        default_type text/css;
        add_header Cache-Control "no-cache";
    }"""
if anchor_css not in src:
    print("FAIL: calibre anchor missing"); sys.exit(2)

# 2) 只拦首页，开 buffering 注入；/harness/ 其余路径仍走原 location(out)
anchor_harness = "location = /harness { return 308 /harness/; }"
dsh_block = anchor_harness + """

    # 仅 HTML 首页：开 buffering 才能 sub_filter；SSE 与 API 仍走下面的 off
    location = /harness/ {
        proxy_intercept_errors on;
        error_page 502 503 504 = /boot.html;
        auth_request /_entryinfinity_dsh_auth;
        auth_request_set $gate_job $upstream_http_x_gate_job;
        error_page 401 = @harness_login;
        error_page 403 = @agent_queue;
        proxy_pass http://127.0.0.1:3000/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Accept-Encoding "";
        proxy_buffering on;
        sub_filter '</head>' '<link rel="stylesheet" href="/ei-dsh.css"></head>';
        sub_filter_once on;
        proxy_cookie_path / /;
        add_header Referrer-Policy "no-referrer" always;
    }"""
if anchor_harness not in src:
    print("FAIL: harness anchor missing"); sys.exit(2)

shutil.copy2(P, BAK)
dst = src.replace(anchor_css, css_block, 1).replace(anchor_harness, dsh_block, 1)
P.write_text(dst, encoding="utf-8")
print("PATCHED, backup:", BAK)

r = subprocess.run(["nginx", "-t"], capture_output=True, text=True)
print("nginx -t:", (r.stdout + r.stderr).strip().splitlines()[-1])
if r.returncode != 0:
    shutil.copy2(BAK, P)
    print("REVERTED")
    sys.exit(3)
