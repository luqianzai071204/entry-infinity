set -e
ln -sfn <srv-dir>/web-entryinfinity/releases/20261205-knowledge-p3 <srv-dir>/web-entryinfinity/current
ls -l <srv-dir>/web-entryinfinity/current
mkdir -p /var/www/ei-edge
printf "User-agent: *\nDisallow: /\n" > /var/www/ei-edge/robots.txt
chmod 644 /var/www/ei-edge/robots.txt
cat /var/www/ei-edge/robots.txt
ls -l <srv-dir>/web-entryinfinity/current/public/fonts/MiSansVF.woff2