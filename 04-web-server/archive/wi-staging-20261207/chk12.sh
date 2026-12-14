echo "### ei-type head"
sed -n "1,45p" <srv-dir>/entryinfinity-theme/ei-type.css
echo "### login font/radius"
grep -n "font-family\|border-radius" <srv-dir>/web-entryinfinity/current/public/login.css | head -20