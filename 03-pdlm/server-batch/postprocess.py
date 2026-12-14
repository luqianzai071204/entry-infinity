#!/usr/bin/env python3
import os, json, re, sqlite3, collections, unicodedata
OUT="<home>/Documents/archives/chatgpt/library/_pending/cli-analysis-20261204"
IDX="<srv-dir>/library/_search/pdlm.sqlite"
NORM=os.path.join(OUT,"normalized")
os.makedirs(NORM,exist_ok=True)

def norm(s):
    s=unicodedata.normalize("NFKC",s or "").lower()
    s=re.sub(r"[\s\-—_，。、；：！？()（）\[\]【】《》\"'“”‘’·…,.!?;:/\\|]+","",s)
    return s

def source_text(item_id):
    c=sqlite3.connect("file:"+IDX+"?mode=ro", uri=True).cursor()
    rows=[r[0] for r in c.execute("select text from chunks where item_id=? order by chunk_index",(item_id,))]
    return "\n".join(rows)

def parse_clean(raw):
    if not raw: return None
    s=raw.strip()
    # remove tool-arg leakage and repair missing key_points bracket
    s=s.replace(',"request_list":null}',']}').replace(', "request_list": null}',']}')
    s=re.sub(r',?\s*"request_list"\s*:\s*null','',s)
    # take first {...}
    i=s.find('{'); j=s.rfind('}')
    if i<0 or j<=i: return None
    s=s[i:j+1]
    try: return json.loads(s)
    except Exception: return None

def validate(a,item):
    errs=[]
    if not isinstance(a,dict): return ["not_object"]
    for k in ("item_id","title","one_sentence","key_points","tags","entities","doc_type","confidence","needs_review","evidence_quotes"):
        if k not in a: errs.append("missing:"+k)
    if a.get("item_id")!=item["item_id"]: errs.append("item_id_mismatch")
    if not isinstance(a.get("key_points"),list): errs.append("key_points_type")
    elif len(a["key_points"])<3: errs.append("key_points_lt3")
    if not isinstance(a.get("tags"),list): errs.append("tags_type")
    elif len(a["tags"])<3: errs.append("tags_lt3")
    if a.get("confidence") not in ("high","medium","low"): errs.append("confidence")
    if not isinstance(a.get("needs_review"),bool): errs.append("needs_review")
    if not isinstance(a.get("evidence_quotes"),list) or len(a.get("evidence_quotes",[]))<1: errs.append("evidence")
    return errs

def main():
    manifest=json.load(open("<home>/pdlm_batch/manifest.json",encoding="utf-8"))
    items={x["item_id"]:x for x in manifest}
    recs={}
    if os.path.exists(os.path.join(OUT,"results.jsonl")):
        for line in open(os.path.join(OUT,"results.jsonl"),encoding="utf-8",errors="ignore"):
            try:
                r=json.loads(line); recs[r["item_id"]]=r
            except Exception: pass
    stats=collections.Counter(); quote_bad=[]
    for iid,item in items.items():
        r=recs.get(iid)
        if not r:
            stats["missing"]+=1; continue
        a=r.get("analysis")
        if r.get("status")=="invalid" and a and isinstance(a.get("key_points"),list) and len(a["key_points"])>5:
            a["key_points"]=a["key_points"][:5]; r["status"]="ok_trimmed"; r["errors"]=list(dict.fromkeys(r.get("errors",[])+["trimmed_key_points"]))
        if r.get("status")=="invalid" and not a:
            a=parse_clean(r.get("raw_content"))
            if a:
                r["analysis"]=a; r["status"]="ok_recovered"; r["errors"]=["recovered_parse"]
        if not a:
            stats["still_invalid"]+=1
            with open(os.path.join(NORM,iid+".json"),"w",encoding="utf-8") as f: json.dump(r,f,ensure_ascii=False,indent=2)
            continue
        # schema check
        errs=validate(a,item)
        # quote check
        src=norm(source_text(iid)); qbad=[]
        for q in (a.get("evidence_quotes") or []):
            qn=norm(str(q))
            if qn and qn not in src:
                qbad.append(str(q)[:120])
        if qbad:
            quote_bad.append({"item_id":iid,"quotes":qbad})
            a.setdefault("quality_flags",[]).append("quote_not_exact")
        if errs:
            r["status"]="still_invalid"; r["errors"]=errs
            stats["still_invalid"]+=1
        else:
            if r.get("status")=="invalid": r["status"]="ok_recovered"
            stats[r["status"]]+=1
        with open(os.path.join(NORM,iid+".json"),"w",encoding="utf-8") as f: json.dump(r,f,ensure_ascii=False,indent=2)
    with open(os.path.join(OUT,"normalized.jsonl"),"w",encoding="utf-8") as f:
        for iid in sorted(items):
            p=os.path.join(NORM,iid+".json")
            if os.path.exists(p): f.write(json.dumps(json.load(open(p,encoding="utf-8")),ensure_ascii=False)+"\n")
    summary={"manifest":len(items),"results":len(recs),"stats":dict(stats),"quote_not_exact":len(quote_bad),"quote_bad":quote_bad[:80]}
    json.dump(summary,open(os.path.join(OUT,"normalized_summary.json"),"w",encoding="utf-8"),ensure_ascii=False,indent=2)
    print(json.dumps(summary,ensure_ascii=False,indent=2))
if __name__=="__main__": main()
