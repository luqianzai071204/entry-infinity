set -u
U=/etc/systemd/system/web-entryinfinity.service
D=/etc/systemd/system/web-entryinfinity.service.d/30-release.conf
B=/etc/systemd/backups-20261208
mkdir -p $B
cp -a $U $B/web-entryinfinity.service
cp -a $D $B/30-release.conf

python3 - <<"PY"
u='/etc/systemd/system/web-entryinfinity.service'
d='/etc/systemd/system/web-entryinfinity.service.d/30-release.conf'
s=open(u,encoding='utf-8').read()
s=s.replace('WorkingDirectory=<srv-dir>/web-entryinfinity/releases/20261202-p2','WorkingDirectory=<srv-dir>/web-entryinfinity/current')
open(u,'w',encoding='utf-8').write(s)
t=open(d,encoding='utf-8').read()
t=t.replace('WorkingDirectory=<srv-dir>/web-entryinfinity/releases/20261205-knowledge-p3','WorkingDirectory=<srv-dir>/web-entryinfinity/current')
open(d,'w',encoding='utf-8').write(t)
print('units updated')
PY

systemctl daemon-reload
systemctl restart web-entryinfinity.service
sleep 3
if ! systemctl is-active --quiet web-entryinfinity.service; then
  echo "RESTART FAILED, rolling back"
  cp -a $B/web-entryinfinity.service $U
  cp -a $B/30-release.conf $D
  systemctl daemon-reload
  systemctl restart web-entryinfinity.service
  systemctl status web-entryinfinity.service --no-pager -l | head -12
  exit 1
fi
echo "### active"
systemctl show -p WorkingDirectory -p MainPID web-entryinfinity.service
readlink /proc/$(systemctl show -p MainPID --value web-entryinfinity.service)/cwd
echo "### enable share"
systemctl enable share-entryinfinity.service 2>&1 | tail -2
echo "### local check"
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8090/healthz