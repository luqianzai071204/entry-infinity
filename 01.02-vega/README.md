# 01.02-vega · PDLM 检索与编排

> 分类号 **01.02** · Vega 织女 · 底座　｜　规范见 [../04.01-vesta/CLASSIFICATION.md](../04.01-vesta/CLASSIFICATION.md)

本地原型 + 服务器网关/批处理源码。凭据（网关令牌、审阅者令牌）只在运行时从本机/服务器的令牌文件读取，源码内不含明文；数据库与语料路径为部署环境细节，私有仓内保留。

## 这是什么

PDLM（私人文档库）的**检索与编排层**：把私人文档库做成可检索、可问答的语料底座。核心是一条链路——本地向量化 → 混合检索（BM25/FTS + 向量）→ 口语化问题改写 → RRF 融合 → 出卡片或摘要。既是本机原型（调参、评测），也是服务器上的常驻网关（对外接口、令牌、探针）。

## 结构

- `local-prototype/` — 本机检索原型（10 文件）：本地 BERT 词向量、混合检索、口语问题改写 + RRF 融合、评测脚本；`build_index.py` 建索引、`hybrid.py` 融合检索、`eval.py` / `eval_doc.py` 评测、`diag.py` 诊断。向量二进制（`*.npy`）、评测库（`*.sqlite`）、样本语料未入库。
- `server-gateway/` — 服务器网关（22 文件）：`pdlm_gateway.py` 主进程，配 `pdlm_index` / `pdlm_corpus` / `pdlm_cards` / `pdlm_analyze` / `pdlm_summarize` / `pdlm_ocr` / `pdlm_knowledge` / `pdlm_bench`；另有探针与 systemd 轮转 timer。
  - 网关监听 `127.0.0.1:8100`，令牌文件默认 `~/.pdlm/gateway.token`、`reviewer.token`（可用环境变量覆盖）。
  - `pdlm-token-rotate.service` / `.timer` 对应令牌轮换；轮换脚本本体为 root 属主 700，本轮未取（受限）。
- `server-batch/` — 批处理（18 文件）：附件/打包/修复提示词构建、批量跑模型、后处理与交叉校验。提示词语料目录与 manifest JSON 未入库。

体量：51 个文件、代码 6608 行，Python 37 个。第三方依赖仅 `numpy`，其余为标准库与同目录 `pdlm_*` 本地模块。

## 怎么跑

```bash
# 原型：在 local-prototype/ 内运行，产物（*.npy / *.sqlite）落在同目录
python3 build_index.py --help
python3 hybrid.py --help
python3 eval.py --help

# 网关：入口 pdlm_gateway.py，只绑 127.0.0.1:8100
python3 server-gateway/pdlm_gateway.py --help
```

服务器侧不用手起，由**系统级** systemd 单元常驻（`pdlm-gateway.service`，单元文件在 `/etc/systemd/system/`）、只绑 `127.0.0.1:8100`，由 nginx 反代暴露到 `https://entryinfinity.xyz/pdlm/`。首次运行需先放好令牌文件，否则网关拒启。

> 2026-12-19 实测：`pdlm-gateway.service` 为 `disabled`/`inactive`，即当前未上线；同机 `pdlm-cards`、`pdlm-index`、`pdlm-ocr`、`pdlm-token-rotate` 同属这套。

## 数据与凭据

- 令牌只在运行时从 `~/.pdlm/gateway.token`、`~/.pdlm/reviewer.token` 读取（可环境变量覆盖），源码与仓内无明文。
- 不入库：`*.npy`、`*.sqlite`、`*.db`、`*.jsonl`、运行态 manifest/counts、提示词语料目录、`*.token`。
- 因此**光克隆本仓跑不出检索结果**：索引与语料是部署侧资产（在 `05.01-canopus` 那侧，不进公开仓）。

## 实测

2026-12-16，Ubuntu 24.04：

- `python3 -m compileall` 全目录 37 个 `.py`：**全部通过，0 告警**。
- 服务器侧网关在运行（端口 8100，只绑 LAN 地址），`/pdlm/` 公网入口返回 302 跳登录，属正常。
- **未做**：端到端检索质量复跑。索引与向量库未入库、模型权重为部署侧资产，本机无运行条件；不拿编译通过冒充效果验证。

## 相关

- `01.01-polaris` — 同属底座，管资产库的写入门禁与台账。
- `02.02-mercury` — 上游对话侧，PDLM 作为其检索工具被调用。
- `05.01-canopus` — 语料与索引本体的落点，不进公开仓。
- `local-prototype/`（10 文件）内附 `build_index.py`（建索引）、`hybrid.py`（融合检索）、`eval.py` / `eval_doc.py`（评测）、`diag.py`（诊断）。

体量：51 个文件、代码 6608 行，Python 37 个。第三方依赖仅 `numpy`，其余为标准库与 `pdlm_*` 同目录本地模块。

## 未入库 / 排除

- `*.npy`、`*.sqlite`、`*.db`、`*.jsonl`、运行态 manifest/counts/mnemonics 草稿。
- `__pycache__/`、`*.bak*`、`*.lock`、隔离目录 `_quarantine-*`。
- 令牌文件（`*.token`）、提示词语料目录。
