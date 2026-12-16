cp <home>/wi-staging/ei-palette.css <srv-dir>/entryinfinity-theme/ei-palette.css
python3 - <<"PY"
p='<srv-dir>/web-entryinfinity/current/public/status.html'
s=open(p,encoding='utf-8').read()
if 'data-entry-ui' not in s.split('>')[0]:
    s=s.replace('<html lang="zh-CN">','<html lang="zh-CN" data-entry-ui="status">',1)
    open(p,'w',encoding='utf-8').write(s)
    print('status attr added')
else:
    print('already')
PY