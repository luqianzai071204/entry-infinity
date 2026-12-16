# 50_SERVICE —— 资产库服务层

这个区回答一个问题：**人不开口的时候，这套系统靠什么活着。**

以前只有 `_REGISTRY\tools\` 里的一堆脚本，谁用谁自己拼命令。现在这里放三样东西：

| 目录/文件 | 作用 |
|---|---|
| `asset.cmd` | **中性启动器**。有 pwsh 7 就用它，没有就用系统自带的 powershell 5.1。计划任务只认它。 |
| `asset.ps1` | **门面**。`status / heartbeat / doctor / check / find / inbox / propose / serve`，一个入口。 |
| `bin\heartbeat.ps1` | **心跳**。doctor + 各探针 → `state\status.json`，一行历史进 `state\heartbeat.jsonl`。 |
| `state\` | 运行时产物，**不进 git**，删了会自动重建。 |

## 怎么用

```bat
<install-dir>\50_SERVICE\asset.cmd status          :: 现在怎样（读快照，秒回）
<install-dir>\50_SERVICE\asset.cmd heartbeat       :: 立刻采一次（约 3 s）
<install-dir>\50_SERVICE\asset.cmd doctor          :: 开工前自检
<install-dir>\50_SERVICE\asset.cmd check           :: 全库周检（约 50 s）
<install-dir>\50_SERVICE\asset.cmd find "守门模型"  :: 反查东西叫什么
<install-dir>\50_SERVICE\asset.cmd inbox           :: 收件箱积压 + 最老一件等了几天
```

## 计划任务（已在跑）

| 任务名 | 时间 | 做什么 |
|---|---|---|
| `AssetLibrary-Heartbeat` | 每天 08:30 | `asset.cmd heartbeat`（约 3 s，跑完退出） |
| `AssetLibrary-WeeklyCheck` | 每周一 09:00 | `asset.cmd heartbeat -Full`（含 14 项周检，约 60 s） |

两个任务都设了工作目录 `<content-root>`、超时 15 分钟、`StartWhenAvailable`（错过就补跑）。
**它们不常驻**：跑完就退，不占内存、不占显存。

查询状态：

```powershell
Get-ScheduledTask -TaskName 'AssetLibrary-*' | Select TaskName,State
Get-ScheduledTaskInfo -TaskName 'AssetLibrary-Heartbeat' | Select LastRunTime,LastTaskResult
```

## 为什么服务层不放在 `_REGISTRY`

`_REGISTRY` 是 `hard_deny_prefix`，判定顺序在 scope 之前——给它开写口子等于废掉这道保护。
服务代码是"可改的工程"，规则是"不该随便动的地基"，两者混在一起，早晚有人为了改服务而改规则。
所以新开一个顶级区 `50_SERVICE`，gate 里对应 scope `svc`（actions: create/update，max_tier: code）。

## 已知边界

- `asset.ps1` 只做分发，不改任何业务逻辑；退出码沿用被调用工具（0/1/2/3），不自己发明。
- `state\status.json` 是**快照**，不是实时值。看时间戳，超过 48 小时说明计划任务没跑。
- 面板（P3）还没做。`asset.cmd serve` 会提示"面板还没装"——这是有意的，先让心跳跑稳再说。
- 心跳写 `state\` 属于"内部工具直写"，和 `build.py` 写索引同类；**外部 AI 仍必须走 gate 提案**。

## 调度器（2026-12-13）

`scheduler\sched.py`：只绑 127.0.0.1:8898 的 HTTP 服务，标准库实现，把 propose/apply/audit/watch/find
收成五个接口，供云端模型调用；也是这台机器上唯一会写 `state\sched.jsonl` 的入口。

```powershell
asset.cmd sched start | stop | status | key
```

- 计划任务 `AssetLibrary-Scheduler` 每 10 分钟跑一次做保活：端口已占则打印 `already running` 退出 0，可安全重复跑。
- key 在 `state\sched.key`，请求头 `X-Asset-Key`；它区分"随手一写"和"知道自己在做什么"，不是权限边界。
- 单飞锁：写操作串行，避免两个 agent 同时提案+消费令牌。
- 处理异常一律回 500 + traceback：空响应最难查（客户端只看到 connection reset）。

配套：`_入口.md` 与 `30_OUTPUT\31_交付\工程\调度器使用说明-20261213.md`。

## 人看的面板（panel\panel.py，127.0.0.1:8899）

```
<install-dir>\50_SERVICE\asset.cmd serve 8899      # 前台起，Ctrl+C 停
```

计划任务 `AssetLibrary-Panel` 每 10 分钟保活。七个页签：概览 / 能做什么 / 日志 / 查东西 / 读文档 / 决策链 / 上手教程。
**只读**：不改文件、不签发令牌。写操作只能走 CLI 或直接调调度器。

## AI 用的 CLI（bin\assetcli.py，包装 assetcli.cmd）

```
assetcli.cmd status | health | find <词>
assetcli.cmd propose --intent create --target "库内相对路径" --reason "≥15 字"
assetcli.cmd apply   --token <id> --target "…" --file <本地文件>|--text "…"
assetcli.cmd write   --target "…" --file <本地文件> --reason "…"     # propose+apply 一步版
assetcli.cmd put     --src <本地目录> --dest "库内目录" --reason "…"  # 整目录入库，见下
assetcli.cmd audit [-Snapshot] | watch | log --type changes|sched|watch|heartbeat|ocr -n 20
assetcli.cmd doc constitution|status|entry|lessons|rules | open
```

### 整目录入库：`put`（2026-12-14，阶段 AJ）

"把一批文件搬进库"是常态动作，以前只能一个文件一次 `write`——42 个文件就是 42 次提案，调用方几乎一定会只读最后一条退出码，中间被拦的没人处理；反过来整批一次提案，又会因为一个 `.zip`/`.reg` 整单 DENY、看不出谁卡住。

```
assetcli.cmd put --src "<tmp>\网络分流工具包" --dest "20_WORK\23_草稿\网络分流\05_工具包" \
                 --include "*.ps1,*.json,*.yaml" --reason "登记网络分流工具包，来源 <doc-dir>"
