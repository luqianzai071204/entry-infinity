from pathlib import Path
import sys
sys.path.insert(0, "<home>/pdlm")
from pdlm_index import search_index
qs = ["服务器功能规画","记意系统","转专页","俄语学","备分","图书管","索印","深索","内寸","服务嚣","财务记帐","心理梦境","人际关细","学习计划","音乐欣赏","游戏主机","网官","数据苦","文当索引","记忆卡偏","档案管里","浏览器桥接","模型调用","费用统记","时间规划","采购清单","旅行行程","人物档案","知识图书管","搜索隐擎","服务器内存不足","转专业实施方案","DSH记忆","OCR识别","备份恢复","图书馆索引","财务现金流","梦境记录","关系分析","学业规划","设备采购","游戏账号","音乐歌单","文档排版","网关限流","数据库索引","模型订阅","档案归档","记忆检索","服务器备份"]
db = Path("<home>/Documents/archives/chatgpt/library/_search/pdlm.sqlite")
for q in qs:
    r = search_index(db, q, 15)
    if r.get("count", 0) == 0:
        print("ZERO", q, r.get("mode"), r.get("ok"))
