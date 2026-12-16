# API　·　任何 AI 接入这套系统的唯一说明书

> 本文件是**契约**，不是教程。版本 1.1 ｜ 2026-12-14 ｜ 与 `CONSTITUTION.md` 冲突时以宪法为准。
> 任何模型（本机 / 局域网另一台 / 云主机）、任何 harness（Codex、DeepSeek Harness、Claude、豆包、Antigravity），
> 只要目标里出现 `<content-root>`，就按本文件行事。

---

## 0　一句话

**库里的文件不许你直接动手。** 你只能把"想做什么"发给调度器，由它过门禁、落盘、记账；它说行才执行，说不行就换方案。

```
你（任何 AI） ──> assetcli（唯一接触面） ──> 调度器 8898 ──> 门禁 rules.json ──> 内容库 <content-root>
                                                    └──> gate\changes.jsonl（谁、何时、对什么、结果）
```

绕过 `assetcli` 直接 Write / Move / Delete，不会当场拦你，但下一次审计（`audit`，定时跑）会把这条记成"未走门写入"，写进账本并出现在控制台上。**这就是"不许越过"的实现方式：不靠劝，靠记账。**

---

## 1　60 秒接入

### 在本机（Windows）

```powershell
<install-dir>\50_SERVICE\assetcli.cmd status          # 一句结论：能不能开工、索引/审计/令牌现状
<install-dir>\50_SERVICE\assetcli.cmd find "关键词"    # 找东西（md/txt 有摘要；pdf/epub/docx/代码按文件名）
```

### 在另一台机器上（Linux / macOS / 另一台 Windows）

CLI 是纯标准库 Python，**只需要一个文件**：`<install-dir>\50_SERVICE\bin\assetcli.py`。

```bash
export ASSET_SCHED=http://<本机IP>:8898
export ASSET_KEY=<state\sched.key 的内容>
python3 assetcli.py status
python3 assetcli.py find "预算表"
```

- 调度器默认只听 `127.0.0.1`。要跨机，必须由**人**在本机用 `ASSET_BIND=0.0.0.0` 重起调度器（第 6 节）。
- 本机没有公网入口。云主机要连回来，得先有隧道（Tailscale / ZeroTier / SSH 端口转发），别指望直接打 IP。
- 不在本机时，`log` 与 `doc` 会退回向调度器要数据（`/log`、`/doc`），能读得到；`open`（打开面板）只在本机有意义。

---

## 2　命令表

| 命令 | 用途 | 退出码 |
|---|---|---|
| `assetcli status [--json]` | 现状总览 | 0 / 3（调度器不可达） |
| `assetcli health` | 调度器是否活着 | 0 / 3 |
| `assetcli find "<词>" [--limit N] [--json]` | 检索索引 | 0 |
| `assetcli write --target <库内相对路径> --file <本地文件> \| --text "<内容>" --reason "<≥15字>"` | 写/改（propose+apply 一步） | 0 写成 / 4 没写成 / 5 落盘失败 |
| `assetcli put --src <本地目录> --dest <库内目录> [--include "*.ps1"] [--exclude] [--dry-run] --reason "<≥15字>"` | **整目录入库**：按门禁上限分批提案、逐件落盘；被拦的批自动拆成单件重试 | 0 全成 / 4 有被拦 / 5 有失败 |
| `assetcli propose --target <路径[,路径]> --intent create\|update --reason "<≥15字>"` | 只问不写，拿令牌 | 0 ALLOW / 4 非 ALLOW |
| `assetcli apply --token <t> --target <p> --file\|--text\|--base64` | 用令牌落盘（两段式用） | 0 / 5 |
| `assetcli delete --target <p> --reason "<≥15字>"` | 弃置（进 TRASH，不真删） | 0 / 4 / 5 |
| `assetcli move --target <p> --dest <p2> [--intent rename]` | 搬移/改名 | 0 / 4 / 5 |
| `assetcli owner --proposal <id> --by "<人>"` | **人**确认 OWNER 提案（delete/move 前置） | 0 / 2 |
| `assetcli audit [--snapshot] [--json]` | 查"未走门写入" | 0 干净 / 5 有违规 |
| `assetcli log --type changes\|sched\|watch\|heartbeat\|ocr -n 20` | 看账本 | 0 / 2 |
| `assetcli doc constitution\|status\|entry\|lessons\|rules\|api` | 读文档 | 0 / 2 |

