python3 - <<"PY"
p='<srv-dir>/web-entryinfinity/current/public/entry-ui.css'
s=open(p,encoding='utf-8').read()
old='--entry-font: "Entry Harmony", "HarmonyOS Sans SC", sans-serif;'
new='--entry-font: "MiSans", "PingFang SC", "Noto Sans SC", -apple-system, "Segoe UI", sans-serif;'
assert old in s
s=s.replace(old,new,1)
old2='html[data-entry-ui] :is(body,button,input,select,textarea,kbd) { font-family:var(--entry-font)!important }'
new2=old2+'\nhtml[data-entry-ui][data-font="system"] :is(body,button,input,select,textarea,kbd) { font-family:-apple-system,"Segoe UI","PingFang SC","Noto Sans SC",sans-serif!important }'
assert old2 in s
s=s.replace(old2,new2,1)
s=s.replace('--entry-ui-selected: #ECE9FF;','--entry-ui-selected: #E4EF00;',1)
s=s.replace('--entry-ui-selected: var(--accent-soft, #1B1740);','--entry-ui-selected: var(--signal, #3E9BD6);',1)
open(p,'w',encoding='utf-8').write(s)
print('entry-ui font unified')
PY