assetcli.cmd put --src … --dest … --dry-run      # 只看会写哪些，不提案不落盘
```

行为：按 `rules.json` 的 `limits`（默认 50 个 / 20 MB）分批提案 → 逐件 `apply` 落盘；某批判非 ALLOW 就**自动拆成单件重试**（`--no-split` 关掉，回到同进同退）。文本按 UTF-8 传，非 UTF-8 自动走 base64，二进制不会在客户端被"替换字符"改写。

退出码仍是唯一判据：`0` 全成 / `4` 有被拦（看结尾的清单）/ `5` 有落盘失败。被拦的判 `OWNER` 才给人签（`assetcli owner`），判 `DENY` 签字无效——换可回溯格式或由人直接搬。

CLI 自己**不写文件**：它请求调度器（8898），调度器再向门禁（gate）要令牌。DENY 就什么都不落。
key 从 `state\sched.key` 读，或用环境变量 `ASSET_KEY` 覆盖；调度器地址用 `ASSET_SCHED`。

## 单实例

调度器在 Windows 上禁用了 `SO_REUSEADDR`：第二个实例会直接报 `already running` 退出，不会出现两个进程抢同一端口、pid 对不上的情况。

## 人确认通道（delete / move / rename）

这三个动作在 `rules.json` 里是 `owner_only_actions`，永远判 OWNER。判完不会自己变令牌——必须人在终端确认：

```
<install-dir>\50_SERVICE\assetcli.cmd owner --proposal 20261213-174040-jboh --by "你的名字"
```

确认后 24 小时内一次性令牌可用：

```
assetcli.cmd apply --token <id> --target "旧路径" --move-to "新路径"   # 搬移/改名
assetcli.cmd apply --token <id> --target "旧路径"                      # 弃置，进 TRASH
```

`delete` 不真删：落到 `TRASH\<yyyyMMdd-HHmmss>-<理由前 24 字>\<原相对路径>`，能原样放回去。
`move` 要求新旧路径**都**在令牌 targets 里（gate 两边都判），目标已存在一律拒绝覆盖。

## 正式验收（e2e）

```
<install-dir>\50_SERVICE\asset.cmd e2e          # 约 5 分钟，62 例，10 组
<install-dir>\50_SERVICE\asset.cmd e2e --keep   # 保留测试文件，排障用
```

覆盖：基线指纹（rules / 宪法+门牌 / 机制代码 / check）、判定矩阵（可写区 ALLOW，来源/归档/私密/穿越/绝对路径/gguf/exe/.env DENY，delete/move 判 OWNER）、令牌生命周期（缺/伪/过期/指纹不符/复用全拒，正常落盘 sha 对得上）、弃置与搬移（TRASH 落点、双目标消费、覆盖拒绝）、审计抓门外直写、索引增量、调度器单实例与鉴权、面板六接口与穿越拒绝、五个计划任务、收尾（走门清场 + 令牌作废 + 基线重建）。

报告落 `_REGISTRY\reports\e2e-<时间>.json`；退出码 0 全过 / 1 有失败 / 2 调度器没起来。
**注意**：跑的过程中不要改被钉的文件（宪法、门牌、机制代码），否则会多出假 FAIL——这是第三次跑踩到的。

## 保洁（bin\gc.py，随每日心跳跑）

三件事，全是搬家或压缩，**没有一处真删**：

| 做什么 | 为什么 | 落到哪 |
|---|---|---|
| 令牌归档 | `approvals` 只增不减，`check` 只看"未消费"，脏了也报干净 | `gate\data\approvals-archive\YYYYMM\` |
| 日志轮转 | `sched.jsonl` / `heartbeat.jsonl` / `changes.jsonl` 会无限长 | `state\archive\`、`gate\data\archive\`（gzip） |
| 弃置区与收件箱统计 | TRASH 只统计不处置（宪法：只移动不删除） | `state\trash.json`、`state\gc.json` |

阈值在文件开头 `LIMITS`：日志 1–5 MB，已消费令牌留 2 天、过期令牌留 1 天。想先看会发生什么：

```bat
<python>\python.exe <install-dir>\50_SERVICE\bin\gc.py --dry
```

**冷热差已经抹平**（2026-12-14）：`trash_report` 改走 `os.scandir`，用 DirEntry 自带的 stat，不再对 1.6 万件逐个 `os.stat`。同一份 TRASH：210 s → 1.9 s，数字一字不差。

## 索引分层（`_REGISTRY\index\build.py`，2026-12-14）

旧的 `EXT = ('.md','.txt')` 只收 markdown，7 万份文件里只有 2,150 条进索引（3%），"查东西"搜不到 PDF、EPUB、设定集。现在是三层：

| 层 | 收什么 | 花不花模型 | 条数 |
|---|---|---|---|
| A | md/txt，命中"交接/方案/报告/README/清单/阶段"等关键词 | 是，4B-Q8 写一句话摘要 + 标签 | 454 |
| B | md/txt 的其余部分 | 否，只留路径与元信息 | 1,379 |
| C | pdf / epub / mobi / azw3 / doc(x) / xls(x) / ppt(x) / csv / html，以及硬禁区之外的代码与配置 | 否，只登记名字 | 10,633 |

合计 **12,466 条**，`files.jsonl` 2.86 MB。覆盖率按"能读的文档"算是全的：PDF 157、EPUB 在内共 268 份文档类全部按名字可搜；剩下十万多份是 png（1.95 万）、无扩展名的工具源码（1.8 万）、XML/BIN/SMALI/CLASS/PYC 这类解包残留，本来就不是"查资料"的对象。

排除规则同时收紧：`_baas_system32_quarantine`、`uv\cache`、`sdists-v9`、`__pycache__` 一并剪掉（这些里面有一万多份包缓存），否则索引里九成是别人的代码。

**扫描速度**：`collect()` 从 `os.walk` + 逐个 `os.stat` 换成 `os.scandir` 递归（stat 由目录枚举一并给出）。全库 13.6 万条目：7–8 分钟 → **8.3 秒**，整轮构建 10.6 秒。索引每 10 分钟自更新从"追着跑"变成"随手跑"。

**查得到的两条路**：面板「查东西」和 `assetcli.cmd find` 都读 `files.jsonl`，`path` / `s` / `tags` 一起匹配。面板此前只匹配 `summary` 字段而索引里写的是 `s`，等于摘要根本搜不到（只能靠路径），2026-12-14 一并修掉。

## 机制层镜像（bin\mirror.ps1，随周检跑）

内容有自己的位置，机制只有一份——C 盘掉了，宪法、门禁、决策链、git 历史一起没。所以只镜像机制：

- 源 `<install-dir>` → 目标 `<mirror-dir>\AssetSystem`（865 文件 / 35.6 MB，`robocopy /MIR`）
- 排除 `state`（运行时 pid、日志、快照，恢复后自动重建；带过去只会制造假状态）与 `__pycache__`
- 清单写 `<mirror-dir>\manifest.json`（时间、文件数、体积、robocopy 返回码）
- **镜像必须在内容库之外**：放进 `<content-root>` 会被写入审计当成"未走门写入"，第一天就报错

### 恢复演练（2026-12-14，已做过一次）

1. `robocopy <mirror-dir>\AssetSystem <tmp>\restore-test\AssetSystem /MIR` → 619 文件 / 34 MB；
2. 用正本里的裁判校验副本：`pwsh -File <install-dir>\_REGISTRY\tools\verify-system.ps1 -Root <tmp>\restore-test\AssetSystem` → **指纹 38 条，一致 38 / 不一致 0 / 缺失 0**；
3. 在副本里跑门禁自检：`pwsh -File <tmp>\restore-test\AssetSystem\_REGISTRY\gate\selftest.ps1` → **19/19**。

结论：控制面能脱离原路径独立成立。还没演练的是"内容库也跟着换盘"——那一步只需要改 `gate\rules.json` 的 `root` 并重跑 `pin-rules` + `selftest` + `check`。

### 独立裁判 `tools\verify-system.ps1`

`.system.sha256` 以前只有 `check` 的 §16 会读，离开这台机器就没人能判。新增的 `verify-system.ps1 -Root <任意副本>` 用同一份清单重算，输出"一致/不一致/缺失"并给退出码（0 一致 / 1 偏离）。它不读 `rules.json`、不碰库，只回答"这份机制层还是不是原来那份"。

## 后台任务体检（静默之后的眼睛）

静默化的代价是失败没人看得见。所以心跳把五个任务的 `last` / `rc` 写进 `status.json` 的 `tasks` 字段，面板「概览」渲染成一张表，并把 Windows 的返回码翻译成人话：

| rc | 人话 | 该不该管 |
|---|---|---|
| 0 | 成功 | 不用 |
| 267009 | 正在运行 | 不用 |
| 267011 | 尚未运行过 | 新建任务时正常 |
| 2147946720（`0x800710E0`） | 已在运行（拒绝新实例） | 不用，常驻服务每 10 分钟都会出现这条 |
| 其他 | 原样返回码 | 要查 `state\*.log` |

面板「概览」现在是九张卡：写入审计 / 文件索引 / 索引自更新 / 收件箱 / 令牌 / 登记区 / 正式验收 / **弃置区**（多一行"≥180 天 N 件 / X MB（只报不删）"）/ **后台任务**。

## 静默执行（不弹黑框）

五个计划任务都不该在你的桌面上闪窗口，现在它们是这样跑的：

| 任务 | 动作 | 为什么这样跑 |
|---|---|---|
| `AssetLibrary-Panel` | `pythonw.exe "…\panel\panel.py" 8899` | `pythonw` 没有控制台，进程类型上就不产生窗口 |
| `AssetLibrary-Scheduler` | `pythonw.exe "…\scheduler\sched.py"` | 同上；端口被占时第二个实例自己退出 |
| `AssetLibrary-IndexWatch` | `pythonw.exe "…\index\watch.py" --once` | 同上；`build.py` 子进程带 `CREATE_NO_WINDOW` |
| `AssetLibrary-Heartbeat` | `wscript.exe //nologo "…\bin\hidden.vbs" "cmd /c …\asset.cmd heartbeat"` | `wscript` 是 GUI 宿主，`hidden.vbs` 以隐藏方式起 cmd 并**等待**它跑完 |
| `AssetLibrary-WeeklyCheck` | 同上，参数换成 `heartbeat -Full` | 同上 |

