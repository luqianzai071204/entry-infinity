#!/usr/bin/env python3
import os,json,time,subprocess,re,unicodedata
BASE="<home>/pdlm_batch"; PROMPTS=BASE+"/attachment-prompts"
MAN=BASE+"/attachments_manifest.json"
OUT="<home>/Documents/archives/chatgpt/library/_pending/cli-attachments-20261204/retry"
BIN="<user-home>/.local/share/doubao_cli/app/current/doubao"; MODEL="person-deepseek-v4-1-flash-261017"; EFFORT="medium"
os.makedirs(OUT,exist_ok=True)
def pc(s):
 s=(s or "").strip(); s=re.sub(r"^```(?:json)?\s*","",s); s=re.sub(r"\s*```$","",s)
 s=s.replace(',"request_list":null}',']}').replace(', "request_list": null}',']}')
 s=re.sub(r',?\s*"request_list"\s*:\s*null','',s)
 i=s.find('{'); j=s.rfind('}')
 if i<0 or j<=i:return None
 try:return json.loads(s[i:j+1])
 except Exception:return None
def validate(a,it):
 if not isinstance(a,dict):return ["not_object"]
 if a.get("restricted") is True:return [] if a.get("item_id")==it["item_id"] else ["item_id_mismatch"]
 e=[]
 for k in ("item_id","title","one_sentence","key_points","tags","entities","doc_type","confidence","needs_review","evidence_quotes"):
  if k not in a:e.append("missing:"+k)
 if a.get("item_id")!=it["item_id"]:e.append("item_id_mismatch")
 if not isinstance(a.get("key_points"),list) or not (3<=len(a.get("key_points",[]))<=5):e.append("kp")
 if not isinstance(a.get("tags"),list) or not (3<=len(a.get("tags",[]))<=8):e.append("tags")
 if a.get("confidence") not in ("high","medium","low"):e.append("confidence")
 if not isinstance(a.get("needs_review"),bool):e.append("needs_review")
 if not isinstance(a.get("evidence_quotes"),list) or not (1<=len(a.get("evidence_quotes",[]))<=3):e.append("evidence")
 return e
man={x["item_id"]:x for x in json.load(open(MAN,encoding="utf-8"))}
done=set()
rp=OUT+"/retry-results.jsonl"
if os.path.exists(rp):
 for l in open(rp,encoding="utf-8",errors="ignore"):
  try:done.add(json.loads(l)["item_id"])
  except:pass
keep = {"rate_limited","invalid","still_invalid"}
normp="<home>/Documents/archives/chatgpt/library/_pending/cli-attachments-20261204/normalized.jsonl"
ids=[]
for l in open(normp,encoding="utf-8"):
 try:r=json.loads(l)
 except:continue
 if r.get("status") in keep:ids.append(r["item_id"])
ids=[i for i in ids if i not in done]
ids.sort()
def L(s):
 line=time.strftime("%Y-%m-%d %H:%M:%S ")+s; print(line,flush=True); open(OUT+"/retry.log","a",encoding="utf-8").write(line+"\n")
L(f"start model={MODEL} effort={EFFORT} todo={len(ids)}")
for i,iid in enumerate(ids,1):
 it=man[iid]; pp=os.path.join(PROMPTS,iid+".txt"); t=time.time()
 rec=None
 for attempt in range(1,4):
  try:
   p=subprocess.run([BIN,"-p","-","--model",MODEL,"--effort",EFFORT,"--output-format","json","--permission-mode","ask_risky"],stdin=open(pp,"rb"),stdout=subprocess.PIPE,stderr=subprocess.PIPE,cwd="<user-home>",timeout=220)
   raw=p.stdout.decode("utf-8","replace")
   outer=json.loads(raw) if raw.strip().startswith("{") else {}
   if isinstance(outer,dict) and outer.get("is_error"):
    errs=str(outer.get("error") or outer.get("errors") or "")
    if "capacity_exceeded" in errs or "Too many requests" in errs:
     L(f"[{i}/{len(ids)}] {iid} CAPACITY attempt={attempt}; sleep 60")
     time.sleep(60); continue
    rec={"item_id":iid,"title":it["title"],"item_type":"attachment","model":MODEL,"effort":EFFORT,"status":"error","errors":[errs[:300]],"elapsed":round(time.time()-t,1),"analysis":None,"raw_content":None}
    break
   c=(outer.get("result") or {}).get("content","") if isinstance(outer,dict) else ""
   a=pc(c); e=validate(a,it) if a else ["parse_error"]
   st="restricted_skip" if a and a.get("restricted") is True else ("ok" if not e else "invalid")
   rec={"item_id":iid,"title":it["title"],"item_type":"attachment","model":MODEL,"effort":EFFORT,"status":st,"errors":e,"elapsed":round(time.time()-t,1),"analysis":a,"raw_content":c if not a else None}
   break
  except subprocess.TimeoutExpired:
   rec={"item_id":iid,"title":it["title"],"item_type":"attachment","model":MODEL,"effort":EFFORT,"status":"timeout","errors":["timeout"],"elapsed":round(time.time()-t,1),"analysis":None,"raw_content":None}; break
  except Exception as ex:
   rec={"item_id":iid,"title":it["title"],"item_type":"attachment","model":MODEL,"effort":EFFORT,"status":"error","errors":[repr(ex)[:300]],"elapsed":round(time.time()-t,1),"analysis":None,"raw_content":None}; break
 if rec is None:
  rec={"item_id":iid,"title":it["title"],"item_type":"attachment","model":MODEL,"effort":EFFORT,"status":"rate_limited","errors":["capacity_exceeded"],"elapsed":round(time.time()-t,1),"analysis":None,"raw_content":None}
 open(os.path.join(OUT,iid+".json"),"w",encoding="utf-8").write(json.dumps(rec,ensure_ascii=False,indent=2))
 open(rp,"a",encoding="utf-8").write(json.dumps(rec,ensure_ascii=False)+"\n")
 L(f"[{i}/{len(ids)}] {iid} {rec['status']} {rec['errors']} {rec['elapsed']}s")
 time.sleep(0.3)
L("done")
