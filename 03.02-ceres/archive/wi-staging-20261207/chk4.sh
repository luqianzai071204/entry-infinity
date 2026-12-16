grep -n "var els\|back:\|drawerClose\|drawerBack\|back =\|id=\"back\|back\"" <srv-dir>/web-entryinfinity/current/public/pdlm/index.html | head -20
echo "### els block"
awk "/var els = {/,/};/" <srv-dir>/web-entryinfinity/current/public/pdlm/index.html | head -40