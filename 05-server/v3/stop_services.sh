#!/bin/bash
set -u
echo '=== stopping dsh ==='
systemctl stop dsh-capability-broker.service || true
echo '=== stopping doubao cli bridge ==='
systemctl stop ei-cli-bridge.service || true
sleep 2
# 清理此前手工启动的重复 bridge（EI_CLI_TOKEN=testtoken，PPID 1，非 systemd 主进程）
for p in 3934592 3934590; do
  if [ -d "/proc/$p" ]; then
    echo "killing stale pid $p"
    kill "$p" 2>/dev/null || true
  fi
done
sleep 1
echo '=== active states ==='
systemctl is-active dsh-capability-broker.service || true
systemctl is-active ei-cli-bridge.service || true
echo '=== remaining processes ==='
ps -eo pid,ppid,user,%mem,rss,etime,cmd | grep -Ei 'dsh|ei-cli-bridge|doubao|chat-infinity' | grep -v grep || true
echo '=== memory ==='
free -h
