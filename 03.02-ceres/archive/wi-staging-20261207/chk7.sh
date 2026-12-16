echo "### login.html head"
sed -n "1,30p" <srv-dir>/web-entryinfinity/current/public/login.html
echo "### index.html css order"
grep -n "stylesheet\|entry-ui" <srv-dir>/web-entryinfinity/current/public/index.html | head -12
echo "### wi-skin head overrides"
sed -n "1,40p" <srv-dir>/web-entryinfinity/current/public/wi-skin.css