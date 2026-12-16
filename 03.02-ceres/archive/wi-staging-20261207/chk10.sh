for f in index.html services.html status.html operations.html login.html; do
  echo "--- $f"
  grep -o "stylesheet\" href=\"/[^\"]*" <srv-dir>/web-entryinfinity/current/public/$f | sed "s/stylesheet\" href=\"/ /"
done
echo "### login.css tokens"
sed -n "1,75p" <srv-dir>/web-entryinfinity/current/public/login.css