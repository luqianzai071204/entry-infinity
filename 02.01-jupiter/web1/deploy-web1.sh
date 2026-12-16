#!/usr/bin/env bash
set -euo pipefail
PUB="<srv-dir>"/web-entryinfinity/releases/20261205-knowledge-p3/public
TS=$(date +%Y%m%d-%H%M%S)
cp -a "$PUB/index.html" "$PUB/index.html.bak-$TS"
cp -a "$PUB/app.js" "$PUB/app.js.bak-$TS"
cp -a "$PUB/pdlm/index.html" "$PUB/pdlm/index.html.bak-$TS"
install -o root -g root -m 644 "<home>"/deploy/web1/index.html "$PUB/index.html"
install -o root -g root -m 644 "<home>"/deploy/web1/app.js "$PUB/app.js"
install -o root -g root -m 644 "<home>"/deploy/web1/pdlm-index.html "$PUB/pdlm/index.html"
echo "DEPLOYED $TS"
ls -l "$PUB/index.html" "$PUB/app.js" "$PUB/pdlm/index.html"
