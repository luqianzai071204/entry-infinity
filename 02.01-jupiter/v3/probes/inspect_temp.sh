#!/bin/bash
set -u
echo '=== DAILY TREE ==='
find /var/backups/chat-infinity/daily -maxdepth 2 -mindepth 1 -printf '%TY-%Tm-%Td %TH:%TM %y %10s %p\n' 2>/dev/null | sort
echo '=== DAILY SIZES ==='
du -sh /var/backups/chat-infinity/daily/* 2>/dev/null | sort -h
echo '=== TEMP FILE HANDLES ==='
for p in /tmp/w.sqlite /tmp/w2.sqlite /tmp/imp.sqlite /tmp/a.sqlite /tmp/restore-test "<home>"/chat-v3/test/rollback-drill.sqlite "<home>"/chat-v3/test/memory-test.sqlite "<home>"/ci-memory-staging; do
  echo "--- $p"
  ls -ld "$p" 2>/dev/null || true
  fuser -v "$p" 2>&1 || true
done
echo '=== TEMP DIR SIZES ==='
du -sh /tmp/restore-test /tmp/w4 /tmp/ci-js 2>/dev/null || true
echo '=== CURRENT OPEN DB ==='
fuser -v "<data-dir>"/archive.sqlite "<data-dir>"/memory.sqlite 2>&1 || true
