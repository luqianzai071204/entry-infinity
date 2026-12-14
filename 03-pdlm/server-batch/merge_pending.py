#!/usr/bin/env python3
import os,json,re,csv,shutil,sqlite3,hashlib,datetime
LIB="<home>/Documents/archives/chatgpt/library"
ARCH=LIB+"/00_档案馆"
DB=ARCH+"/_data/archive.db"
CSV=ARCH+"/_data/items.csv"
IDX=LIB+"/_search/pdlm.sqlite"
PEND=LIB+"/_pending"
ANA=ARCH+"/_content/analysis"
SUM=LIB+"/_derived/summary"
AUDIT="/var/log/archive/write.jsonl"
STAMP="2026-12-05"
BATCH="pdlm-batch-20261205"
BK=PEND+"/merge-20261205/backup"
os.makedirs(BK,exist_ok=True); os.makedirs(ANA,exist_ok=True); os.makedirs(SUM,exist_ok=True)
os.makedirs(os.path.dirname(AUDIT),exist_ok=True)
for src in (DB,CSV,IDX):
    dst=os.path.join(BK,os.path.basename(src))
    if os.path.exists(src): shutil.copy2(src,dst)
SRC={}
for name,path in [
 ("high",PEND+"/cli-analysis-20261204/normalized_final.jsonl"),
 ("attachments",PEND+"/cli-attachments-20261204/normalized_final.jsonl"),
 ("packages",PEND+"/cli-packages-20261204/normalized_final.jsonl")]:
    for l in open(path,encoding="utf-8"):
        l=l.strip()
        if not l: continue
        r=json.loads(l); r["_batch"]=name; SRC[r["item_id"]]=r
print("pending_rows",len(SRC))
def safe(t):
    t=re.sub(r"[\\/:*?\"<>|\r\n\t]+","_",t or "untitled").strip(" ._")
    return (t[:70] or "untitled")
def confnum(c):
    return {"high":0.9,"medium":0.65,"low":0.35}.get(c,0.5)
def md_for(r):
    a=r.get("analysis") or {}
    iid=r["item_id"]; title=r.get("title") or ""
    lines=[f"# 语义分析：{title}",""]
    lines+=[f"- 条目：{iid}",f"- 类型：{r.get('item_type')}",
            f"- 模型：{r.get('model') or 'n/a'}",f"- 置信度：{a.get('confidence','low')}",
            f"- 复核：approved（owner, {STAMP}）",f"- 批次：{r.get('_batch')}"]
    if r.get("quote_not_exact"): lines.append("- 质量标记：quote_not_exact")
    for f in a.get("quality_flags") or []:
        if f!="quote_not_exact": lines.append(f"- 质量标记：{f}")
    if a.get("restricted") is True:
        lines+=["","## 受限登记","","该件判定为受限内容，未生成摘要、未摘录正文；仅在档案中保留文件级登记，不进入公开检索。",""]
        return "\n".join(lines)
    lines+=["","## 一句话","",a.get("one_sentence") or "（无）","","## 要点",""]
    for i,p in enumerate(a.get("key_points") or [],1): lines.append(f"{i}. {p}")
    lines+=["","## 标签","","；".join(a.get("tags") or []) or "（无）","","## 实体","","；".join(a.get("entities") or []) or "（无）"]
    qs=a.get("evidence_quotes") or []
    lines+=["","## 证据引文",""]
    if qs:
        for q in qs: lines.append(f"> {q}")
    else: lines.append("（无逐字引文；已标记 no_evidence）")
    lines.append("")
    return "\n".join(lines)
def sum_for(r):
    a=r.get("analysis") or {}
    pts=[str(x) for x in (a.get("key_points") or [])][:5]
    return {"ok":True,"item_id":r["item_id"],"title":r.get("title") or "",
            "one_sentence":a.get("one_sentence") or "","points":pts,
            "tags":[str(x) for x in (a.get("tags") or [])][:10],
            "source_chunks":[f"{r['item_id']}:0"],
            "confidence":confnum(a.get("confidence")),"method":"deepseek",
            "review_required":bool(a.get("needs_review",True)),"batch":r.get("_batch")}
