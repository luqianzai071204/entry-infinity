python3 - <<"PY"
p='<srv-dir>/web-entryinfinity/current/public/login.html'
s=open(p,encoding='utf-8').read()
s=s.replace('界面使用 HarmonyOS Sans SC','界面使用 MiSans')
s=s.replace('</body>','<style>html[data-entry-ui="login"] .login-card *{border-radius:0}</style>\n</body>',1)
open(p,'w',encoding='utf-8').write(s)
print('login footer fixed')
PY