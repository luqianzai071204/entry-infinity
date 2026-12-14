#!/usr/bin/env python3
# -*- coding: utf-8 -*-
import json, urllib.request, urllib.parse, http.cookiejar

BASE='http://127.0.0.1:8098/chat-v2-api'
LOGIN='http://127.0.0.1:8090/api/login'
cj=http.cookiejar.CookieJar()
op=urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
req=urllib.request.Request(LOGIN, data=json.dumps({'username':'owner','password':'<local-password>'}).encode(), headers={'Content-Type':'application/json'})
try:
    r=op.open(req, timeout=15)
    print('LOGIN',r.status,r.read().decode()[:300],flush=True)
except Exception as e:
    print('LOGIN_ERR',e,flush=True)
    try: print(e.read().decode()[:300],flush=True)
    except: pass

for q in ['调取关于阿瓦隆帝国设定的相关内容','阿瓦隆帝国设定','阿瓦隆 群岛王国 红龙血','阿瓦隆 英雄王 多尔多鲁加']:
    print('QUERY',q,flush=True)
    url=BASE+'/v1/archive/search?q='+urllib.parse.quote(q)+'&limit=20'
    try:
        x=op.open(url,timeout=20)
        data=json.loads(x.read().decode())
        for it in data.get('items',[]):
            print(json.dumps({k:it.get(k) for k in ('itemId','item_id','title','score','authority','status','snippet') if k in it},ensure_ascii=False),flush=True)
        if not data.get('items'): print(json.dumps(data,ensure_ascii=False)[:500],flush=True)
    except Exception as e:
        print('ERR',e,flush=True)
        try: print(e.read().decode()[:500],flush=True)
        except: pass
print('DONE',flush=True)
