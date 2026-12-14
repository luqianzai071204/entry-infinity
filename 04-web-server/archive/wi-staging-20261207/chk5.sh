P=<srv-dir>/web-entryinfinity/current/public/pdlm/index.html
echo "### defined keys"
python3 - <<"PY"
import re
s=open('<srv-dir>/web-entryinfinity/current/public/pdlm/index.html',encoding='utf-8').read()
blk=re.search(r'var els = \{(.*?)\};', s, re.S).group(1)
keys=set(re.findall(r'([A-Za-z0-9_]+):', blk))
used=set(re.findall(r'els\.([A-Za-z0-9_]+)', s))
print('defined:', sorted(keys))
print('missing:', sorted(used-keys))
print('unused:', sorted(keys-used))
PY
echo "### dsh modlens"
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:3000/modlens/config
echo "### dsh root modlens variants"
for u in /modlens/config /modlens/api/config /api/modlens/config; do printf "%s " $u; curl -s -o /dev/null -w "%{http_code}\n" "http://127.0.0.1:3000$u"; done