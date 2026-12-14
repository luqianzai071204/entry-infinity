"""add_expanded.py — 给查询集补一组"同义扩展"查询

为什么要有这一组：在宣布"要装向量"之前，得先排除一个便宜得多的替代方案——
让大模型把自然语言问题改写成关键词，再走现成的字面检索。

改写刻意保守：只用同义扩展级别的词，**不含任何答案专属词**
（不出现 BigCores、48 块、P0 这种只有读过原文才知道的东西）。
否则等于我拿着答案出题，测出来的上限是假的。
"""
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
P = os.path.join(HERE, 'queries.json')

EXP = {
    'B1': '手机 端侧 模型 推理 线程数 核 数量 判断 少 为什么',
    'B2': '聊天 记录 对话 切片 分割 时间 间隔 拼接 一起 问题',
    'B3': '设计 错误 避免 坑 常见 问题 清单',
    'B4': '缓存 删除 清空 重新 下载 全部 第一次 原因',
    'B5': '新版 页面 打不开 空白 404 路由 原因',
    'B6': '备份 失败 告警 重复 提醒 频率 刷屏',
    'B7': '旧 作品 国家 名字 改名 对应 替换 新 世界',
    'B8': '聊天 记录 地址 姓名 脱敏 遮 打码 核对',
}

qs = json.load(open(P, encoding='utf-8'))
if any(q['kind'] == 'expanded' for q in qs):
    print('已存在 expanded 组，跳过')
else:
    base = {q['id']: q for q in qs if q['kind'] == 'paraphrase'}
    add = []
    for k, v in EXP.items():
        b = base[k]
        add.append({'id': k.replace('B', 'C'), 'kind': 'expanded',
                    'target_ord': b['target_ord'], 'target_path': b['target_path'], 'q': v})
    qs += add
    json.dump(qs, open(P, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    print(f'已加 {len(add)} 条，共 {len(qs)} 条')