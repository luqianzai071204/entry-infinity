set -u
P=<srv-dir>/web-entryinfinity/releases/20261205-knowledge-p3/public
echo "### file encodings"
file -i $P/*.html $P/*.js $P/*.css 2>/dev/null | sed "s|^$P/||" | head -40
echo "### BOM check"
for f in $P/*.html $P/*.css $P/*.js; do b=$(head -c 3 "$f" | od -An -tx1 | tr -d " \n"); case "$b" in efbbbf*) echo "BOM $f";; esac; done
echo "### replacement chars"
grep -rl $'\xef\xbf\xbd' $P/*.html $P/*.css $P/*.js 2>/dev/null | sed "s|^$P/||" | head -20
echo "### live headers"
for u in / /login /healthz /robots.txt /dsh /harness/ /pdlm/ /calibre/ /services /index.html; do
  printf "%-14s " "$u"
  curl -sk -o /dev/null -D - "https://entryinfinity.xyz$u" -H "Accept: text/html" | awk 'BEGIN{IGNORECASE=1} /^HTTP\//{s=$2} /^content-type/{ct=$2} /^location/{l=$2} END{printf "%s | %s | %s\n", s, ct, l}'
done
