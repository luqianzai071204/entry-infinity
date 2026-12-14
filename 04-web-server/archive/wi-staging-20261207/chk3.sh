sed -n "495,525p" <srv-dir>/web-entryinfinity/current/public/pdlm/index.html | nl -ba -v495
echo "### entry-ui include?"
grep -n "entry-ui\|fontBtn\|topbar" <srv-dir>/web-entryinfinity/current/public/pdlm/index.html | head -12
echo "### modlens"
grep -rn "modlens" /etc/nginx/sites-enabled/entryinfinity.xyz <srv-dir>/web-entryinfinity/current/server/*.mjs 2>/dev/null | head