#!/bin/bash
set -u
echo '=== DSH WEB UNIT ==='
sed -n '1,180p' /etc/systemd/system/dsh-web.service 2>/dev/null || true
echo '=== DROPINS ==='
find /etc/systemd/system/dsh-web.service.d -maxdepth 1 -type f -print 2>/dev/null | while read f; do
  echo "--- $f"
  sed -n '1,120p' "$f" 2>/dev/null || true
done
echo '=== MEM ==='
free -h
echo '=== DSH HOME ==='
ls -la "<home>"/.dsh/profiles/web 2>/dev/null || true
echo '=== WEB HELP ==='
timeout 12 /usr/bin/dsh web --help 2>&1 | head -60 || true
echo '=== SERVICE ==='
systemctl status dsh-web.service --no-pager -l 2>/dev/null | head -40 || true
