#!/bin/bash
set -euo pipefail
pkill -f '"<home>"/chat-v3/audit_db.py' || true
pkill -f '"<home>"/chat-v3/audit_db.sh' || true
sleep 1
ps -eo pid,cmd | grep -E 'audit_db' | grep -v grep || true