要点三条：

1. **`hidden.vbs` 会等待并回传退出码**（`sh.Run(cmd, 0, True)` → `WScript.Quit rc`）。不等待的话任务会秒报 `rc=0`，把失败洗成成功。
2. **Python 里起子进程必须带 `creationflags=0x08000000`（CREATE_NO_WINDOW）**。父进程换成 `pythonw` 之后，子进程若不带这个标志会自己再开一个新控制台——弹窗只是从任务层挪到了子进程层。`sched.py`、`watch.py` 已改。
3. **静默之后必须靠超时兜底**：`IgnoreNew` 之下一个卡死实例会让后面每轮都"合法地不启动"。现有上限：IndexWatch 15 min、Heartbeat 20 min、WeeklyCheck 60 min；`watch.py` 另给 `build.py` 900 s 超时，超时记 `rc=124`。

想确认任务在不在跑、有没有留下尸进程：

```
Get-ScheduledTask -TaskName 'AssetLibrary-*' | Get-ScheduledTaskInfo | Select TaskName,LastRunTime,LastTaskResult
Get-CimInstance Win32_Process | ? { $_.CommandLine -match 'watch\.py|build\.py|heartbeat' }
Get-Content <install-dir>\50_SERVICE\state\status.json      # 心跳最后一次快照
Get-Content <install-dir>\50_SERVICE\state\watch.json       # 索引最后一次增量（sec/rc）
```

