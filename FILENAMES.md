# 中文文件名对照表

仓里有 **10 个**中文文件名。它们是历史产物，**不改名**（改名会让本地 `05.01-canopus` 的软链、`ei-arch` 的解析结果与历史提交里的链接同时错位），但对外引用时容易踩编码坑，这里给一份对照与绕法。

## 对照

| 路径 | 建议的 ASCII 写法（仅用于 URL / 脚本引用，不改文件） | 内容 |
| --- | --- | --- |
| `03.03-mars/docs/2026-12-11-OCR-TTS选型实测.md` | `2026-12-11-ocr-tts.md` | 端侧 OCR 与朗读引擎选型实测 |
| `03.03-mars/docs/2026-12-11-q3收尾与断网清单.md` | `2026-12-11-q3-offline-checklist.md` | Q3 收尾与断网可用性清单 |
| `03.03-mars/docs/2026-12-11-三语朗读落地.md` | `2026-12-11-tts-3lang.md` | 三语朗读落地记录 |
| `03.03-mars/docs/2026-12-11-朗读接入与OCR同批对比.md` | `2026-12-11-tts-ocr-compare.md` | 朗读接入与 OCR 同批对比 |
| `04.01-vesta/门禁与留痕规则.md` | `gate-and-trace-rules.md` | 公开仓门禁判据与留痕约定 |
| `04.02-pallas/handoff/W1-目录改名.md` | `handoff-w1-dir-rename.md` | 交接：目录改名批次 |
| `04.02-pallas/handoff/W2-云端流量可观测.md` | `handoff-w2-traffic.md` | 交接：云端流量可观测 |
| `04.02-pallas/handoff/W3-本机补齐.md` | `handoff-w3-local.md` | 交接：本机补齐项 |
| `04.02-pallas/handoff/W4-AI编排选型.md` | `handoff-w4-orchestration.md` | 交接：AI 编排选型 |
| `04.02-pallas/handoff/W5-文档与仓库收尾.md` | `handoff-w5-docs.md` | 交接：文档与仓库收尾 |

## 引用时的坑

- **`git ls-files` 默认会把中文名转成八进制转义**（`"04.02-pallas/handoff/W1-\347\233\256..."`）。要按原样输出得加参数：
  ```bash
  git -c core.quotepath=false ls-files
  ```
- **脚本里别用正则匹配中文名**：`grep -P '[\u4e00-\u9fa5]'` 在部分 locale 下匹配不到（本机实测 0 命中），改用 Python 或 `LC_ALL=C.UTF-8`。
- **URL 引用**（GitHub 页面）会自动百分号转义，点得开；但手写 Markdown 链接时建议直接粘中文，不要自己拼 `%E9%97%A8` 这类转义，容易错一位。

## 要不要以后统一改成 ASCII

不建议现在动。真要动，一次性做：`git mv` 全部 10 个 → 同一提交里改所有引用 → 本地 `05.01-canopus` 的软链同步 → 跑一遍 `04.02-pallas/tools/path-audit.sh` 确认没有新增未知项。半途改一半，比不改更糟。
