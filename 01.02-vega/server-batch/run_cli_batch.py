#!/usr/bin/env python3
import os, json, sys, time, subprocess, re, argparse
BASE="<home>/pdlm_batch"
PROMPTS=BASE+"/prompts"
MANIFEST=BASE+"/manifest.json"
OUT="<home>/Documents/archives/chatgpt/library/_pending/cli-analysis-20261204"
BIN="<user-home>/.local/share/doubao_cli/app/current/doubao"
MODEL="person-deepseek-v4-1-flash-261017"
EFFORT="high"
RESULTS=os.path.join(OUT,"results.jsonl")
FAILURES=os.path.join(OUT,"failures.jsonl")
LOG=os.path.join(OUT,"run.log")

def log(msg):
    line=f"{time.strftime('%Y-%m-%d %H:%M:%S')} {msg}"
    print(line, flush=True)
    with open(LOG,"a",encoding="utf-8") as f: f.write(line+"\n")

def load_done():
    done=set()
    if os.path.exists(RESULTS):
        for line in open(RESULTS,encoding="utf-8",errors="ignore"):
            try: done.add(json.loads(line)["item_id"])
            except Exception: pass
    return done

def parse_content(s):
    if not s: return None
    s=s.strip()
    s=re.sub(r"^```(?:json)?\s*","",s)
    s=re.sub(r"\s*```$","",s)
    try: return json.loads(s)
    except Exception:
        i=s.find("{"); j=s.rfind("}")
        if i>=0 and j>i:
            try: return json.loads(s[i:j+1])
            except Exception: return None
    return None

def validate(obj,item):
    errs=[]
    if not isinstance(obj,dict): return ["not_object"]
    for k in ("item_id","title","one_sentence","key_points","tags","entities","doc_type","confidence","needs_review","evidence_quotes"):
        if k not in obj: errs.append("missing:"+k)
    if obj.get("item_id")!=item["item_id"]: errs.append("item_id_mismatch")
    if not isinstance(obj.get("key_points"),list) or not (3<=len(obj.get("key_points",[]))<=5): errs.append("key_points_count")
    if not isinstance(obj.get("tags"),list) or not (3<=len(obj.get("tags",[]))<=8): errs.append("tags_count")
    if obj.get("confidence") not in ("high","medium","low"): errs.append("confidence")
    if not isinstance(obj.get("needs_review"),bool): errs.append("needs_review")
    if not isinstance(obj.get("evidence_quotes"),list) or not (1<=len(obj.get("evidence_quotes",[]))<=3): errs.append("evidence_count")
    return errs

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument("--limit",type=int,default=0)
    ap.add_argument("--ids",default="")
    args=ap.parse_args()
    items=json.load(open(MANIFEST,encoding="utf-8"))
    if args.ids:
        ids=set(x.strip() for x in args.ids.split(",") if x.strip())
        items=[x for x in items if x["item_id"] in ids]
    done=load_done()
    todo=[x for x in items if x["item_id"] not in done]
    if args.limit: todo=todo[:args.limit]
    log(f"start model={MODEL} effort={EFFORT} todo={len(todo)} done={len(done)}")
    ok=0; bad=0
    for i,item in enumerate(todo,1):
        item_id=item["item_id"]; prompt_path=os.path.join(PROMPTS,item_id+".txt")
        if not os.path.exists(prompt_path):
            log(f"[{i}/{len(todo)}] {item_id} SKIP missing prompt"); continue
        t0=time.time()
        try:
            p=subprocess.run([BIN,"-p","-","--model",MODEL,"--effort",EFFORT,"--output-format","json","--permission-mode","ask_risky"],
                stdin=open(prompt_path,"rb"), stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                cwd="<user-home>", timeout=200)
            raw=p.stdout.decode("utf-8","replace")
            err=p.stderr.decode("utf-8","replace")[-1500:]
            outer=json.loads(raw) if raw.strip().startswith("{") else None
            content=(outer or {}).get("result",{}).get("content","") if isinstance(outer,dict) else ""
            obj=parse_content(content)
            errors=validate(obj,item) if obj is not None else ["parse_error"]
            rec={"item_id":item_id,"title":item["title"],"item_type":item["item_type"],"model":MODEL,"effort":EFFORT,
                 "status":"ok" if not errors else "invalid","errors":errors,"elapsed":round(time.time()-t0,1),
                 "analysis":obj,"raw_content":content if obj is None else None}
        except subprocess.TimeoutExpired:
            rec={"item_id":item_id,"title":item["title"],"item_type":item["item_type"],"model":MODEL,"effort":EFFORT,
                 "status":"timeout","errors":["timeout"],"elapsed":round(time.time()-t0,1),"analysis":None}
        except Exception as e:
            rec={"item_id":item_id,"title":item["title"],"item_type":item["item_type"],"model":MODEL,"effort":EFFORT,
                 "status":"error","errors":[repr(e)],"elapsed":round(time.time()-t0,1),"analysis":None}
        with open(os.path.join(OUT,item_id+".json"),"w",encoding="utf-8") as f: json.dump(rec,f,ensure_ascii=False,indent=2)
        with open(RESULTS,"a",encoding="utf-8") as f: f.write(json.dumps(rec,ensure_ascii=False)+"\n")
        if rec["status"]=="ok":
            ok+=1; log(f"[{i}/{len(todo)}] {item_id} OK {rec['elapsed']}s")
        else:
            bad+=1
            with open(FAILURES,"a",encoding="utf-8") as f: f.write(json.dumps(rec,ensure_ascii=False)+"\n")
            log(f"[{i}/{len(todo)}] {item_id} {rec['status']} {rec['errors']} {rec['elapsed']}s")
        time.sleep(0.3)
    log(f"done ok={ok} bad={bad}")
if __name__=="__main__": main()