`asset serve 8899` 仍是**前台**控制台（故意保留输出，人按需用）；要常驻请依赖 `AssetLibrary-Panel` 任务。

### 启动器两种传参方式（`bin\hidden.vbs`）

```
:: ① 单参数：整条命令行交给 cmd / wscript 去解释（AssetLibrary 心跳/周检用这种）
wscript.exe //nologo hidden.vbs "cmd /c <install-dir>\50_SERVICE\asset.cmd heartbeat"

:: ② 多参数：第一个是程序，其余是它自己的参数（不再经过 cmd，最稳）
wscript.exe //nologo hidden.vbs "C:\Program Files\PowerShell\7\pwsh.exe" -NoProfile -File <workspace>\clash-guard.ps1
```

**别写** `cmd /c "C:\Program Files\…\pwsh.exe" -File …`：`/C` 后紧跟引号时 cmd 会剥掉首尾引号，路径被拆坏，任务报 `rc=1` 却什么都没执行（T50）。
`ClashGuard`（每 1 分钟）与 `bsk-daemon-foreground`（登录）现在也走这个启动器。

另外两个（当前均为 Disabled，将来启用也不会闪窗）：

| 任务 | 原动作 | 现动作 |
|---|---|---|
| `EntryInfinity-OffsitePull` | `pwsh.exe -File …pull-backup.ps1`（登录/定时拉备份） | `hidden.vbs "…\pwsh.exe" -NoProfile -NonInteractive -File …\pull-backup.ps1` |
| `DSH-Cost-Alert-Daily` / `-Logon` | `powershell.exe -WindowStyle Hidden -File <workspace>\check-cost.ps1` | `hidden.vbs "…\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File <workspace>\check-cost.ps1` |

