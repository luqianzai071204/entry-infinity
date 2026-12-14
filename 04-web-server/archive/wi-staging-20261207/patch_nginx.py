import shutil, subprocess, sys, time

P = '/etc/nginx/sites-enabled/entryinfinity.xyz'
src = open(P, encoding='utf-8').read()
orig = src
ts = time.strftime('%Y%m%d-%H%M%S')

def rep(old, new):
    global src
    if old not in src:
        sys.exit('MISSING: ' + old[:80])
    src = src.replace(old, new)

# 1. /dsh/ 尾斜杠 + robots + index 规范化（一次插入，避免互相覆盖）
rep(
    '    location = /harness { return 308 /harness/; }',
    '    location = /robots.txt { root /var/www/ei-edge; default_type text/plain; }\n'
    '    location = /index.html { return 301 /; }\n'
    '    location = /dsh/ { return 308 /dsh; }\n'
    '    location = /harness { return 308 /harness/; }'
)

# 2. 登录回跳：harness 缺 DSH 牌，必须先回 /dsh 换牌
rep('return 302 /login?next=%2Fharness;', 'return 302 /login?next=%2Fdsh;')

# 3. monitor 登录回跳补 next
rep(
    '    location @entryinfinity_monitor_login {\n        return 302 /login;\n    }',
    '    location @entryinfinity_monitor_login {\n        return 302 /login?next=%2Fmonitor%2F;\n    }'
)

# 4. 写死的 release 路径 -> current
rep('<srv-dir>/web-entryinfinity/releases/20261205-knowledge-p3/public',
    '<srv-dir>/web-entryinfinity/current/public')

# 5. 统一 charset
rep(
    'server_name entryinfinity.xyz www.entryinfinity.xyz;\n\n    ssl_certificate',
    'server_name entryinfinity.xyz www.entryinfinity.xyz;\n\n'
    '    charset utf-8;\n'
    '    charset_types text/html text/css text/plain application/javascript application/json;\n\n'
    '    ssl_certificate'
)

# 6. /harness/ 精确匹配补维护页逻辑，与 /harness/ 前缀块对齐
rep(
    '    location = /harness/ {\n        proxy_intercept_errors on;\n        error_page 502 503 504 = /boot.html;',
    '    location = /harness/ {\n        proxy_intercept_errors on;\n        error_page 502 503 504 = /boot.html;\n        if (-f /run/dsh-maintenance) { return 503; }\n        error_page 503 = @dsh_maint;'
)

if src == orig:
    sys.exit('NO CHANGE')

shutil.copy2(P, P + '.bak-' + ts + '-simplify')
open(P, 'w', encoding='utf-8').write(src)
print('written, backup', P + '.bak-' + ts + '-simplify')

r = subprocess.run(['nginx', '-t'], capture_output=True, text=True)
print(r.stdout.strip())
print(r.stderr.strip())
if r.returncode != 0:
    shutil.copy2(P + '.bak-' + ts + '-simplify', P)
    sys.exit('nginx test failed, reverted')
r = subprocess.run(['systemctl', 'reload', 'nginx'], capture_output=True, text=True)
print('reload rc', r.returncode, r.stderr.strip())
