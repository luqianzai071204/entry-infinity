#!/bin/bash
set -u
for u in "https://entryinfinity.xyz/login" "https://entryinfinity.xyz/chat" "https://entryinfinity.xyz/harness/"; do
  printf '%s -> ' "$u"
  curl -k -sS -o /dev/null -w 'code=%{http_code} time=%{time_total} redirect=%{redirect_url}\n' --max-time 8 "$u" 2>&1 || true
done
