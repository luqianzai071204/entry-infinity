#!/usr/bin/env python3
import os,json,re,sqlite3,unicodedata,collections
OUT="<home>/Documents/archives/chatgpt/library/_pending/cli-attachments-20261204"
IDX="<srv-dir>/library/_search/pdlm.sqlite"
NORM=os.path.join(OUT,"normalized"); os.makedirs(NORM,exist_ok=True)
def norm(s):
 s=unicodedata.normalize("NFKC",s or "").lower(); return re.sub(r"[\s\-—_，。、；：！？()（）\[\]【】《》\"'“”‘’·…,.!?;:/\\|]+","",s)
def src(iid):
 c=sqlite3.connect("file:"+IDX+"?mode=ro",uri=True).cursor(); return "\n".join(r[0] for r in c.execute("select text from chunks where item_id=? order by chunk_index",(iid,)))
def pc(s):
 s=(s or "").strip(); s=re.sub(r"^```(?:json)?\s*","",s); s=re.sub(r"\s*```$","",s)
 s=re.sub(r"\]\],\s*tags\":", "],\"tags\":", s)
 i=s.find("{"); j=s.rfind("}")
 if i<0: return None
 try:return json.loads(s[i:j+1])
 except:
  try:
   obj,_=json.JSONDecoder().raw_decode(s[i:]); return obj
  except:return None
def validate(a,it):
 if not isinstance(a,dict):return ["not_object"]
 if a.get("restricted") is True:return [] if a.get("item_id")==it["item_id"] else ["item_id_mismatch"]
 e=[]
 for k in ("item_id","title","one_sentence","key_points","tags","entities","doc_type","confidence","needs_review","evidence_quotes"):
  if k not in a:e.append("missing:"+k)
 if a.get("item_id")!=it["item_id"]:e.append("item_id_mismatch")
 if not a.get("title"): a["title"]=it["title"]
 if not isinstance(a.get("key_points"),list):e.append("kp_type")
 elif len(a["key_points"])<3:e.append("kp_lt3")
 if not isinstance(a.get("tags"),list):e.append("tags_type")
 elif len(a["tags"])<3:e.append("tags_lt3")
 if a.get("confidence") not in ("high","medium","low"):e.append("confidence")
 if not isinstance(a.get("needs_review"),bool):e.append("needs_review")
 if not isinstance(a.get("evidence_quotes"),list) or len(a.get("evidence_quotes",[]))<1:e.append("evidence")
 return e
man={x["item_id"]:x for x in json.load(open("<home>/pdlm_batch/attachments_manifest.json",encoding="utf-8"))}
recs={}
for l in open(OUT+"/results.jsonl",encoding="utf-8",errors="ignore"):
 try:r=json.loads(l); recs[r["item_id"]]=r
 except:pass
c=collections.Counter(); qbad=[]
for iid,it in man.items():
 r=recs.get(iid)
 if not r:c["missing"]+=1;continue
 a=r.get("analysis")
 raw=r.get("raw_content") or ""
 if not a and raw:
  # explicit refusal: do not retry, do not preserve explicit content
  if any(x in raw for x in ("露骨","性内容","不能","无法","不适宜")):
   r["status"]="restricted_skip"; r["analysis"]=None; r["raw_content"]=None
  else:
   a=pc(raw); r["analysis"]=a
 if a and a.get("restricted") is True:
  r["status"]="restricted_skip"; r["analysis"]=None; r["raw_content"]=None
 if a and isinstance(a.get("key_points"),list) and len(a["key_points"])>5:
  a["key_points"]=a["key_points"][:5]; r["status"]="ok_trimmed"; r["errors"]=list(dict.fromkeys(r.get("errors",[])+["trimmed_key_points"]))
 if a and isinstance(a.get("evidence_quotes"),list) and len(a["evidence_quotes"])<1:
  a["evidence_quotes"]=[]; a["needs_review"]=True; a.setdefault("quality_flags",[]).append("no_evidence"); r["status"]="ok_no_evidence"
 if a and isinstance(a.get("evidence_quotes"),list) and len(a["evidence_quotes"])>3:
  a["evidence_quotes"]=a["evidence_quotes"][:3]; r["status"]="ok_trimmed"; r["errors"]=list(dict.fromkeys(r.get("errors",[])+["trimmed_evidence"]))
 if not r.get("analysis") and not raw:
  # empty model output is a provider capacity/rate-limit condition, not a content verdict
  r["status"]="rate_limited"; r["errors"]=["capacity_exceeded_empty"]
 if not r.get("analysis"):
  c[r.get("status","invalid")]+=1
  open(os.path.join(NORM,iid+".json"),"w",encoding="utf-8").write(json.dumps(r,ensure_ascii=False,indent=2)); continue
 errs=validate(r["analysis"],it)
 if errs:
  r["status"]="still_invalid"; r["errors"]=errs; c["still_invalid"]+=1
 else:
  if r.get("status")=="invalid":r["status"]="ok_recovered"
  c[r["status"]]+=1
 sq=norm(src(iid)); bad=[]
 for q in (r["analysis"].get("evidence_quotes") or []):
  if norm(str(q)) not in sq: bad.append(str(q)[:100])
 if bad:
  r["analysis"].setdefault("quality_flags",[]).append("quote_not_exact"); qbad.append({"item_id":iid,"quotes":bad})
 open(os.path.join(NORM,iid+".json"),"w",encoding="utf-8").write(json.dumps(r,ensure_ascii=False,indent=2))
with open(OUT+"/normalized.jsonl","w",encoding="utf-8") as f:
 for iid in sorted(man):
  p=os.path.join(NORM,iid+".json")
  if os.path.exists(p): f.write(json.dumps(json.load(open(p,encoding="utf-8")),ensure_ascii=False)+"\n")
json.dump({"manifest":len(man),"results":len(recs),"status":dict(c),"quote_not_exact":len(qbad),"quote_bad":qbad[:40]},open(OUT+"/summary.json","w",encoding="utf-8"),ensure_ascii=False,indent=2)
print(json.dumps({"manifest":len(man),"results":len(recs),"status":dict(c),"quote_not_exact":len(qbad)},ensure_ascii=False,indent=2))
