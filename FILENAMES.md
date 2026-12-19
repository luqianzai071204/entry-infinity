# 文件名旧→新对照（已统一为 ASCII）

2026-12-19：仓里原有的 **10 个中文文件名已全部改成 ASCII**，引用同步改完，历史按原样保留（不 force push）。现全仓 `git ls-files` 的非 ASCII 文件名为 **0**。

## 对照

| 旧名 | 新名 | 内容 |
| --- | --- | --- |
| `03.03-mars/docs/2026-12-11-OCR-TTS选型实测.md` | `03.03-mars/docs/2026-12-11-ocr-tts-eval.md` | 端侧 OCR 与朗读引擎选型实测 |
| `03.03-mars/docs/2026-12-11-q3收尾与断网清单.md` | `03.03-mars/docs/2026-12-11-q3-wrapup-offline.md` | Q3 收尾与断网可用性清单 |
| `03.03-mars/docs/2026-12-11-三语朗读落地.md` | `03.03-mars/docs/2026-12-11-tts-3lang.md` | 三语朗读落地记录 |
| `03.03-mars/docs/2026-12-11-朗读接入与OCR同批对比.md` | `03.03-mars/docs/2026-12-11-tts-ocr-compare.md` | 朗读接入与 OCR 同批对比 |
| `04.01-vesta/门禁与留痕规则.md` | `04.01-vesta/gate-and-trace-rules.md` | 公开仓门禁判据与留痕约定 |
| `04.02-pallas/handoff/W1-目录改名.md` | `04.02-pallas/handoff/W1-dir-rename.md` | 交接：目录改名批次 |
| `04.02-pallas/handoff/W2-云端流量可观测.md` | `04.02-pallas/handoff/W2-cloud-traffic.md` | 交接：云端流量可观测 |
| `04.02-pallas/handoff/W3-本机补齐.md` | `04.02-pallas/handoff/W3-local-fill.md` | 交接：本机补齐项 |
| `04.02-pallas/handoff/W4-AI编排选型.md` | `04.02-pallas/handoff/W4-orchestration.md` | 交接：AI 编排选型 |
| `04.02-pallas/handoff/W5-文档与仓库收尾.md` | `04.02-pallas/handoff/W5-docs-wrapup.md` | 交接：文档与仓库收尾 |

## 改名时做了什么

- `git mv` 逐个改，**保留文件历史**（GitHub 上显示为 rename，blame 不断）。
- 引用同步改：`04.02-pallas/handoff/README.md` 的窗口表、五份交接书开头的「开窗第一句」绝对路径、`README.md` 与 `04.02-pallas/README.md` 的说明，共 7 个文件。
- 文件名之外的内容一字未动——**只改路径不改正文**，免得把内容改动混进 rename 提交里，看不出它在改名。
- 门禁加了 **G 段**：`git ls-files` 里出现中文、全角字符或空格即阻断，防止以后再长回来。

## 代价与遗留

- **旧提交里的链接会 404**。`git show 861aedf:04.01-vesta/门禁与留痕规则.md` 仍能取到内容，但在 GitHub 页面直接点旧链接就是 404。可接受——本仓没有对外承诺过单篇文档的永久 URL。
- 仓内没有任何软链指向这些文件（改名前后各扫过一遍），本地工作区若有自己建的书签，按上表改一次即可。

## 现行规则

新建文件：**文件名只用 `A-Z a-z 0-9 . _ -`**，中文标题写进文件第一行的 `#` 标题里。要按日期排序就用 `YYYY-MM-DD-` 前缀（现仓内 `docs/` 都是这个形状）。
