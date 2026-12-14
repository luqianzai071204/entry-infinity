python3 - <<"PY"
import glob, re
for p in glob.glob('<srv-dir>/web-entryinfinity/current/public/*.html'):
    s=open(p,encoding='utf-8').read()
    n=s.count('>HarmonyOS Sans SC</a>')
    if n:
        s=s.replace('>HarmonyOS Sans SC</a>','>MiSans</a>')
        open(p,'w',encoding='utf-8').write(s)
        print('footer',p,n)
# 字体栈兜底统一
p='<srv-dir>/web-entryinfinity/current/public/app.css'
s=open(p,encoding='utf-8').read()
s=s.replace('"Entry Harmony","HarmonyOS Sans SC"','"MiSans","PingFang SC"',1)
open(p,'w',encoding='utf-8').write(s)
p='<srv-dir>/web-entryinfinity/current/public/login.css'
s=open(p,encoding='utf-8').read()
s=s.replace('"Entry Harmony", "HarmonyOS Sans SC"','"MiSans", "PingFang SC"',1)
open(p,'w',encoding='utf-8').write(s)
p='<srv-dir>/web-entryinfinity/current/public/status.css'
s=open(p,encoding='utf-8').read()
s=s.replace('font-family: system-ui, -apple-system, "HarmonyOS Sans SC", sans-serif','font-family: "MiSans", "PingFang SC", system-ui, sans-serif',1)
open(p,'w',encoding='utf-8').write(s)
print('css stacks unified')
PY