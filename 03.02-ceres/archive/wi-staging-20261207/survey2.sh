set -u
echo "### nginx tree"
ls -l /etc/nginx/sites-enabled/ 2>&1
ls -l /etc/nginx/conf.d/ 2>&1 | head
echo "### 30-release"
cat /etc/systemd/system/web-entryinfinity.service.d/30-release.conf
echo "### all dropin first lines"
for f in /etc/systemd/system/web-entryinfinity.service.d/*.conf; do echo "--- $f"; head -12 "$f"; done 2>&1 | head -160
