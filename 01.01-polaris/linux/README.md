# polaris — Linux / POSIX 运行侧

## 这是什么

同目录上一级（`01.01-polaris/`）是 Windows 侧的 polaris：PowerShell 入口 + 门禁 + 索引。
这一层是**同一套机制在 Linux 上的运行副本**，因为两边差异太大（路径分隔符、systemd 替代计划任务、
`pwsh` 换成 `python3`、`robocopy` 换成 `rsync`），此前这些文件从未入库，机器一坏就没了。

它解决的问题是：**一个 22 万文件的个人资产库，谁改了什么、能不能改、改了有没有记账**。
门禁在这套系统里不是抽象概念，是四个具体动作：

1. **提案**（`gate/propose.py`）：要说清改哪些路径、为什么；
2. **签发一次性令牌**（`gate/pin_rules.py` + `rules.json` 指纹）：规则一改，旧令牌全失效；
3. **应用**（`gate/apply.py` / `gate/ownermove.py`）：带令牌才动文件，动完写流水；
4. **审计**（`tools/audit_writes.py`）：每天对比基线，找出「变了但没记账」和「没了但没记账」。

## 结构

```
linux/
├── paths.py              全系统唯一路径出处（SYS 工装 / LIB 内容 / ATLAS 账），其余脚本不许自己拼路径
├── deploy.sh             把这棵树铺到目标机，并把 @HOME@ 换成真实家目录
├── gate/                 门禁：propose → 令牌 → apply → 流水
│   ├── gate.py           命令行入口（提案/签发/应用/自检）
│   ├── gate_core.py      规则加载、指纹校验、路径校验、流水追加
│   ├── propose.py        生成提案（目标路径 + 理由 + 影响面）
│   ├── pin_rules.py      规则指纹重钉（改规则必须重钉，否则令牌全部作废）
│   ├── apply.py          消费令牌执行写入
│   ├── ownermove.py      同一卷内的搬移（算 sha256、拒 .git 与 00_ATLAS）
│   ├── selftest.py       门禁自检（不碰真实库，在临时目录跑一遍全流程）
│   └── rules.json        规则：内容根、保护区、可写区、体积阈值
├── tools/                运维工具（都只读或只写派生数据）
│   ├── scan_linux.py     全量文件名扫描 → index/files-linux.jsonl + data/units-linux.json
│   ├── rebuild_registry.py  用扫描结果重建 registry.json（保留治理字段，旧单元标 stale）
│   ├── audit_writes.py   每日审计：变更/消失有没有记账
│   ├── accept_deletes.py 一次性追认历史删除（写一条 owner_maintenance 记录）
│   ├── doctor.py         环境体检（写目标权限、库根可写、单元状态）
│   ├── epub_salvage.py   EPUB 抢救（损坏包尽量保住可读部分）
│   ├── e2e.py            端到端冒烟（门禁全流程 + 索引 + 心跳）
│   └── undo_moves.py     搬移回滚
├── index/                检索层
│   ├── build.py          摘要索引（Tier A 文档一句摘要 + 标签；无模型时写标题+首段兜底）
│   ├── watch.py          增量监视（10 分钟一轮，撞锁就跳过）
│   ├── content_build.py  正文层（PDF/EPUB 抽文本、页图渲染）
│   ├── content_search.py 正文检索
│   ├── ocr_queue.py / ocr_drip.py   OCR 排队与滴灌式处理
│   ├── nav.py / nav_book.py        目录导航与单书导航页
│   ├── dup_scan.py       重复文件扫描
│   └── page_render.py    页图渲染
└── service/              常驻
    ├── bin/heartbeat.py  心跳：把索引/审计/门禁/服务/磁盘写成一份 status.json
    ├── bin/gc.py         垃圾回收（会话、旧索引、临时件）
    ├── bin/trash_purge.py 回收站过期清理
    ├── bin/assetcli.py   命令行客户端
    ├── panel/panel.py    只读面板（8899）
    └── scheduler/sched.py 调度器
```

