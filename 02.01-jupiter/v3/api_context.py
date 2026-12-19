#!/usr/bin/env python3
# -*- coding: utf-8 -*-
import json, urllib.request, urllib.parse, http.cookiejar
BASE='http://127.0.0.1:8098/chat-v2-api'
LOGIN='http://127.0.0.1:8090/api/login'
cj=http.cookiejar.CookieJar(); op=urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
req=urllib.request.Request(LOGIN,data=json.dumps({'username':'owner','password':'<local-password>'}).encode(),headers={'Content-Type':'application/json'})
op.open(req,timeout=15).read()
q='调取关于阿瓦隆帝国设定的相关内容'
url=BASE+'/v1/memory/context?q='+urllib.parse.quote(q)
data=json.loads(op.open(url,timeout=30).read().decode())
print(json.dumps({k:data.get(k) for k in ('intent','chars','truncated','archiveIntent','items','archiveItems','text')},ensure_ascii=False,indent=2))
