grep -n -A5 "ei-palette" /etc/nginx/sites-enabled/entryinfinity.xyz
ls -l <srv-dir>/entryinfinity-theme/ei-palette.css
curl -sk -D - -o /dev/null https://entryinfinity.xyz/ei-palette.css | head -5