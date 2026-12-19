#!/bin/bash
set -euo pipefail
install -o ei-web -g ei-web -m 0644 "<home>"/chat-v3/stage/gateway.mjs "<srv-dir>"/chat-infinity-v2/server/gateway.mjs
systemctl restart chat-infinity-v2
sleep 2
systemctl is-active chat-infinity-v2
journalctl -u chat-infinity-v2 -n 8 2>&1 | cat
