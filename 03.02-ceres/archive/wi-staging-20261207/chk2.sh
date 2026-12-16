echo "### entry-infinity alias view"
systemctl show -p WorkingDirectory -p FragmentPath -p Id entry-infinity.service
echo "### file vs alias"
ls -l /etc/systemd/system/entry-infinity.service
echo "### both active?"
systemctl is-active entry-infinity.service web-entryinfinity.service