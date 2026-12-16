cp <home>/wi-staging/ei-palette.css <srv-dir>/entryinfinity-theme/ei-palette.css
python3 - <<"PY"
import glob
for p in glob.glob('<srv-dir>/web-entryinfinity/current/public/*.html'):
    s=open(p,encoding='utf-8').read()
    if '界面使用 HarmonyOS Sans SC' in s:
        s=s.replace('界面使用 HarmonyOS Sans SC','界面使用 MiSans')
        open(p,'w',encoding='utf-8').write(s)
        print('footer',p)
PY
wc -c <srv-dir>/entryinfinity-theme/ei-palette.css