echo "### monitor shim status"
systemctl status entry-monitor-shim.service --no-pager -l 2>&1 | head -20
echo "### monitor shim journal"
journalctl -u entry-monitor-shim.service -n 20 --no-pager 2>&1 | tail -20
echo "### alias"
cat /etc/systemd/system/entry-infinity.service
echo "### enabled core"
for u in dsh-web agent-gate pdlm-gateway calibre-wake.socket entry-monitor-shim; do printf "%-20s %s\n" $u "$(systemctl is-enabled $u 2>&1)"; done
echo "### ports"
ss -ltnp 2>/dev/null | grep -E ":(3000|8090|8091|8093|8094|8095|8100|8110|19998)" 