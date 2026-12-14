#!/usr/bin/env bash
set -euo pipefail
umask 077

# Rotate the PDLM gateway token atomically for <user>, dsh, and the Nginx proxy.
NEW_TOKEN="$(python3 - <<'PY'
import secrets
print(secrets.token_urlsafe(32))
PY
)"

write_token() {
  local path="$1" owner="$2" group="$3" mode="$4"
  local tmp="${path}.new.$$"
  printf '%s\n' "$NEW_TOKEN" > "$tmp"
  chown "$owner:$group" "$tmp"
  chmod "$mode" "$tmp"
  mv -f "$tmp" "$path"
}

write_token <home>/.pdlm/gateway.token <user> archive 600
write_token <data-dir>/.pdlm/gateway.token dsh dsh 600
write_token /etc/pdlm/page.token root root 600

SNIPPET=/etc/nginx/snippets/pdlm-auth.conf
TMP="${SNIPPET}.new.$$"
printf 'proxy_set_header Authorization "Bearer %s";\n' "$NEW_TOKEN" > "$TMP"
chown root:root "$TMP"
chmod 600 "$TMP"
mv -f "$TMP" "$SNIPPET"

nginx -t >/dev/null
systemctl reload nginx

# Fail the unit if the rotated token cannot read the local gateway.
curl -fsS -H "Authorization: Bearer $NEW_TOKEN" http://127.0.0.1:8100/health >/dev/null

mkdir -p /var/log/pdlm
printf '%s rotated pdlm gateway token; nginx reloaded\n' "$(date -Iseconds)" >> /var/log/pdlm/token-rotate.log
chmod 640 /var/log/pdlm/token-rotate.log
echo "pdlm token rotated"