## 怎么跑

这棵目录是**模板**：里面所有本机路径都写成 `@HOME@`（家目录占位符），`deploy.sh` 负责替换。

```bash
bash deploy.sh                 # 默认铺到 $HOME/02-polaris
bash deploy.sh /opt/polaris    # 或者指定位置
```

铺完先改一件事：`gate/rules.json` 的 `root` 指向你的内容库，然后：

```bash
python3 tools/scan_linux.py                  # 全量文件名索引（本机 22 万文件约 9.5 秒）
python3 tools/rebuild_registry.py --dry-run  # 先看登记总账会变成什么样
python3 tools/audit_writes.py -Snapshot      # 建基线（第一次必须跑）
python3 tools/audit_writes.py                # 之后每天跑，干净时退出码 0
python3 service/bin/heartbeat.py --full      # 一次体检，结果写到 service/state/status.json
```

门禁自己的全流程自检（不动真实库）：

```bash
python3 gate/selftest.py
python3 tools/e2e.py
```

## 数据与凭据

- 本目录**不含任何凭据**：没有 token、口令、私钥、订阅地址。审批令牌在运行时由 `gate/pin_rules.py` 签发，写进 `00_ATLAS/gate/`，不入库。
- 不含内容数据：书库、PDF、图片都在内容库里，这里只有代码。
- `paths.py` 是唯一路径出处：`SYS` 取本文件所在目录，`LIB` 取 `gate/rules.json` 的 `root`，`KLIO` 可用环境变量 `KLIO_ROOT` 覆盖。想搬机器只改 `rules.json` 一处。
- 摘要模型：默认不启用（Linux 上纯 CPU 跑 1.7B-Q4 实测约 0.25 token/s，一条摘要要几分钟），没有模型时自动退化成「标题 + 首段」兜底摘要；要真跑模型设 `EI_SUMMARY_SERVER=1` 并给 `EI_LLAMA_SERVER` / `EI_SUMMARY_MODEL`。

## 实测

2026-12-19 在 lu（Linux，ext4，与内容库同盘）实测：

| 动作 | 结果 |
| --- | --- |
| `scan_linux.py` 全量扫描 | 221,606 个文件，9.5 秒，悬空路径 0 |
| `rebuild_registry.py` | 78 个单元、221,606 文件、26.51 GB |
| `audit_writes.py` 扫描 | 47,035 个文件（受保护写区 + 账区），0 变更 0 消失 |
| `accept_deletes.py` | 一次追认 893 条历史删除（886 条在归档区），之后审计回到 0 |
| `index/build.py` 增量 | 11,872 条索引、Tier A 563 份摘要有内容 |
| `heartbeat.py --full` | 7 秒出结果，索引过期按 24h/72h 三档报警 |

已知局限，写在这里免得别人踩：

- 索引过期不判死：`24h` 内 OK、`24–72h` WARN、超 `72h` BAD，但心跳本身不负责重建；
- 摘要层只覆盖 Tier A（`.md` / `.txt`），其余格式只登记名字，正文要靠 `content_build.py` 单独建；
- 审计只覆盖 `rules.json` 里声明的写区和账区，写区之外的目录改动不会被记账。

## 相关

- 上一级目录 `01.01-polaris/`：同一套机制的 Windows 版本（`*.ps1`）。
- `04.02-pallas/tools/prepublish-check.sh`：本仓自己的发布门禁（凭据名/密钥内容/内网地址/体积/运行态/结构/文件名 ASCII）。
- `04.02-pallas/tools/path-audit.sh`：全仓路径引用体检（仓内/服务器/本机/接口/占位符各多少条）。
- `03.02-ceres/`：测试电池，`sh test/run-all.sh` 一把跑完。
- 机制的口径与边界：`01.01-polaris/CONSTITUTION.md`、`RULES.md`、`API.md`。
