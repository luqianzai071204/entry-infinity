echo "### hardcoded release refs in nginx"
grep -n "releases/2026" /etc/nginx/sites-enabled/entryinfinity.xyz
echo "### hardcoded refs in conf.d"
grep -rn "releases/2026" /etc/nginx/conf.d/ 2>/dev/null
echo "### systemd refs"
grep -rn "releases/2026" /etc/systemd/system/web-entryinfinity.service /etc/systemd/system/web-entryinfinity.service.d/ 2>/dev/null
echo "### other units referencing releases"
grep -rln "releases/2026" /etc/systemd/system/ 2>/dev/null
echo "### share service"
systemctl status share-entryinfinity.service --no-pager 2>&1 | head -6
echo "### theme dir"
ls -l <srv-dir>/entryinfinity-theme/
