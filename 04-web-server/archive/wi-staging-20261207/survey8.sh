echo "### all EI units"
systemctl list-units --type=service --all --no-pager --no-legend | grep -iE "entry|harness|calibre|chatapp|share|pdlm|dsh|gate" | awk "{print \$1, \$3, \$4}"
echo "### enabled state"
for u in web-entryinfinity share-entryinfinity entry-infinity pdlm-api calibre-web chatapp-api dsh-gate; do
  printf "%-24s %s\n" "$u" "$(systemctl is-enabled $u 2>&1)"
done
echo "### theme dir"
ls -l <srv-dir>/entryinfinity-theme/
echo "### unit files"
ls -1 /etc/systemd/system/ | grep -iE "entry|harness|calibre|chatapp|share|pdlm"