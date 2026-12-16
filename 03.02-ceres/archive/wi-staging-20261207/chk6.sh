echo "### old palette residues"
grep -rn "5B4BFF\|8B7CFF\|5b4bff\|8b7cff\|05070F\|F3F5FA\|05070f\|f3f5fa" <srv-dir>/web-entryinfinity/current/public/*.js <srv-dir>/web-entryinfinity/current/public/*.css <srv-dir>/web-entryinfinity/current/public/*.html <srv-dir>/entryinfinity-theme/*.css 2>/dev/null | head -30
echo "### count"
grep -rl "5B4BFF\|8B7CFF\|05070F\|F3F5FA" <srv-dir>/web-entryinfinity/current/public 2>/dev/null | head -20