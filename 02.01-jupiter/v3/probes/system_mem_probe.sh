#!/bin/bash
set -u
echo '=== SYSTEMD RUNNING SERVICES ==='
systemctl list-units --type=service --state=running --no-pager | sed -n '1,80p'
echo '=== MEMORY BY CGROUP ==='
systemd-cgtop -m --iterations=1 --depth=2 2>/dev/null | head -30 || true
echo '=== DSH WEB CONFIG ==='
sed -n '1,160p' /etc/systemd/system/dsh-web.service
for f in /etc/systemd/system/dsh-web.service.d/*.conf; do echo "--- $f"; sed -n '1,100p' "$f"; done
echo '=== DSH WEB START SCRIPT ==='
sed -n '1,120p' /usr/local/bin/dsh-web-start.sh
echo '=== DSH USER PROFILE ==='
find "<data-dir>"/.dsh/profiles/web -maxdepth 1 -type f -print -exec sh -c 'echo ---; sed -n "1,100p" "$1"' _ {} \; 2>/dev/null
echo '=== DSH USER SIZE ==='
du -sh "<data-dir>" 2>/dev/null || true
echo '=== PORT 8093 ==='
ss -ltnp 2>/dev/null | grep 8093 || true
