import shutil, sys
P = '<srv-dir>/web-entryinfinity/releases/20261205-knowledge-p3/server/server.mjs'
s = open(P, encoding='utf-8').read()
if "'/search.js'" in s:
    print('already')
else:
    old = "    ['/wi-console.js', 'wi-console.js'],\n"
    if s.count(old) != 1:
        print('anchor', s.count(old)); sys.exit(1)
    shutil.copy(P, P + '.bak-20261207-searchjs')
    open(P, 'w', encoding='utf-8').write(s.replace(old, old + "    ['/search.js', 'search.js'],\n"))
    print('patched search.js')
