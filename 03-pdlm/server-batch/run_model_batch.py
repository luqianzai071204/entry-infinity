#!/usr/bin/env python3
import os,json,time,subprocess,re,argparse
BASE="<home>/pdlm_batch"; PROMPTS=BASE+"/prompts"; MANIFEST=BASE+"/manifest.json"
BIN="<user-home>/.local/share/doubao_cli/app/current/doubao"
def parse_content(s):
    if not s:return None
    s=s.strip(); s=re.sub(r"^```(?:json)?\s*","",s); s=re.sub(r"\s*```$","",s)
    s=s.replace(',"request_list":null}',']}').replace(', "request_list": null}',']}')
    s=re.sub(r',?\s*"request_list"\s*:\s*null','',s)
    i=s.find('{'); j=s.rfind('}')
    if i<0 or j<=i:return None
    try:return json.loads(s[i:j+1])
    except Exception:return None
def validate(a,item):
    e=[]
    if not isinstance(a,dict):return ["not_object"]
    for k in ("item_id","title","one_sentence","key_points","tags","entities","doc_type","confidence","needs_review","evidence_quotes"):
        if k not in a:e.append("missing:"+k)
    if a.get("item_id")!=item["item_id"]:e.append("item_id_mismatch")
    if not isinstance(a.get("key_points"),list):e.append("kp_type")
    elif not (3<=len(a["key_points"])<=5):e.append("kp_count")
    if not isinstance(a.get("tags"),list) or not (3<=len(a.get("tags",[]))<=8):e.append("tags_count")
    if a.get("confidence") not in ("high","medium","low"):e.append("confidence")
    if not isinstance(a.get("needs_review"),bool):e.append("needs_review")
    if not isinstance(a.get("evidence_quotes"),list) or not (1<=len(a.get("evidence_quotes",[]))<=3):e.append("evidence_count")
    return e
def main():
    ap=argparse.ArgumentParser(); ap.add_argument("--out",required=True); ap.add_argument("--model",required=True); ap.add_argument("--effort",default="high"); ap.add_argument("--ids",required=True); ap.add_argument("--limit",type=int,default=0); a=ap.parse_args()
    os.makedirs(a.out,exist_ok=True)
    items=json.load(open(MANIFEST,encoding="utf-8")); ids=set(json.load(open(a.ids,encoding="utf-8")))
    items=[x for x in items if x["item_id"] in ids]
    res=os.path.join(a.out,"results.jsonl"); done=set()
    if os.path.exists(res):
        for l in open(res,encoding="utf-8"):
            try:done.add(json.loads(l)["item_id"])
            except:pass
    todo=[x for x in items if x["item_id"] not in done]
    if a.limit:todo=todo[:a.limit]
    log=os.path.join(a.out,"run.log")
    def L(s):
        line=time.strftime("%Y-%m-%d %H:%M:%S ")+s; print(line,flush=True); open(log,"a",encoding="utf-8").write(line+"\n")
    L(f"start model={a.model} todo={len(todo)} done={len(done)}")
    ok=bad=0
    for i,it in enumerate(todo,1):
        pp=os.path.join(PROMPTS,it["item_id"]+".txt"); t0=time.time()
        try:
            p=subprocess.run([BIN,"-p","-","--model",a.model,"--effort",a.effort,"--output-format","json","--permission-mode","ask_risky"],
                stdin=open(pp,"rb"),stdout=subprocess.PIPE,stderr=subprocess.PIPE,cwd="<user-home>",timeout=220)
            raw=p.stdout.decode("utf-8","replace"); outer=json.loads(raw) if raw.strip().startswith("{") else {}
            content=(outer.get("result") or {}).get("content","") if isinstance(outer,dict) else ""
            obj=parse_content(content); errs=validate(obj,it) if obj else ["parse_error"]
            rec={"item_id":it["item_id"],"title":it["title"],"item_type":it["item_type"],"model":a.model,"effort":a.effort,
                 "status":"ok" if not errs else "invalid","errors":errs,"elapsed":round(time.time()-t0,1),"analysis":obj,"raw_content":content if not obj else None}
        except subprocess.TimeoutExpired:
            rec={"item_id":it["item_id"],"title":it["title"],"item_type":it["item_type"],"model":a.model,"effort":a.effort,"status":"timeout","errors":["timeout"],"elapsed":round(time.time()-t0,1),"analysis":None}
        except Exception as e:
            rec={"item_id":it["item_id"],"title":it["title"],"item_type":it["item_type"],"model":a.model,"effort":a.effort,"status":"error","errors":[repr(e)],"elapsed":round(time.time()-t0,1),"analysis":None}
        with open(os.path.join(a.out,it["item_id"]+".json"),"w",encoding="utf-8") as f:json.dump(rec,f,ensure_ascii=False,indent=2)
        open(res,"a",encoding="utf-8").write(json.dumps(rec,ensure_ascii=False)+"\n")
        if rec["status"]=="ok":ok+=1;L(f"[{i}/{len(todo)}] {it['item_id']} OK {rec['elapsed']}s")
        else:bad+=1;L(f"[{i}/{len(todo)}] {it['item_id']} {rec['status']} {rec['errors']} {rec['elapsed']}s")
        time.sleep(0.3)
    L(f"done ok={ok} bad={bad}")
if __name__=="__main__":main()
