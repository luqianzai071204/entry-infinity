import shutil, subprocess, sys, time, os

TS = time.strftime('%Y%m%d-%H%M%S')

def read(p):
    return open(p, encoding='utf-8').read()

def write(p, s):
    shutil.copy2(p, p + '.bak-' + TS + '-palette') if not p.endswith('.css.bak') else None
    open(p, 'w', encoding='utf-8').write(s)

def sub(p, old, new, must=True):
    s = read(p)
    if old not in s:
        if must:
            sys.exit('MISSING in %s: %s' % (p, old[:70]))
        return False
    if p.startswith('/etc/nginx'):
        pass
    open(p, 'w', encoding='utf-8').write(s.replace(old, new, 1))
    return True

# ---------- 1. nginx ----------
N = '/etc/nginx/sites-enabled/entryinfinity.xyz'
sub(N, '''    location = /ei-type.css {''', '''    location = /ei-palette.css {
        alias <srv-dir>/entryinfinity-theme/ei-palette.css;
        default_type text/css;
        add_header Cache-Control "no-cache";
    }

    location = /ei-type.css {''')

sub(N, '''    location ^~ /harness/dsh-readonly-v4 { return 404; }''', '''    location ^~ /harness/dsh-readonly-v4 { return 404; }

    # DSH 插件配置：harness 前端会请求这个根路径，缺了就是 404
    location ^~ /modlens/ {
        auth_request /_entryinfinity_dsh_auth;
        error_page 401 = @harness_login;
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
    }''')

# ---------- 2. 二级页统一色板 ----------
PUB = '<srv-dir>/web-entryinfinity/current/public'
for f in ['login.html', 'services.html', 'status.html', 'operations.html']:
    p = os.path.join(PUB, f)
    s = read(p)
    if '/ei-palette.css' in s:
        print('already linked', f)
        continue
    if '</head>' not in s:
        sys.exit('no </head> in ' + f)
    s = s.replace('</head>', '<link rel="stylesheet" href="/ei-palette.css">\n</head>', 1)
    open(p, 'w', encoding='utf-8').write(s)
    print('linked', f)

# ---------- 3. entry-ui 默认色 ----------
sub(PUB + '/entry-ui.css', '--entry-ui-accent: #5B4BFF;', '--entry-ui-accent: #1D4E6F;')
sub(PUB + '/entry-ui.css', 'var(--accent, #8B7CFF)', 'var(--accent, #3E9BD6)')
sub(PUB + '/entry-ui.css', '--entry-ui-selected: #5B4BFF;', '--entry-ui-selected: #E4EF00;', must=False)

sub(PUB + '/entry-ui.js',
    "? '#05070F' : '#F3F5FA'",
    "? '#0A1119' : '#F4F1E8'")

# ---------- 4. ui.js 默认强调色去紫 ----------
sub(PUB + '/ui.js',
    "violet: { label: '紫罗兰', color: '#5B4BFF', soft: '#ECE9FF', line: '#D8D2FF' },",
    "violet: { label: '深蓝', color: '#1D4E6F', soft: '#E7E3D3', line: '#C9C3AE' },")
sub(PUB + '/ui.js',
    "root.style.setProperty('--accent', dark ? '#8B7CFF' : '#5B4BFF');",
    "root.style.setProperty('--accent', dark ? '#3E9BD6' : '#1D4E6F');")
sub(PUB + '/ui.js',
    "root.style.setProperty('--accent-soft', dark ? '#1B1740' : '#ECE9FF');",
    "root.style.setProperty('--accent-soft', dark ? '#0F2233' : '#E7E3D3');")
sub(PUB + '/ui.js',
    "root.style.setProperty('--accent-line', dark ? '#2F2960' : '#D8D2FF');",
    "root.style.setProperty('--accent-line', dark ? '#1C4A6B' : '#C9C3AE');")
sub(PUB + '/ui.js',
    "dark ? (skin ? '#0A1119' : '#05070F') : (skin ? '#F4F1E8' : '#F3F5FA')",
    "dark ? '#0A1119' : '#F4F1E8'")

# ---------- 5. PDLM 抽屉关闭按钮未登记 ----------
sub(PUB + '/pdlm/index.html',
    "drawer: document.getElementById('drawer'), back: document.getElementById('drawerBack'),",
    "drawer: document.getElementById('drawer'), back: document.getElementById('drawerBack'), drawerClose: document.getElementById('drawerClose'),")

print('text patches done')
r = subprocess.run(['nginx', '-t'], capture_output=True, text=True)
print(r.stderr.strip())
sys.exit(r.returncode)
