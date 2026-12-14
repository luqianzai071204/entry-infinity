python3 - <<"PY"
p='<srv-dir>/web-entryinfinity/current/server/server.mjs'
s=open(p,encoding='utf-8').read()
anchor="  if (pathname === '/healthz') {"
assert anchor in s
block='''  // 单一版本口径：当前 release、主题文件与前端入口的时间戳
  if (pathname === '/api/version.json') {
    const rel = path.basename(ROOT);
    let stamp = 'n/a';
    try { stamp = fsp.statSync(path.join(PUBLIC_DIR, 'index.html')).mtime.toISOString(); } catch { /* release not mounted */ }
    sendJson(res, 200, { ok: true, release: rel, entry: stamp, node: process.version });
    return;
  }

'''
s=s.replace(anchor, block+anchor,1)
open(p,'w',encoding='utf-8').write(s)
print('version endpoint added')
PY
systemctl restart web-entryinfinity.service
sleep 2
curl -s http://127.0.0.1:8090/api/version.json
echo
curl -sk https://entryinfinity.xyz/api/version.json