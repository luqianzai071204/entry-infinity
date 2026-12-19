#!/usr/bin/env bash
set -euo pipefail

SRC="<home>"/chat-infinity-v2
DST="<srv-dir>"/chat-infinity-v2
DATA="<data-dir>"
STAMP=$(date +%Y%m%d-%H%M%S)

if ! id -u ei-web >/dev/null 2>&1; then
  echo "ei-web user not found" >&2
  exit 1
fi

install -d -m 0755 "$DST"
rm -rf "$DST/dist" "$DST/server"
cp -a "$SRC/dist" "$SRC/server" "$SRC/package.json" "$SRC/package-lock.json" "$SRC/node_modules" "$DST/"
chown -R root:root "$DST"
chmod -R a+rX "$DST"

install -d -m 0750 -o ei-web -g ei-web "$DATA" "$DATA/files"

TOKEN=$(sed -n 's/^Environment=EI_CLI_TOKEN=//p' /etc/systemd/system/ei-cli-bridge.service | head -1)
if [ -z "$TOKEN" ]; then
  echo "ei-cli-bridge token not found" >&2
  exit 1
fi
sed "s|__CLI_TOKEN__|$TOKEN|" "$SRC/deploy/chat-infinity-v2.service" > /etc/systemd/system/chat-infinity-v2.service
chmod 0644 /etc/systemd/system/chat-infinity-v2.service

cp -a "<srv-dir>"/ei-chat/ei-cli-bridge.mjs "<srv-dir>/ei-chat/ei-cli-bridge.mjs.bak-$STAMP"
install -m 0644 "$SRC/server/ei-cli-bridge.mjs" "<srv-dir>"/ei-chat/ei-cli-bridge.mjs

cp -a /etc/nginx/sites-enabled/entryinfinity.xyz "/etc/nginx/sites-enabled/entryinfinity.xyz.bak-chatinfinity-v2-$STAMP"
python3 - "$SRC/deploy/nginx-chat-infinity-v2.block" <<'PY'
import sys
p = '/etc/nginx/sites-enabled/entryinfinity.xyz'
block = open(sys.argv[1], encoding='utf-8').read().rstrip('\n') + '\n\n'
text = open(p, encoding='utf-8').read()
if 'location ^~ /chat/next/' in text:
    print('nginx block already present')
else:
    marker = '    # Chat Infinity v0.1: separate DeepSeek chat app.'
    if marker not in text:
        raise SystemExit('nginx marker not found')
    text = text.replace(marker, block + marker, 1)
    open(p, 'w', encoding='utf-8').write(text)
    print('nginx block inserted')
PY

nginx -t
systemctl daemon-reload
systemctl enable chat-infinity-v2 >/dev/null 2>&1 || true
systemctl restart chat-infinity-v2
systemctl restart ei-cli-bridge
nginx -s reload

sleep 2
systemctl is-active chat-infinity-v2
systemctl is-active ei-cli-bridge
for _ in $(seq 1 15); do
  if curl -fsS http://127.0.0.1:8098/health; then
    echo
    exit 0
  fi
  sleep 1
done
echo "chat-infinity-v2 health check failed" >&2
journalctl -u chat-infinity-v2 --no-pager -n 30 >&2
exit 1
