#!/bin/bash
set -u
echo '=== stopping DSH wake/queue triggers ==='
systemctl stop dsh-boot.socket dsh-request-queue.path dsh-request-queue.timer 2>/dev/null || true
# 清理之前手工启动、已 defunct 的重复 bridge 父进程
if [ -d /proc/3934590 ]; then
  echo 'killing stale bridge parent 3934590'
  kill 3934590 2>/dev/null || true
fi
sleep 1
echo '=== DSH states ==='
for u in dsh-web.service dsh-browser-bridge.service dsh-capability-broker.service dsh-boot.socket dsh-request-queue.path dsh-request-queue.timer; do
  printf '%s: ' "$u"
  systemctl is-active "$u" 2>/dev/null || true
done
echo '=== CLI bridge / stale ==='
ps -eo pid,ppid,user,%mem,rss,etime,cmd | grep -Ei 'dsh|ei-cli-bridge|doubao' | grep -v grep || true
echo '=== memory ==='
free -h
