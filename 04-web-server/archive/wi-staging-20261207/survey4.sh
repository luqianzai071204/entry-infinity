set -u
N=/etc/nginx/sites-enabled/entryinfinity.xyz
echo "### tail locations"
awk 'NR>=440 && NR<=720' $N | grep -n "" | grep -i "location\|return 30\|error_page\|proxy_pass\|root \|try_files\|charset\|add_header" | head -80
echo "### main site block"
awk 'NR>=520 && NR<=700 {print NR": "$0}' $N | head -120