con=sqlite3.connect(DB); con.row_factory=sqlite3.Row
rows={r["item_id"]:dict(r) for r in con.execute("SELECT * FROM items")}
written=[]; skipped=[]
for iid,r in SRC.items():
    if iid not in rows: skipped.append((iid,"not_in_db")); continue
    a=r.get("analysis")
    if not a: skipped.append((iid,"no_analysis")); continue
    fn=f"{iid}__{safe(r.get('title'))}.analysis.md"
    path=os.path.join(ANA,fn)
    if os.path.exists(path) and fn not in {os.path.basename(x) for x in written}:
        pass
    with open(path,"w",encoding="utf-8") as f: f.write(md_for(r))
    os.chmod(path,0o664); shutil.chown(path,user="<user>",group="archive")
    rel=f"_content/analysis/{fn}"
    if a.get("restricted") is not True:
        s=sum_for(r); s["review_required"]=True
        with open(os.path.join(SUM,iid+".json"),"w",encoding="utf-8") as f:
            json.dump(s,f,ensure_ascii=False,indent=2)
        with open(os.path.join(SUM,iid+".md"),"w",encoding="utf-8") as f:
            f.write(f"# {s['title']}\n\n{s['one_sentence']}\n\n"+"\n".join(f"- {p}" for p in s["points"])+"\n\n来源："+", ".join(s["source_chunks"]))
        for p in (os.path.join(SUM,iid+".json"),os.path.join(SUM,iid+".md")):
            os.chmod(p,0o664); shutil.chown(p,user="<user>",group="archive")
    written.append(path)
    h="sha256:"+hashlib.sha256(json.dumps(a,ensure_ascii=False,sort_keys=True).encode()).hexdigest()
    note=(rows[iid].get("note") or "")
    if BATCH not in note: note=(note+"; " if note else "")+f"analysis={BATCH}"
    con.execute("UPDATE items SET analysis_path=?,confidence=?,updated=?,note=? WHERE item_id=?",
                (rel,a.get("confidence") or "low",STAMP,note,iid))
    with open(AUDIT,"a",encoding="utf-8") as f:
        f.write(json.dumps({"ts":datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
            "event":"approve","item_id":iid,"origin":"ai","agent":"pdlm-batch","model":r.get("model") or "deepseek",
            "session":BATCH,"reviewer":"owner","review_status":"approved","content_hash":h,
            "target":rel,"reason":"owner approved batch merge 2026-12-05"},ensure_ascii=False)+"\n")
con.commit()
# CSV
tmp=CSV+".new"
with open(CSV,encoding="utf-8-sig",newline="") as f: rd=csv.DictReader(f); fields=rd.fieldnames; data=list(rd)
rowmap={r["item_id"]:r for r in data}
for iid in SRC:
    r=rows.get(iid)
    if not r or iid not in rowmap: continue
    if not r["analysis_path"]: continue
    t=rowmap[iid]
    t["analysis_path"]=r["analysis_path"]; t["confidence"]=r["confidence"]; t["updated"]=STAMP; t["note"]=r["note"]
with open(tmp,"w",encoding="utf-8-sig",newline="") as f:
    w=csv.DictWriter(f,fieldnames=fields); w.writeheader(); w.writerows(data)
os.replace(tmp,CSV); os.chmod(CSV,0o644); shutil.chown(CSV,user="<user>",group="archive")
con.close()
json.dump({"written":len(written),"skipped":skipped,"timestamp":STAMP},open(PEND+"/merge-20261205/manifest.json","w",encoding="utf-8"),ensure_ascii=False,indent=2)
print("written",len(written),"skipped",skipped)
