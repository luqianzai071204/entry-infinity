set -e
N=/etc/nginx/sites-enabled/entryinfinity.xyz
python3 - <<"PY"
p='/etc/nginx/sites-enabled/entryinfinity.xyz'
s=open(p,encoding='utf-8').read()
old='    charset_types text/html text/css text/plain application/javascript application/json;'
new='    charset_types text/html text/xml text/plain text/vnd.wap.wml application/javascript application/rss+xml text/css application/json;'
if old not in s: raise SystemExit('charset line missing')
open(p,'w',encoding='utf-8').write(s.replace(old,new))
print('charset_types normalized')
PY
mkdir -p /etc/nginx/backups-20261208
for f in /etc/nginx/sites-enabled/*.bak-*; do
  [ -e "$f" ] || continue
  mv "$f" /etc/nginx/backups-20261208/
done
echo "### sites-enabled now"
ls -1 /etc/nginx/sites-enabled/
echo "### backups moved"
ls -1 /etc/nginx/backups-20261208/
echo "### nginx test"
nginx -t 2>&1 | tail -6
systemctl reload nginx
echo reload-ok