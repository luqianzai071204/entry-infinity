# 03-pdlm · 个人语料库（PDLM）检索与编排

> 代号：II · Vega 织女 · N(7) 氮 Nitrogen · alpha→gamma　｜　规范见 [../10-architecture/CODENAME.md](../10-architecture/CODENAME.md)

本地原型 + 服务器网关/批处理源码。凭据（网关令牌、审阅者令牌）只在运行时从本机/服务器的令牌文件读取，源码内不含明文；数据库与语料路径为部署环境细节，私有仓内保留。

## 目录

- `local-prototype/` — 本机检索原型：本地 BERT 词向量、混合检索、口语问题改写 + RRF 融合、评测脚本。向量二进制（`*.npy`）、评测库（`*.sqlite`）、样本语料未入库。
- `server-gateway/` — 服务器网关：FTS 检索、卡片/分析/语料抽取/OCR/摘要/知识索引、探针、systemd 轮转 timer。
  - 网关监听 `127.0.0.1:8100`，令牌文件默认 `~/.pdlm/gateway.token`、`reviewer.token`（可用环境变量覆盖）。
  - `pdlm-token-rotate.service` / `.timer` 对应令牌轮换；轮换脚本本体为 root 属主 700，本轮未取（受限）。
- `server-batch/` — 批处理：附件/打包/修复提示词构建、批量跑模型、后处理与交叉校验。提示词语料目录与 manifest JSON 未入库。

## 未入库 / 排除

- `*.npy`、`*.sqlite`、`*.db`、`*.jsonl`、运行态 manifest/counts/mnemonics 草稿。
- `__pycache__/`、`*.bak*`、`*.lock`、隔离目录 `_quarantine-*`。
- 令牌文件（`*.token`）、提示词语料目录。
