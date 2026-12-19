#!/bin/bash
set -u
echo '=== SAFE CLEANUP: temp test DBs ==='
for p in /tmp/a.sqlite /tmp/imp.sqlite /tmp/w.sqlite /tmp/w2.sqlite /tmp/big.json /tmp/big41.json /tmp/big9.json /tmp/big.zip; do
  if [ -e "$p" ]; then
    size=$(du -sh "$p" 2>/dev/null | awk '{print $1}')
    echo "removing $p ($size)"
    rm -rf -- "$p"
  fi
done
if [ -d /tmp/restore-test ]; then
  echo 'removing /tmp/restore-test'
  rm -rf -- /tmp/restore-test
fi
echo '=== SAFE CLEANUP: old dist snapshots ==='
for p in "<srv-dir>"/chat-infinity-v2/dist.prev-*; do
  [ -e "$p" ] || continue
  size=$(du -sh "$p" 2>/dev/null | awk '{print $1}')
  echo "removing $p ($size)"
  rm -rf -- "$p"
done
echo '=== SAFE CLEANUP: superseded deploy copies ==='
for p in "<home>"/ci-deploy-1.0.0 "<home>"/ci-deploy-1.4.2; do
  [ -e "$p" ] || continue
  size=$(du -sh "$p" 2>/dev/null | awk '{print $1}')
  echo "removing $p ($size)"
  rm -rf -- "$p"
done
echo '=== RESULT ==='
df -h /
echo '=== remaining temp DBs ==='
ls -lh /tmp/*.sqlite 2>/dev/null || true
