python3 - <<"PY"
p='<srv-dir>/web-entryinfinity/current/server/server.mjs'
s=open(p,encoding='utf-8').read()
s=s.replace("fsp.statSync(path.join(PUBLIC_DIR, 'index.html'))","fs.statSync(path.join(PUBLIC_DIR, 'index.html'))",1)
open(p,'w',encoding='utf-8').write(s)
PY
systemctl restart web-entryinfinity.service
sleep 2
curl -s http://127.0.0.1:8090/api/version.json; echo
systemctl is-active web-entryinfinity.service