set -u
echo "### releases"
ls -1 <srv-dir>/web-entryinfinity/releases/
echo "### current symlink"
ls -l <srv-dir>/web-entryinfinity/current 2>&1 | head -3
echo "### unit"
systemctl cat web-entryinfinity.service | head -40
echo "### dropins"
ls -1 /etc/systemd/system/web-entryinfinity.service.d/ 2>&1
echo "### shows"
systemctl show -p WorkingDirectory -p ExecStart web-entryinfinity.service
echo "### nginx head"
sed -n "40,200p" /etc/nginx/sites-enabled/entryinfinity.xyz
