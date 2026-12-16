#!/bin/bash
set -u
echo '=== stop idle CLI gate ==='
systemctl stop agent-gate.service 2>/dev/null || true
echo '=== stop leftover test processes ==='
for p in 3986845 3986843 3993344; do
  if [ -d /proc/$p ]; then
    echo "killing $p"
    kill "$p" 2>/dev/null || true
  fi
done
sleep 2
echo '=== states ==='
systemctl is-active agent-gate.service 2>/dev/null || true
ps -eo pid,ppid,user,%mem,rss,etime,cmd | grep -E 'agent-gate|mock-deepseek|gateway.mjs|ei-cli-bridge|dsh' | grep -v grep || true
echo '=== memory ==='
free -h
