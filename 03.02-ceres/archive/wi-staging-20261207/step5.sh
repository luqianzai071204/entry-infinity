set -e
TS=$(date +%Y%m%d-%H%M%S)
tar czf <root>/backup-public-$TS.tgz -C <srv-dir>/web-entryinfinity/current public >/dev/null 2>&1 || true
cp <home>/wi-staging/ei-palette.css <srv-dir>/entryinfinity-theme/ei-palette.css
chmod 644 <srv-dir>/entryinfinity-theme/ei-palette.css
python3 <home>/wi-staging/patch2.py
systemctl reload nginx
echo "### palette live"
curl -sk -o /dev/null -w "%{http_code} %{content_type}\n" https://entryinfinity.xyz/ei-palette.css