`AliyunECS-Renew-*` 与 `ControlCenter` 保持原样：前者是 `-WindowStyle Hidden` 的续费提醒，弹的是**消息框**（内容本身就是要你看的），控制台早已不可见；后者以 `ServiceAccount` 跑在会话 0，桌面根本看不到。

## 人和 AI 的入口（桌面）

`~/Desktop/资产库·从这里开始.md` —— 人的指路牌，也是 AI 被指到桌面时的第一落点。
它**不在指纹里**，可以随便改；权威永远是 `_REGISTRY\CONSTITUTION.md`。
## 一个 AI 从零接入（2026-12-14，阶段 AI）

**契约只有一份**：`<install-dir>\_REGISTRY\API.md`（已被 `pin-system` 钉进指纹，改它会 FAIL）。里面是命令表、退出码、HTTP 接口、跨机接法、出问题看哪里。

三条不再改的规矩：

- **检索只查不建。** `/find` 传 `--no-refresh`，索引新鲜度归 `IndexWatch`（每 10 分钟）与 `assetcli watch`。以前检索会在请求里跑一次 build，分钟级，超时后返回空；CLI 又把它说成"没找到"，退出码还是 0 —— 冷启动演练踩到的第一个坑（T65）。
- **失败必须长得像失败。** `ok:false` → `exit 5`；鉴权 401/403 → `exit 3` 并指出 key 位置（T67）。
- **快照自报年龄。** `status.json` 由心跳写（现在每 3 小时），`/status` 会现算索引并带 `status_age_s`，CLI 在"结论/体检"后标"X 小时前的快照"（T66）。

