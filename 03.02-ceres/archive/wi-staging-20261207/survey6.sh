for u in / /login /healthz /robots.txt /dsh /dsh/ /harness /harness/ /pdlm/ /calibre/ /services /index.html /share/ /api /monitor; do
  code=$(curl -sk -o /dev/null -w "%{http_code}" "https://entryinfinity.xyz$u" -H "Accept: text/html")
  ct=$(curl -sk -o /dev/null -w "%{content_type}" "https://entryinfinity.xyz$u" -H "Accept: text/html")
  loc=$(curl -sk -o /dev/null -D - "https://entryinfinity.xyz$u" -H "Accept: text/html" | grep -i "^location:" | tr -d "\r" | cut -d" " -f2)
  echo "$u | $code | $ct | $loc"
done
echo "### {content_type} test"
curl -sk -o /dev/null -w "%{content_type}\n" https://entryinfinity.xyz/login