**退出码是唯一的机器判据**，不要从中文输出里猜：

- `0` 成功 / ALLOW
- `2` 参数或人确认问题（OWNER 待确认、日志类型不对）
- `3` 调度器不可达 / 找不到 key —— 不是你的事，去叫人起服务
- `4` 门禁没放行（DENY 或需要人确认）—— **换方案，不要改规则让自己通过**
- `5` 落盘失败 / 审计发现违规

---

## 3　判定之后怎么办

| 判定 | 含义 | 你该做什么 |
|---|---|---|
| `ALLOW` | 门禁放行 | 直接 apply / write 落盘 |
| `OWNER` | 只有人能做（delete / move / rename，或超限批量） | **停手**。写进 `sessions\` 自己那份待办，等人确认 |
| `DENY` | 规则禁止（硬禁区、敏感扩展名、单次文件/体积超限） | 换目标、换方式、分批；仍不行就写进 sessions 说明为什么做不成 |

硬禁区（谁都写不进，包括你）：`_PRIVATE`、`_REGISTRY`、`TRASH`、`03_工具与环境`、`07_设备与系统`；以及任何位置的 `.env/.key/.pem/.pfx/.p12/.jks/.token/.keystore/.kdbx`。
唯一免门的地方：`<install-dir>\_REGISTRY\sessions\`（只新建自己那份 `.md`，只追加，不改别人）。

---

## 4　HTTP 接口（不想用 CLI 时）

本机 `http://127.0.0.1:8898`，全部要 `X-Asset-Key`（`state\sched.key`），除 `/health`：

```
GET  /health                          -> {ok, pid, uptime_s, root, port, bind}
GET  /status                          -> 总览 JSON（doctor / index / audit / tokens…）
GET  /find?q=<词>[&zone=<区>]          -> 命中列表
GET  /log?type=changes&n=20           -> 最近日志（changes|sched|watch|heartbeat|ocr）
GET  /doc?name=constitution           -> 文档正文（constitution|status|lessons|rules|api）
POST /propose {agent,intent,targets[],reason}
POST /owner   {proposal,by}
POST /apply   {agent,token,target,content|content_base64|move_to}
POST /audit   {snapshot?}             -> 慢（全量 160 s+），别用短超时判死
POST /watch   {}                      -> 跑一次索引自更新
```

每个 `POST` 都会在 `state\sched.jsonl` 落一行 `{"ev":"req","path":…,"peer":"来源IP","agent":"…"}`——**事后能查出是谁、从哪台机来的。**

---

## 5　硬性禁止

1. 不用 Write/Edit/Move-Item/Remove-Item 直接改 `<content-root>` 里的东西。
2. 不删文件。要弃置就走 `assetcli delete`（进 TRASH，可回溯）。
3. 不改 `rules.json` / 宪法 / 门牌让自己通过。
4. 不把 `sched.key` 写进任何会进 git 的文件。
5. 不在 `audit` 期间改被钉住的机制文件（`tools\pin-system.ps1` 会随之失效）。

---

## 6　跨机接入（需要人做一次）

```powershell
# 1) 停旧实例，带绑定量重起（0.0.0.0 = 所有网卡；仍然要 key）
Get-CimInstance Win32_Process -Filter "Name='pythonw.exe'" |
  Where-Object { $_.CommandLine -match 'sched\.py' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
$env:ASSET_BIND='0.0.0.0'
Start-Process '<python>\pythonw.exe' -ArgumentList '<install-dir>\50_SERVICE\scheduler\sched.py' -WindowStyle Hidden

# 2) 只在"专用网络"放行 8898（别开公用网络）
New-NetFirewallRule -DisplayName "AssetSystem Scheduler 8898" -Direction Inbound -Protocol TCP `
  -LocalPort 8898 -Action Allow -Profile Private