## 跨机接入（手机、平板、另一台电脑）

```powershell
<install-dir>\50_SERVICE\asset.cmd lan on      # 写 state\bind.txt=0.0.0.0 并重启调度器
<install-dir>\50_SERVICE\asset.cmd lan status  # 看当前绑定与本机地址
<install-dir>\50_SERVICE\asset.cmd lan off     # 回只听本机
```

- `lan on` 会在输出里打印一条防火墙命令（`New-NetFirewallRule … -LocalPort 8898 -Profile Private`），**需要你自己以管理员身份跑一次**；系统不替你弹 UAC。
- 另一台机器上只要两个东西：`50_SERVICE\bin\assetcli.py` 与
  `ASSET_SCHED=http://<本机IP>:8898`、`ASSET_KEY=<state\sched.key 的内容>`。
- `log` / `doc` 在本机取不到时自动向调度器要（`GET /log`、`GET /doc`，都要 key），所以跨机也能看账本和宪法。
- 每个 `POST` 都会在 `state\sched.jsonl` 里留一行 `{"ev":"req","peer":"来源IP","agent":"…"}`——事后能分辨"And 这台机器上谁在动"。

**实测（2026-12-14）**：`192.168.x.x:8898` 经 LAN IP 跑通 `health`/`status`/`find`/`doc api`/`log`；错误 key → `exit 3`。云主机仍连不回来：本机没有公网入口，得先有隧道（Tailscale 类）。

## 新窗口的三条命令

```
<install-dir>\50_SERVICE\asset.cmd doctor          # 能不能开工
<install-dir>\50_SERVICE\assetcli.cmd status       # 现状（索引现算、快照标年龄）
<install-dir>\50_SERVICE\assetcli.cmd find "关键词" # 找东西（约 2 秒）
```

`asset.cmd selftest` 现在是真的子命令（以前只能直接调 `gate\selftest.ps1`，`asset.cmd selftest` 会打印用法并 exit 0 —— T69）。
