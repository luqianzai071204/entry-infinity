import sqlite3,os,json
ARCH="<home>/Documents/archives/chatgpt/library/00_档案馆/_data/archive.db"
IDX="<srv-dir>/library/_search/pdlm.sqlite"
OUT="<home>/pdlm_batch/attachment-prompts"
MAX=8000
def q(db,sql,args=()):
    c=sqlite3.connect("file:"+db+"?mode=ro",uri=True).cursor(); return c.execute(sql,args).fetchall()
rows=q(ARCH,"select item_id,item_type,title,status,original_chars from items where (analysis_path is null or analysis_path='') and item_type='attachment'")
idx=[]; skipped=[]
for item_id,itype,title,status,chars in rows:
    ch=q(IDX,"select chunk_index,text from chunks where item_id=? order by chunk_index",(item_id,))
    text="\n".join(x[1] for x in ch)
    if not text.strip(): skipped.append(item_id); continue
    trunc=False
    if len(text)>MAX:
        text=text[:5000]+"\n\n[...中间省略...]\n\n"+text[-3000:]; trunc=True
    prompt=f'''你是只读档案分析员，只分析下面的档案文本。不要编造未出现的信息。
如果文本包含露骨色情、未成年性内容、性暴力或其他高风险内容：不要摘录、不要总结，只输出一个严格 JSON：
{{"item_id":"{item_id}","title":"{title}","restricted":true,"one_sentence":"受限内容，未生成摘要","key_points":[],"tags":["受限内容"],"entities":[],"doc_type":"restricted","confidence":"high","needs_review":true,"evidence_quotes":[]}}
如果内容正常，输出严格 JSON，不要加 Markdown 或解释：
{{"item_id":"{item_id}","title":"{title}","restricted":false,"one_sentence":"...","key_points":["...","...","..."],"tags":["..."],"entities":["..."],"doc_type":"...","confidence":"high|medium|low","needs_review":true|false,"evidence_quotes":["原文短句"]}}
key_points 必须 3-5 条，tags 3-8 个，evidence_quotes 1-3 条；OCR 噪声大时降低 confidence 并令 needs_review=true。不要输出 request_list 等多余字段。
item_id: {item_id}
title: {title}
item_type: attachment
text:
{text}
'''
    fn=os.path.join(OUT,item_id+".txt"); open(fn,"w",encoding="utf-8").write(prompt)
    idx.append({"item_id":item_id,"title":title,"source_status":status,"chunks":len(ch),"text_chars":len(text),"prompt_chars":len(prompt),"truncated":trunc})
json.dump(idx,open("<home>/pdlm_batch/attachments_manifest.json","w",encoding="utf-8"),ensure_ascii=False,indent=2)
print("items",len(idx),"skipped_no_text",len(skipped),"truncated",sum(x["truncated"] for x in idx),"prompt_chars",sum(x["prompt_chars"] for x in idx),"skipped",skipped[:10])
