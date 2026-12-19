# 第三方组件与出处（THIRD-PARTY）

本文件登记仓库内**非本项目原创**的代码、素材与运行期依赖，供许可证核对与引用。
根目录 `LICENSE`（MIT）只覆盖本项目自有部分；本文件列出的条目以各自上游许可为准。

## 一、仓内收录的第三方代码

| 位置 | 上游 | 许可 | 状态 | 说明 |
| --- | --- | --- | --- | --- |
| `03.01-titan/` | [`deepseek-ai/chat-demo`](https://github.com/deepseek-ai/chat-demo) | MIT（`03.01-titan/LICENSE`，Copyright (c) 2026 DeepSeek） | 原样收录 | 静态聊天演示前端（React/TS + rspack）。源码未作功能改动；仅在本仓模块 README 外层加中文条目标题与分类号，上游 `README.md` / `README.zh-CN.md` / `LICENSE` 全部保留。该目录**不代表本项目自研成果**，不适用根 `LICENSE` 的署名。 |

除上表外，仓库内未收录其他第三方源码、前端打包产物或字体文件。

## 二、运行期依赖（不入库，按需自备）

| 依赖 | 用途 | 涉及模块 | 许可 |
| --- | --- | --- | --- |
| Node.js ≥ 22（`node:sqlite` 需 22+） | 站点服务端、站点测试 | `03.02-ceres`、`02.01-jupiter` | MIT |
| `numpy` | 向量与索引计算 | `01.02-vega` | BSD-3-Clause |
| `pymupdf`（`fitz`） | PDF 解析 | `01.01-polaris` | AGPL-3.0 / 商业双许可 |
| `openpyxl` | xlsx 读写 | `03.02-ceres`（文档导入） | MIT |
| `python-pptx`（`pptx`） | pptx 读写 | `03.02-ceres`（文档导入） | MIT |
| `markitdown` | 多格式转 Markdown | `03.02-ceres`（文档导入） | MIT |
| Android Gradle Plugin / Kotlin / AndroidX | 客户端构建 | `03.03-mars` | Apache-2.0 |
| 端侧推理运行时（llama.cpp / ncnn / sherpa-onnx 等） | 端侧检索、OCR、TTS | `03.03-mars` 构建产物 | 各自上游许可（见 APK 内 NOTICE） |

> `pymupdf` 为 AGPL-3.0：仅用于自建私有系统内部，未对外分发衍生作品。若后续要对外提供
> PDF 解析服务，需先复核该条。

## 三、素材与品牌

- 字体（MiSans、HarmonyOS Sans）**不入库**，仅部署在服务器主题目录；分发与商用按其官方许可执行。
- 站点图标 `03.02-ceres/public/favicon.svg` 为本项目自制。
- 备案与公安备案图（`beian-gongan.png` 等）为合规展示素材，不入库。

## 四、维护约定

新增第三方代码或素材时，先在本表登记再提交；只写"参考了某项目"而不落表、不保留上游
LICENSE 的，视为未完成入库。
