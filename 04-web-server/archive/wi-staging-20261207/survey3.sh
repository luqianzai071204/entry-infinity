set -u
N=/etc/nginx/sites-enabled/entryinfinity.xyz
echo "### locations"
grep -n "location\|server_name\|listen \|return 30\|error_page\|proxy_pass\|auth_request\|sub_filter\|root " $N | head -120
echo "### dropins list detail"
grep -H "WorkingDirectory\|ExecStart" /etc/systemd/system/web-entryinfinity.service.d/*.conf
