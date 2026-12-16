#!/bin/bash
set -u
echo '=== DAILY ==='
du -sh /var/backups/chat-infinity/daily 2>/dev/null
for d in /var/backups/chat-infinity/daily/20261203-*; do
  [ -e "$d" ] || continue
  printf '%s\t' "$(du -sh "$d" 2>/dev/null | awk '{print $1}')"
  basename "$d"
done
echo '=== OTHER ==='
du -sh /var/backups/chat-infinity 2>/dev/null
du -sh "<user-home>"/.local 2>/dev/null
echo '=== FREE ==='
df -h /
