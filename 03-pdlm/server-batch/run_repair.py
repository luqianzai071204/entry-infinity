#!/usr/bin/env python3
import os,json,time,subprocess,re
BASE="<home>/pdlm_batch"; OUT="<home>/Documents/archives/chatgpt/library/_pending/cli-analysis-20261204/repair"
BIN="<user-home>/.local/share/doubao_cli/app/current/doubao"; MODEL="person-deepseek-v4-1-flash-261017"
ids=json.load(open(BASE+"/repair_ids.json",encoding="utf-8")); manifest={x["item_id"]:x for x in json.load(open(BASE+"/manifest.json",encoding="utf-8"))}
def pc(s):
 s=(s or "").strip(); s=re.sub(r"^```(?:json)?\s*","",s); s=re.sub(r"\s*```$","",s); s=s.replace(',"request_list":null}',']}').replace(', "request_list": null}',']}')
 s=re.sub(r',?\s*"request_list"\s*:\s*null','',s); i=s.find('{'); j=s.rfind('}'); 
 return json.loads(s[i:j+1]) if i>=0 and j>i else None
def val(a,it):
 e=[]
 for k in ("item_id","title","one_sentence","key_points","tags","entities","doc_type","confidence","needs_review","evidence_quotes"):
  if k not in a:e.append("missing:"+k)
 if a.get("item_id")!=it["item_id"]:e.append("item_id_mismatch")
 if not isinstance(a.get("key_points"),list) or not (3<=len(a.get("key_points",[]))<=5):e.append("kp")
 if not isinstance(a.get("tags"),list) or not (3<=len(a.get("tags",[]))<=8):e.append("tags")
 if a.get("confidence") not in ("high","medium","low"):e.append("confidence")
 if not isinstance(a.get("needs_review"),bool):e.append("review")
 if not isinstance(a.get("evidence_quotes"),list) or not (1<=len(a.get("evidence_quotes",[]))<=3):e.append("evidence")
 return e
L=open(OUT+"/run.log","a",encoding="utf-8")
for i,iid in enumerate(ids,1):
 it=manifest[iid]; pp=BASE+"/repair-prompts/"+iid+".txt"; t=time.time()
 try:
  p=subprocess.run([BIN,"-p","-","--model",MODEL,"--effort","high","--output-format","json","--permission-mode","ask_risky"],stdin=open(pp,"rb"),stdout=subprocess.PIPE,stderr=subprocess.PIPE,cwd="<user-home>",timeout=220)
  raw=p.stdout.decode("utf-8","replace"); outer=json.loads(raw) if raw.strip().startswith("{") else {}; c=(outer.get("result") or {}).get("content","") if isinstance(outer,dict) else ""
  a=pc(c); e=val(a,it) if a else ["parse_error"]
  rec={"item_id":iid,"title":it["title"],"item_type":it["item_type"],"model":MODEL,"effort":"high","status":"ok" if not e else "invalid","errors":e,"elapsed":round(time.time()-t,1),"analysis":a,"raw_content":c if not a else None}
 except Exception as ex:
  rec={"item_id":iid,"title":it["title"],"item_type":it["item_type"],"model":MODEL,"effort":"high","status":"error","errors":[repr(ex)],"elapsed":round(time.time()-t,1),"analysis":None}
 open(OUT+"/"+iid+".json","w",encoding="utf-8").write(json.dumps(rec,ensure_ascii=False,indent=2)); open(OUT+"/results.jsonl","a",encoding="utf-8").write(json.dumps(rec,ensure_ascii=False)+"\n")
 line=f"{time.strftime('%Y-%m-%d %H:%M:%S')} [{i}/{len(ids)}] {iid} {rec['status']} {rec['errors']} {rec['elapsed']}s"; print(line); L.write(line+"\n")
