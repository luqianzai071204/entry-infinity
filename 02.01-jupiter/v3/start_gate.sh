#!/bin/bash
set -u
systemctl start agent-gate.service
sleep 3
systemctl status agent-gate.service --no-pager -l 2>&1 | head -12
ss -ltnp 2>/dev/null | grep 8095 || true
free -h
