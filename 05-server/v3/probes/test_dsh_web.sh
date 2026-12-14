#!/bin/bash
set -u
token=$(journalctl -u dsh-web.service --since '10 minutes ago' --no-pager 2>/dev/null | sed -n 's/.*token=//p' | tail -1)
echo "token_len=${#token}"
if [ -n "$token" ]; then
  curl -sS -o /dev/null -w 'root=%{http_code}\n' --max-time 8 "http://127.0.0.1:3000/harness/?token=$token" || true
  curl -sS -o /dev/null -w 'api=%{http_code}\n' --max-time 8 -H 'Host: entryinfinity.xyz' "http://127.0.0.1:3000/harness/?token=$token" || true
else
  echo no-token
fi
echo '=== service ==='
systemctl show -p ActiveState -p SubState -p MemoryCurrent -p MemoryPeak -p MemoryMax -p MemoryHigh --value dsh-web.service
echo '=== sockets ==='
ss -ltnp 2>/dev/null | grep 3000 || true
