for f in status.html services.html operations.html login.html; do echo "--- $f"; head -2 <srv-dir>/web-entryinfinity/current/public/$f; done
echo "### status font rule"
grep -n "font-family" <srv-dir>/web-entryinfinity/current/public/status.css | head -5