# klio — 过程库（只记过程，不判对错）

## 这是什么

一套个人资产库（二十二万文件）要能长期自己管自己，缺的不是索引，是**过程记录**：
三天前为什么把这两百个文件挪走、那次门禁为什么放行、某个决定是在哪一轮对话里形成的。
索引只能回答"现在有什么"，回答不了这些。

klio 就是那本台账：**只记发生过什么、什么顺序，不判断该不该**。删掉它，Polaris 照常跑——
事实永远以 `01.01-polaris`（工装）和内容库的 git（内容 + 账）为准，klio 是哑巴档案室。

三路来源，按可信度从高到低：

1. **声明式**：`klio step "把 888 个归档残留删了"` —— 干活的那个自己写，最准；
2. **自动式**：`asset` 命令壳每次调用后自动落一条，覆盖所有经 Polaris 的动作，不依赖记性；
3. **回捞式**：`klio ingest` 扫 AI 会话的 `trajectory.jsonl`，把已经发生的对话补录进来
   （有就抓，没有就明说没有，不编）。

## 结构

```
05.02-klio/
├── klio.py            单文件实现（859 行）：领号 / 记步 / 封存 / 检索 / 回捞 / 回收
├── bin/klio           两行包装，exec python3 klio.py（保证任何目录下都能调）
└── (运行时生成) data/traces/<trace_id>/
    ├── events.jsonl   过程流水（已脱敏）
    ├── note.md        收尾必写：目标 / 做法 / 结果 / 为什么
    └── index.json     摘要：窗口、来源、关联的 Polaris trace、封存状态
```

一条 trace 的生命周期：`new`（跟 Polaris 领号）→ 若干 `step` → `seal`（写 note.md）→
`gc`（原始流水 7 天转 gzip，90 天后只留 note + index）。

几个刻意的约束：

- **不判对错**：没有"批准/驳回"字段。审批是 Polaris 门禁的事，klio 只抄一遍事实。
- **单字段 600 字、单 trace 5000 事件**：防爆。超出只留计数，不让一条 trace 撑爆磁盘。
- **脱敏在写入前**：口令、token、私钥、AK 一律打码，原始值不落盘；落盘前还会把
  `$HOME` 开头的长路径归一成库内相对路径。
- **改名兼容**：旧环境变量 `CLIO_*` 自动映射成 `KLIO_*`（2026-12-16 从 clio 改名），
  老脚本不用改。

## 怎么跑

只依赖 Python 3 标准库，不需要装包。

```bash
cp -r 05.02-klio "$HOME/05.02-klio"      # 或直接从仓里跑
export PATH="$HOME/05.02-klio/bin:$PATH"

klio new --label 窗口C          # 领号，开一条 trace
klio step "扫全库索引，22 万文件 9.5 秒" --cmd "python3 tools/scan_linux.py" --exit 0
klio seal --note "目标…做法…结果…"   # 收尾必须写，否则这条 trace 不算完
klio list -n 20                 # 最近 20 条
klio show last --events         # 看最后一条的全部流水
klio grep "归档清理" -n 20        # 跨全部 trace 搜（别的 AI 按线索倒查用）
klio ingest --source all        # 回捞 AI 会话轨迹（增量）
klio gc --days 7 --keep 90      # 压缩 / 清理
```

全部命令见 `klio.py -h`。

## 数据与凭据

- **不含任何凭据**：脚本里没有 token、口令、私钥；写入前主动脱敏，凭据值不落盘。
- **数据不进版本库**：`data/`、`state/` 已在 `.gitignore` 里。本机实测 377 条 trace、
  756 个文件、24,301 条事件，合计 16 MB，都是过程文本。
- **路径不写死**：库根取 `klio.py` 所在目录；Polaris 的 trace/流水/CLI 路径取
  `KLIO_AS_TRACE`、`KLIO_AS_LEDGER`、`KLIO_AS_CLI` 环境变量，默认值由 `Path.home()` 推出。

## 实测

2026-12-18～19 在 lu（Linux，Python 3.12）实测：

| 项 | 数字 |
| --- | --- |
| 已积累 trace | 377 条（含 756 个文件 / 24,301 条事件 / 16 MB） |
| 回捞覆盖 | 会话语料 `trajectory.jsonl` 增量抓取，按文件行号记进度（`state/ingest.json`） |
| 检索 | `klio grep` 跨全部 trace 全文搜，几百条 trace 即时返回 |
| 回收 | `gc` 把 7 天前原始流水转 gzip，90 天后删 events 留 note |

已知局限：它只记过程，不做索引也不做去重；同一次工作如果既走了 `asset` 又走了
`klio step`，会有两条描述同一件事的记录——这是有意的冗余，方便从任一侧倒查。

## 相关

- `01.01-polaris`（工装）：门禁、索引、心跳的真身；klio 记的 trace id 由它发号。
- `01.01-polaris/linux/`：Linux 侧运行副本，`paths.py` 里的 `KLIO` 指向本库。
- 内容与账（书库 + `00_ATLAS`）：事实来源，klio 不参与判定。
- 脱敏规则见 `klio.py` 顶部 docstring 与 `redact()`（口令、token、私钥、AK 打码）与 `extract_paths()`（路径归一）。
