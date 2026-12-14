import sqlite3, os, json, re
ARCH="<home>/Documents/archives/chatgpt/library/00_档案馆/_data/archive.db"
IDX="<srv-dir>/library/_search/pdlm.sqlite"
OUT="<home>/pdlm_batch/prompts"
SCOPE=("book","archive_doc")
MAX_TEXT=10000
def q(db,sql,args=()):
    c=sqlite3.connect("file:"+db+"?mode=ro", uri=True).cursor()
    return c.execute(sql,args).fetchall()
arch=q(ARCH,"select item_id,item_type,title,status,original_chars from items where (analysis_path is null or analysis_path='')")
sel=[r for r in arch if r[1] in SCOPE]
idx={}
for item_id,itype,title,status,chars in sel:
    rows=q(IDX,"select chunk_index,text from chunks where item_id=? order by chunk_index",(item_id,))
    idx[item_id]=(rows,title,itype,status,chars)
manifest=[]
skipped=[]
for item_id,(rows,title,itype,status,chars) in idx.items():
    if itype=="metadata":
        skipped.append((item_id,"L4 sensitive metadata; excluded"))
        continue
    text="\n".join(x[1] for x in rows)
    truncated=False
    if len(text)>MAX_TEXT:
        text=text[:7000]+"\n\n[...中间内容省略...]\n\n"+text[-3000:]
        truncated=True
    prompt=f'''你是只读档案分析员。只根据下面提供的文本分析，不要编造任何未出现的信息。
输出一个严格 JSON 对象，不要加 Markdown 代码块，不要输出解释。
字段：item_id, title, one_sentence, key_points（3-5条，每条≤90字）, tags（3-8个）, entities（0-8个）, doc_type, confidence（high/medium/low）, needs_review（true/false）, evidence_quotes（1-3个原文短句）。
如果 OCR 噪声或文本不足，降低 confidence 并令 needs_review=true；无法确定时不要猜测。
item_id: {item_id}
title: {title}
item_type: {itype}
text:
{text}
'''
    fn=os.path.join(OUT,item_id+".txt")
    open(fn,"w",encoding="utf-8").write(prompt)
    manifest.append({"item_id":item_id,"item_type":itype,"title":title,"source_status":status,"source_chars":chars,"chunks":len(rows),"text_chars":len(text),"prompt_chars":len(prompt),"truncated":truncated})
json.dump(manifest,open("<home>/pdlm_batch/manifest.json","w",encoding="utf-8"),ensure_ascii=False,indent=2)
print("items",len(manifest),"types",{t:sum(1 for x in manifest if x['item_type']==t) for t in SCOPE})
print("truncated",sum(1 for x in manifest if x['truncated']))
print("skipped",skipped)
print("prompt_total_chars",sum(x['prompt_chars'] for x in manifest))
