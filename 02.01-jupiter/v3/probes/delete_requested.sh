#!/bin/bash
set -u
echo '=== KEEP 173M BACKUP; DELETE ALL OTHER CHAT-INFINITY BACKUPS ==='
cd /var/backups/chat-infinity || exit 1
for entry in *; do
  case "$entry" in
    memory-pre-v3-20261203-163446.sqlite|memory-pre-v3-20261203-163446.sqlite.json|memory-pre-v3-20261203-163446.sqlite.stdout.json)
      echo "keeping $entry"
      ;;
    *)
      echo "removing $entry"
      rm -rf -- "$entry"
      ;;
  esac
done
echo '=== DELETE chatgpt.rar ==='
if [ -f "<home>"/uploads/2026-12-01/chatgpt.rar ]; then
  rm -f -- "<home>"/uploads/2026-12-01/chatgpt.rar
  echo 'removed chatgpt.rar'
fi
echo '=== DELETE 345M test copies ==='
if [ -d "<home>"/chat-v3/test ]; then
  rm -rf -- "<home>"/chat-v3/test
  echo 'removed "<home>"/chat-v3/test'
fi
echo '=== DELETE Russian TTS ==='
systemctl disable --now ei-tts.service 2>/dev/null || true
rm -rf -- "<srv-dir>"/ei-tts /var/cache/ei-tts
rm -f -- /etc/systemd/system/ei-tts.service
rm -rf -- /etc/systemd/system/ei-tts.service.d
rm -f -- /etc/systemd/system/multi-user.target.wants/ei-tts.service
systemctl daemon-reload
echo '=== RESULT ==='
du -sh /var/backups/chat-infinity 2>/dev/null || true
ls -lh /var/backups/chat-infinity 2>/dev/null || true
df -h /
