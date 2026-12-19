# 01.01-polaris · 资产库工装层

> 分类号 **01.01** · Polaris 北极星 · 底座　｜　规范见 [../04.01-vesta/CLASSIFICATION.md](../04.01-vesta/CLASSIFICATION.md)

## 这是什么

资产系统的**机制层**：区域划分与门禁（gate）、规则与规约（CONSTITUTION / RULES）、写入台账（index / registry），以及配套的自测与体检工具。它回答"什么能在哪写、写进去记在哪"，不搬文件本体。

**本仓是归档副本**：现行实装在 `~/02-polaris`，同名脚本，实装侧才有运行态数据。读代码看这里，跑门禁去实装侧。

## 结构

| 路径 | 内容 |
| --- | --- |
| `gate/` | 门禁本体：apply / gate / propose / pin-rules / selftest |
| `tools/` | 体检与登记：check、check-index、doctor、scan、e2e.py、pin-*、rebuild-registry、seed-registry |
| `index/` | 区域与台账索引（JSON） |
| `50_SERVICE/` | 服务侧说明与脚本 |
| `CONSTITUTION.md` `RULES.md` `PROJECTS.md` | 规约与项目登记 |
| `FROZEN.md` | 归档标记（说明本目录为快照） |

体量：48 个文件，脚本 7339 行（PowerShell 20 / Python 17 / Markdown 8 / CMD 2 / VBS 1）。
另有 `linux/` 子树：36 个文件、33 个 Python 共 7806 行，是同一套机制在 Linux 上的**实跑版本**（不是镜像）。

## 怎么跑

Windows + PowerShell 7（`pwsh`）。脚本以自身目录为基准定位，不含绝对路径。

```powershell
pwsh -File gate\selftest.ps1        # 门禁自测，改规则后先跑
pwsh -File tools\doctor.ps1         # 环境体检
pwsh -File tools\check-index.ps1    # 索引与台账一致性
python tools\e2e.py                 # 端到端判定矩阵
```

Linux 侧不用模拟：`linux/` 里是同机制的另一份实现，门禁、审计、索引、心跳都能真跑。
```bash
bash linux/deploy.sh          # 铺到 $HOME/02-polaris，并把 @HOME@ 换成真实家目录
python3 tools/scan_linux.py   # 22 万文件全量索引约 9.5 秒
```
细节见 `linux/README.md`。Windows 侧的 `.ps1` 依旧是 Windows 专用（依赖 ACL 与路径语义），
在 Linux 上只能做语法校验。

## 数据与凭据

- 规则、索引、规约均为纯文本（MD / JSON），**不含令牌、密钥、内网地址**。
- 台账增量、日志等运行态数据不入库；`__pycache__/`、`*.bak*` 已排除。

## 实测

2026-12-16，Ubuntu 24.04 + pwsh 7 静态校验：

- `pwsh` 解析器逐个解析 20 个 `.ps1`：**语法错误 0**。
- `python3 -m compileall` 17 个 `.py`：**全部通过**。顺手修掉 `tools/e2e.py:171` 一处 `\e` 无效转义（`"<windows-temp>\e2e.md"` 加 `r` 前缀），改后 `-W error::SyntaxWarning` 复验 0 告警。
- **未做**：门禁判定矩阵实跑（需 Windows 文件系统与 ACL）。因此本仓不提供通过率或运行截图，不拿静态校验冒充功能验证。

## 相关

- `01.02-vega` — 同属底座，管资产库的检索侧。
- `04.02-pallas` — 另一套门禁，管"能不能推公开仓"，与本目录的门禁各管一段。
- `05.01-canopus` — 内容库本体，不进公开仓。
