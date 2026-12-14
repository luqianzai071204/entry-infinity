#!/bin/bash
set -u
DROPIN=/etc/systemd/system/dsh-web.service.d/99-memory-cap.conf
cat > "$DROPIN" <<'EOF'
[Service]
MemoryHigh=600M
MemoryMax=800M
MemorySwapMax=512M
EOF
systemctl daemon-reload
echo '=== enabling/starting dsh-web ==='
systemctl enable dsh-web.service 2>&1 || true
systemctl start --no-block dsh-web.service 2>&1 || true
for i in $(seq 1 15); do
  sleep 3
  active=$(systemctl is-active dsh-web.service 2>/dev/null || true)
  mem=$(systemctl show -p MemoryCurrent --value dsh-web.service 2>/dev/null || true)
  used=$(free -m | awk '/Mem:/{print $3}')
  avail=$(free -m | awk '/Mem:/{print $7}')
  echo "check $i active=$active memCurrent=$mem used=${used}M avail=${avail}M"
  if [ "$active" = "failed" ]; then break; fi
  if [ "$active" = "active" ] && [ "$i" -ge 4 ]; then break; fi
done
echo '=== status ==='
systemctl status dsh-web.service --no-pager -l 2>&1 | head -45 || true
echo '=== port ==='
ss -ltnp 2>/dev/null | grep -E '3000|8093' || true
echo '=== health ==='
curl -sS -o /dev/null -w 'http=%{http_code}\n' --max-time 5 http://127.0.0.1:3000/ 2>&1 || true
echo '=== memory ==='
free -h
echo '=== logs ==='
journalctl -u dsh-web.service -n 50 --no-pager 2>&1 | tail -50 || true
