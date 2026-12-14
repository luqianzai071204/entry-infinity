#!/bin/bash
set -u
token=$(journalctl -u dsh-web.service --since '15 minutes ago' --no-pager 2>/dev/null | sed -n 's/.*token=//p' | tail -1)
echo "token_len=${#token}"
if [ -n "$token" ]; then
  curl -k -sS -o /dev/null -w 'public_root=%{http_code} time=%{time_total}\n' --max-time 10 "https://entryinfinity.xyz/harness/?token=$token" || true
  curl -k -sS -o /dev/null -w 'public_api=%{http_code} time=%{time_total}\n' --max-time 10 "https://entryinfinity.xyz/harness/api/health?token=$token" || true
fi
echo '=== nginx harness ==='
nginx -T 2>/dev/null | grep -A 12 -B 3 'location /harness' | head -40 || true
