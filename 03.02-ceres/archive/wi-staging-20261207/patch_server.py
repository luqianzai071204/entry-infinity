import shutil, sys
P = '<srv-dir>/web-entryinfinity/releases/20261205-knowledge-p3/server/server.mjs'
s = open(P, encoding='utf-8').read()
if '/wi-skin.css' in s:
    print('already patched')
else:
    old = "    ['/app.css', 'app.css'],\n"
    new = old + "    ['/wi-skin.css', 'wi-skin.css'],\n    ['/wi-console.js', 'wi-console.js'],\n"
    if s.count(old) != 1:
        print('anchor count', s.count(old)); sys.exit(1)
    shutil.copy(P, P + '.bak-20261207-wiskin')
    open(P, 'w', encoding='utf-8').write(s.replace(old, new))
    print('patched')