# 3) 验证绑定
(Invoke-RestMethod http://127.0.0.1:8898/health).bind      # 应为 0.0.0.0
```

远程机器上只需要 `assetcli.py` + `ASSET_SCHED` + `ASSET_KEY`。

**风险**：`0.0.0.0` 意味着同网段任何人都能敲 8898。只有 key 挡着。公用 Wi-Fi 下不要开；不用时改回 `127.0.0.1` 重起。

---

## 7　出问题先看这三样

```powershell
<install-dir>\50_SERVICE\assetcli.cmd health                  # 服务活着吗
Get-Content <install-dir>\50_SERVICE\state\sched.jsonl -Tail 20   # 刚才那次请求发生了什么
<install-dir>\50_SERVICE\asset.cmd check                      # 机制自身有没有走形
```

再不行：`pwsh -NoProfile -File <install-dir>\_REGISTRY\tools\doctor.ps1`，它给一句"能不能开工"。

---

## 8　变更

| 日期 | 版本 | 改了什么 |
|---|---|---|
| 2026-12-14 | 1.0 | 首版：命令表、退出码、HTTP、判定处置、跨机接法；同批加了 `/log`、`/doc`、`ASSET_BIND`、请求来源 IP 记账、索引构建互斥锁 |
| 2026-12-14 | 1.1 | 加第 9 节（ClashGuard 镜像单列 `mirror_changes`）与第 10 节（工程区提到 code，`.exe`/密钥仍拒）；`asset.cmd selftest` 成为真子命令 |
| 2026-12-14 | 1.2 | 新增 `put`（整目录入库，免 42 次 write）；**第 9 节的镜像豁免撤销**——归因证伪；审计不再有目录例外，假阳性改从根上修：基线时间戳取**扫描开始**时刻 |
---

## 9　已撤销的例外：网络分流工具包（2026-12-14 13:5x 更正）

曾经有一段例外：`20_WORK\23_草稿\网络分流\05_工具包\` 被判为"ClashGuard 计划任务每分钟镜像、不走门"，审计把它从违规里拆出来单列 `mirror_changes`。

**这段归因是错的，已撤销。** 证据三条：

1. `<workspace>\clash-guard.ps1` 里没有任何写资产库的代码（搜 `个人资产库|23_草稿` 零命中）。
2. 那 8 个文件在 `gate\changes.jsonl` 里**每份都有 `applied` 记录**，作者是走门的 AI（另一个窗口在登记网络分流工程）。
3. 文件 mtime 停在 13:26:35，之后再没变过；真是每分钟镜像，就不会停。

真正的原因是**基线时间戳取的是扫描结束时刻**：基线扫描要跑 20–40 s，扫描期间发生的合规写入，其 `applied` 时间早于基线 ts，于是被判"未走门"。修法是把基线 ts 改成**扫描开始**时刻（`audit_writes.ps1`），从根上消掉这种假阳性，而不是给某个目录开口子。

**现在的口径**：审计没有任何目录例外，`violations` 就是全部。看到"未走门"，只有两种可能——真绕过，或者有人在扫描窗口里手改文件。

**教训**（T71 已按此更正）：把噪声归因给"某个后台任务"，必须有日志或代码证据；"这个任务存在且很频繁"不算证据。

## 10　工程区为什么允许写代码

`20_WORK\21_工程\{entry-infinity,chat-infinity,dsh,site,design,设定集}` 的 `max_tier` 是 **code**：`.py/.js/.ts/.ps1/.json/...` 都能写，`.exe/.dll/.zip/.apk` 仍 **DENY**，密钥类（`.env/.key/.pem/...`）任何位置 **DENY**。
理由很实在：AI 在这些目录里就是要写代码；如果连 `.py` 都要人去点一次确认，它就会绕开系统直接改文件——那才是这套制度真正的失败方式（T70）。

`20_WORK\22_工具`（工具目录）仍是 **safe**：脚本必须人点头，因为那里的东西以后会被执行。
