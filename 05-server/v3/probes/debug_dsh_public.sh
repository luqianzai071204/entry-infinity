#!/bin/bash
set -u
echo '=== NGINX HARNESS ROUTES ==='
nginx -T 2>/dev/null | grep -n -A 20 -B 5 'harness' | head -80 || true
echo '=== DSH LOG LAST 80 ==='
journalctl -u dsh-web.service -n 80 --no-pager 2>&1 | tail -80 || true
echo '=== PUBLIC RESPONSE ==='
token=$(journalctl -u dsh-web.service --since '20 minutes ago' --no-pager 2>/dev/null | sed -n 's/.*token=//p' | tail -1)
rm -f /tmp/dsh_headers /tmp/dsh_body
if [ -n "$token" ]; then
  curl -k -sS -D /tmp/dsh_headers -o /tmp/dsh_body --max-time 10 "https://entryinfinity.xyz/harness/?token=$token" || true
  echo "headers:"; sed -n '1,20p' /tmp/dsh_headers
  echo "body_bytes=$(wc -c < /tmp/dsh_body 2>/dev/null || echo 0)"
  echo "body_head:"; head -c 400 /tmp/dsh_body 2>/dev/null; echo
fi
echo '=== LOCAL ROOT WITH HOST/TOKEN ==='
if [ -n "$token" ]; then
  curl -sS -o /tmp/local_body -w 'local_root=%{http_code} time=%{time_total}\n' --max-time 8 -H 'Host: entryinfinity.xyz' "http://127.0.0.1:3000/?token=$token" || true
  echo "local_bytes=$(wc -c < /tmp/local_body 2>/dev/null || echo 0)"; head -c 200 /tmp/local_body 2>/dev/null; echo
fi
