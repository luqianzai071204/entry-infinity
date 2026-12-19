#!/usr/bin/env python3
import os,json,re,unicodedata,difflib,sqlite3,collections
OUT="<home>/Documents/archives/chatgpt/library/_pending/cli-analysis-20261204"
NORM=os.path.join(OUT,"normalized"); SEC=os.path.join(OUT,"secondary")
IDX="<srv-dir>/library/_search/pdlm.sqlite"
ids=json.load(open("<home>/pdlm_batch/crosscheck_ids.json",encoding="utf-8"))
def norm(s):
 s=unicodedata.normalize("NFKC",s or "").lower(); return re.sub(r"[\s\-—_，。、；：！？()（）\[\]【】《》\"'“”‘’·…,.!?;:/\\|]+","",s)
def shingles(s,n=3):
 s=norm(s)
 return set(s[i:i+n] for i in range(max(0,len(s)-n+1)))
def jac(a,b):
 if not a or not b:return 0.0
 return len(a&b)/len(a|b)
def src(iid):
 c=sqlite3.connect("file:"+IDX+"?mode=ro", uri=True).cursor()
 return "\n".join(r[0] for r in c.execute("select text from chunks where item_id=? order by chunk_index",(iid,)))
rows=[]; miss=[]
for iid in ids:
 p=json.load(open(os.path.join(NORM,iid+".json"),encoding="utf-8"))
 sp=os.path.join(SEC,iid+".json")
 if not os.path.exists(sp): miss.append(iid); continue
 s=json.load(open(sp,encoding="utf-8"))
 pa=p.get("analysis"); sa=s.get("analysis")
 if not pa or not sa: miss.append(iid); continue
 # trim secondary if needed, but record
 kp_p=" ".join(pa.get("key_points") or []); kp_s=" ".join(sa.get("key_points") or [])
 one=round(difflib.SequenceMatcher(None,norm(pa.get("one_sentence","")),norm(sa.get("one_sentence",""))).ratio(),3)
 kp_j=round(jac(shingles(kp_p,3),shingles(kp_s,3)),3)
 tag_j=round(jac(shingles(" ".join(pa.get("tags") or []),2),shingles(" ".join(sa.get("tags") or []),2)),3)
 srcn=norm(src(iid)); qs=sa.get("evidence_quotes") or []; q_ok=sum(1 for q in qs if norm(q) in srcn)
 agree = one>=0.35 and kp_j>=0.20
 rows.append({"item_id":iid,"type":p.get("item_type"),"title":p.get("title"),"primary_status":p.get("status"),"secondary_status":s.get("status"),
  "one_similarity":one,"keypoint_jaccard":kp_j,"tag_jaccard":tag_j,"secondary_quotes_verified":f"{q_ok}/{len(qs)}",
  "primary_confidence":pa.get("confidence"),"secondary_confidence":sa.get("confidence"),
  "primary_needs_review":pa.get("needs_review"),"secondary_needs_review":sa.get("needs_review"),"agree":agree,
  "primary_one":pa.get("one_sentence"),"secondary_one":sa.get("one_sentence")})
summary={"sample":len(ids),"compared":len(rows),"missing":miss,"agree":sum(1 for r in rows if r["agree"]),"disagree":sum(1 for r in rows if not r["agree"]),
 "mean_one_similarity":round(sum(r["one_similarity"] for r in rows)/len(rows),3) if rows else 0,
 "mean_keypoint_jaccard":round(sum(r["keypoint_jaccard"] for r in rows)/len(rows),3) if rows else 0,
 "mean_tag_jaccard":round(sum(r["tag_jaccard"] for r in rows)/len(rows),3) if rows else 0,
 "both_needs_review_true":sum(1 for r in rows if r["primary_needs_review"] and r["secondary_needs_review"])}
json.dump({"summary":summary,"rows":rows},open(os.path.join(OUT,"crosscheck.json"),"w",encoding="utf-8"),ensure_ascii=False,indent=2)
# short markdown
with open(os.path.join(OUT,"crosscheck_review.md"),"w",encoding="utf-8") as f:
 f.write("# PDLM 分析交叉验证\n\n")
 f.write(f"- 抽样: {summary['sample']}；可比较: {summary['compared']}；一致: {summary['agree']}；分歧: {summary['disagree']}\n")
 f.write(f"- 平均一句话相似度: {summary['mean_one_similarity']}；平均要点 Jaccard: {summary['mean_keypoint_jaccard']}；标签 Jaccard: {summary['mean_tag_jaccard']}\n")
 f.write(f"- 双模型都标记需复核: {summary['both_needs_review_true']}\n\n")
 f.write("## 分歧条目\n\n")
 for r in rows:
  if not r["agree"]:
   f.write(f"- `{r['item_id']}` {r['title']} | one={r['one_similarity']} kp={r['keypoint_jaccard']} tags={r['tag_jaccard']} | {r['primary_confidence']} / {r['secondary_confidence']}\n")
 f.write("\n## 全部抽样\n\n| item | type | one | kp | tags | agree |\n|---|---:|---:|---:|---:|---:|\n")
 for r in rows:
  f.write(f"| {r['item_id']} | {r['type']} | {r['one_similarity']} | {r['keypoint_jaccard']} | {r['tag_jaccard']} | {r['agree']} |\n")
print(json.dumps(summary,ensure_ascii=False,indent=2))
