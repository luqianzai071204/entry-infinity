#!/bin/bash
set -euo pipefail
cp "<data-dir>"/migration-v3-report.json "<home>"/chat-v3/migration-v3-report.json
cp /var/backups/chat-infinity/memory-pre-v3-20261203-163446.sqlite.json "<home>"/chat-v3/ || true
cp /var/backups/chat-infinity/memory-pre-v3-20261203-163446.sqlite.stdout.json "<home>"/chat-v3/ || true
chown "<user>":"<user>" "<home>"/chat-v3/migration-v3-report.json "<home>"/chat-v3/memory-pre-v3-*.json 2>/dev/null || true
systemctl status chat-infinity-v2 --no-pager > "<home>"/chat-v3/service_status_after.txt 2>&1 || true
chown "<user>":"<user>" "<home>"/chat-v3/service_status_after.txt
ls -lh "<home>"/chat-v3/migration-v3-report.json "<home>"/chat-v3/memory-pre-v3-*.json "<home>"/chat-v3/service_status_after.txt
