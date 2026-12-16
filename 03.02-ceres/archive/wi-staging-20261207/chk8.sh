P=<srv-dir>/web-entryinfinity/current/public/wi-skin.css
echo "### canonical hexes in wi-skin"
grep -n "F3EFE4\|E4EF00\|070A0D\|F2F5F7\|0B0B0B\|F3F5FA\|5B4BFF" $P | head -20
echo "### token blocks count"
grep -n ":root" $P | head
echo "### signal usage"
grep -n "--signal" $P | head -10
echo "### theme switch source"
sed -n "40,110p" $P