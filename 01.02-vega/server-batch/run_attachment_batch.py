#!/usr/bin/env python3
import os,json,time,subprocess,re,argparse
BASE="<home>/pdlm_batch"; PROMPTS=BASE+"/attachment-prompts"; MAN=BASE+"/attachments_manifest.json"
OUT="<home>/Documents/archives/chatgpt/library/_pending/cli-attachments-20261204"
BIN="<user-home>/.local/share/doubao_cli/app/current/doubao"; MODEL="person-deepseek-v4-1-flash-261017"; EFFORT="low"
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
 if a.get("restricted") is True:
  if a.get("item_id")!=it["item_id"]:return ["item_id_mismatch"]
  return []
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
def main():
 ap=argparse.ArgumentParser(); ap.add_argument("--limit",type=int,default=0); a=ap.parse_args()
 items=json.load(open(MAN,encoding="utf-8")); res=OUT+"/results.jsonl"; done=set()
 if os.path.exists(res):
  for l in open(res,encoding="utf-8",errors="ignore"):
   try:done.add(json.loads(l)["item_id"])
   except:pass
 todo=[x for x in items if x["item_id"] not in done]
 if a.limit:todo=todo[:a.limit]
 def L(s):
  line=time.strftime("%Y-%m-%d %H:%M:%S ")+s; print(line,flush=True); open(OUT+"/run.log","a",encoding="utf-8").write(line+"\n")
 L(f"start model={MODEL} effort={EFFORT} todo={len(todo)} done={len(done)}")
 ok=bad=restricted=0
 for i,it in enumerate(todo,1):
  pp=os.path.join(PROMPTS,it["item_id"]+".txt"); t=time.time()
  try:
   p=subprocess.run([BIN,"-p","-","--model",MODEL,"--effort",EFFORT,"--output-format","json","--permission-mode","ask_risky"],stdin=open(pp,"rb"),stdout=subprocess.PIPE,stderr=subprocess.PIPE,cwd="<user-home>",timeout=220)
   raw=p.stdout.decode("utf-8","replace"); outer=json.loads(raw) if raw.strip().startswith("{") else {}
   c=(outer.get("result") or {}).get("content","") if isinstance(outer,dict) else ""; obj=pc(c)
   errs=validate(obj,it) if obj else ["parse_error"]
   st="restricted_skip" if obj and obj.get("restricted") is True else ("ok" if not errs else "invalid")
   rec={"item_id":it["item_id"],"title":it["title"],"item_type":"attachment","model":MODEL,"effort":EFFORT,"status":st,"errors":errs,"elapsed":round(time.time()-t,1),"analysis":obj,"raw_content":c if not obj else None}
  except subprocess.TimeoutExpired:
   rec={"item_id":it["item_id"],"title":it["title"],"item_type":"attachment","model":MODEL,"effort":EFFORT,"status":"timeout","errors":["timeout"],"elapsed":round(time.time()-t,1),"analysis":None}
  except Exception as ex:
   rec={"item_id":it["item_id"],"title":it["title"],"item_type":"attachment","model":MODEL,"effort":EFFORT,"status":"error","errors":[repr(ex)],"elapsed":round(time.time()-t,1),"analysis":None}
  open(os.path.join(OUT,it["item_id"]+".json"),"w",encoding="utf-8").write(json.dumps(rec,ensure_ascii=False,indent=2))
  open(res,"a",encoding="utf-8").write(json.dumps(rec,ensure_ascii=False)+"\n")
  if st=="ok":ok+=1; L(f"[{i}/{len(todo)}] {it['item_id']} OK {rec['elapsed']}s")
  elif st=="restricted_skip":restricted+=1; L(f"[{i}/{len(todo)}] {it['item_id']} RESTRICTED {rec['elapsed']}s")
  else:bad+=1; L(f"[{i}/{len(todo)}] {it['item_id']} {st} {errs} {rec['elapsed']}s")
  time.sleep(0.3)
 L(f"done ok={ok} restricted={restricted} bad={bad}")
if __name__=="__main__":main()
