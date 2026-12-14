cp <home>/wi-staging/ei-palette.css <srv-dir>/entryinfinity-theme/ei-palette.css
python3 - <<"PY"
import os, re
PUB='<srv-dir>/web-entryinfinity/current/public'
for f in ['login.html','services.html','status.html','operations.html']:
    p=os.path.join(PUB,f)
    s=open(p,encoding='utf-8').read()
    if '/ei-type.css' not in s:
        s=s.replace('<link rel="stylesheet" href="/ei-palette.css">',
                    '<link rel="stylesheet" href="/ei-type.css">\n<link rel="stylesheet" href="/ei-palette.css">',1)
        open(p,'w',encoding='utf-8').write(s)
        print('type linked',f)
PY
echo "### palette bytes"
wc -c <srv-dir>/entryinfinity-theme/ei-palette.css