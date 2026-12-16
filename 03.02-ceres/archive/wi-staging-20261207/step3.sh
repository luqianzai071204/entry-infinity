python3 - <<"PY"
p='/etc/nginx/sites-enabled/entryinfinity.xyz'
s=open(p,encoding='utf-8').read()
old='    charset_types text/html text/xml text/plain text/vnd.wap.wml application/javascript application/rss+xml text/css application/json;'
new='    charset_types text/css application/json;'
assert old in s
open(p,'w',encoding='utf-8').write(s.replace(old,new))
PY
nginx -t 2>&1 | tail -4
systemctl reload nginx
echo "### matrix"
for u in / /index.html /robots.txt /dsh /dsh/ /harness /harness/ /pdlm/ /calibre/ /services /monitor; do
  out=$(curl -sk -o /dev/null -w "%{http_code} %{content_type} %{redirect_url}" "https://entryinfinity.xyz$u" -H "Accept: text/html")
  echo "$u -> $out"
done