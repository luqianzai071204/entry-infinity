#!/bin/bash
set -u
echo '=== DF ==='
df -h
echo '=== INODES ==='
df -i
echo '=== TOP LEVEL ==='
du -x -h --max-depth=1 / 2>/dev/null | sort -h | tail -20
echo '=== VAR ==='
du -x -h --max-depth=1 /var 2>/dev/null | sort -h | tail -20
echo '=== HOME ==='
du -x -h --max-depth=2 /home 2>/dev/null | sort -h | tail -30
echo '=== OPT ==='
du -x -h --max-depth=2 /opt 2>/dev/null | sort -h | tail -30
echo '=== BACKUPS ==='
ls -lah /var/backups 2>/dev/null || true
du -sh /var/backups/chat-infinity/* 2>/dev/null | sort -h || true
echo '=== BIG FILES ==='
find /var /home /opt /tmp -xdev -type f -size +50M -printf '%s\t%p\n' 2>/dev/null | sort -nr | head -40
echo '=== TMP OLD ==='
find /tmp /var/tmp -xdev -type f -mtime +14 -printf '%TY-%Tm-%Td\t%s\t%p\n' 2>/dev/null | sort | tail -40
echo '=== HOME DESK ==='
ls -lah "<home>" 2>/dev/null || true
echo '=== HOME "<user>" ==='
ls -lah "<user-home>" 2>/dev/null || true
echo '=== JOURNAL ==='
journalctl --disk-usage 2>/dev/null || true
echo '=== DONE ==='
