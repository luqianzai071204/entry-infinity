N=/etc/nginx/sites-enabled/entryinfinity.xyz
echo "### charset lines"
grep -n "charset" $N
echo "### update.json"
curl -sk https://entryinfinity.xyz/api/app/update.json | head -20
echo "### map blocks"
grep -n "ei_dsh_cache\|map " $N | head -20
echo "### server start"
sed -n "20,45p" $N
echo "### unit fragment"
systemctl show -p FragmentPath entry-infinity.service web-entryinfinity.service