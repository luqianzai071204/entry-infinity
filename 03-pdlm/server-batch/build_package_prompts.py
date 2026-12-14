#!/usr/bin/env python3
import sqlite3,os,json
ARCH="<home>/Documents/archives/chatgpt/library/00_档案馆/_data/archive.db"
IDX="<srv-dir>/library/_search/pdlm.sqlite"
OUT="<home>/pdlm_batch/package-prompts"; os.makedirs(OUT,exist_ok=True)
MAX=6000
def q(db,sql,args=()):
 c=sqlite3.connect("file:"+db+"?mode=ro",uri=True).cursor(); return c.execute(sql,args).fetchall()
rows=q(ARCH,"select item_id,item_type,title,status,original_chars from items where (analysis_path is null or analysis_path='') and item_type='package'")
idx=[]
for item_id,itype,title,status,chars in rows:
 ch=q(IDX,"select chunk_index,text from chunks where item_id=? order by chunk_index",(item_id,))
 text="\n".join(x[1] for x in ch)
 if not text.strip(): continue
 trunc=False
 if len(text)>MAX: text=text[:4000]+"\n\n[...中间省略...]\n\n"+text[-2000:]; trunc=True
 prompt=f'''你是只读档案分析员，只分析下面的压缩包清单文本，只描述可确认的包内文件类型/目录结构；不要推断未列出的内容，不要编造。
如果清单包含露骨色情、未成年性内容、性暴力或其他高风险文件名：不要展开、不要描述，只输出严格 JSON：
{{"item_id":"{item_id}","title":"{title}","restricted":true,"one_sentence":"受限内容，未生成摘要","key_points":[],"tags":["受限内容"],"entities":[],"doc_type":"restricted","confidence":"high","needs_review":true,"evidence_quotes":[]}}
否则输出严格 JSON，不要 Markdown/解释：
{{"item_id":"{item_id}","title":"{title}","restricted":false,"one_sentence":"...","key_points":["...","...","..."],"tags":["..."],"entities":["..."],"doc_type":"package","confidence":"high|medium|low","needs_review":true|false,"evidence_quotes":["清单原文短句"]}}
key_points 必须 3-5 条，tags 3-8 个，evidence_quotes 1-3 条；清单信息不足时降低 confidence 并令 needs_review=true。不要输出 request_list 等多余字段。
item_id: {item_id}
title: {title}
item_type: package
text:
{text}
'''
 open(os.path.join(OUT,item_id+".txt"),"w",encoding="utf-8").write(prompt)
 idx.append({"item_id":item_id,"title":title,"source_status":status,"chunks":len(ch),"text_chars":len(text),"prompt_chars":len(prompt),"truncated":trunc})
json.dump(idx,open("<home>/pdlm_batch/packages_manifest.json","w",encoding="utf-8"),ensure_ascii=False,indent=2)
print("items",len(idx),"truncated",sum(x["truncated"] for x in idx),"prompt_chars",sum(x["prompt_chars"] for x in idx))
