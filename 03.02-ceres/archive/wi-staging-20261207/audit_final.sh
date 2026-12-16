echo "### nginx"
nginx -t 2>&1 | tail -3
echo "### units"
for u in web-entryinfinity share-entryinfinity dsh-web agent-gate pdlm-gateway pdlm-gateway calibre-wake.socket entry-monitor-shim nginx; do printf "%-24s %-2s %s\n" $u "$(systemctl is-active $u 2>&1)" "$(systemctl is-enabled $u 2>&1)"; done
echo "### version"
curl -sk https://entryinfinity.xyz/api/version.json; echo
echo "### codes"
for u in / /login /robots.txt /dsh /dsh/ /harness /harness/ /pdlm/ /calibre/ /services /status /operations /index.html /healthz /api/version.json; do
  printf "%-18s %s\n" $u "$(curl -sk -o /dev/null -w "%{http_code}->%{redirect_url}" https://entryinfinity.xyz$u -H "Accept: text/html")"
done
echo "### config loaded"
ls -1 /etc/nginx/sites-enabled/