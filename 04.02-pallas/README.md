# 04.02-pallas · 运维注册与部署历史

> 分类号 **04.02** · Pallas 智神星 · 档案　｜　规范见 [../04.01-vesta/CLASSIFICATION.md](../04.01-vesta/CLASSIFICATION.md)

> 邮件补充：163 主发、QQ 备用已配置并启用，用户确认四封测试邮件全部收到。SMTP 授权码仅存服务器 root 配置；详见同目录 mail-runbook.md。此前文档中“SMTP尚未配置”的描述已由本次配置替代。

> 补充：Node-RED 已纳入每天备份和本机监控，备份时会短暂停止当时运行的 DSH 与 Node-RED。应用访问、软件依赖恢复、rclone 和回滚方式详见同目录 node-red-runbook.md。

# DSH 自动备份与监控说明

实施日期：2026-10-25，时间均按北京时间安排。

## 已启用

| 任务 | 周期 | 行为 |
|---|---|---|
| dsh-backup.timer | 每天 03:30 | 短暂停止 DSH，归档后立即启动，验证 HTTP 恢复，再安全解压并逐文件核对 SHA-256 |
| dsh-restore-verify.timer | 每周日 04:15 | 将最近一次成功备份解压到临时目录，使用独立、断网的 DSH 进程验证启动与浏览器认证 |
| dsh-monitor.timer | 每分钟 | 检查 DSH、Tailscale 在线状态、内存、磁盘、负载、异常重启、OOM、备份与恢复时效 |
| dsh-mail-dispatch.timer | 每分钟 | 处理本机告警队列；未配置 SMTP 时不联网、不发送 |

日历定时器设置 Persistent=true，错过的计划会在后续启动时补执行。备份与恢复验证共用排他锁，避免并发操作。监控和邮件发送分别使用自己的锁。

每日备份会中断当时正在 DSH 中执行的任务。当前小数据量下生产服务约十余秒恢复；归档阶段设有 90 秒停服预算，超时会失败并尝试恢复 DSH。恢复验证不停止生产服务，使用独立网络命名空间，不能调用外网模型，也不能访问生产数据目录。

## 数据与权限

- 自动备份目录：`/var/backups/dsh-auto`，root:root 700。
- 备份包含 DSH 会话、凭据、工作区、管理公钥、SSH 与 DNS 配置、防火墙、运维脚本及相关 systemd 单元。
- 备份含 API 凭据、SSH 主机密钥；仅保留在服务器 root 专属目录，没有自动复制到本机或云端。
- 每份备份保存 `snapshot.tar.gz` 与 `manifest.json`；成功状态在 `<data-dir>/backup-last.json`。
- 保留最近 7 份，以及最近 4 个自然周各一份。只清理自动备份专属目录中的匹配记录，不清理此前的手动恢复点。
- 备份总预算 8 GiB，源文件安全阈值 1 GiB；达到预算时停止新增并产生失败告警，保留已有恢复点。超过两天的未完成归档会在后续备份中清理。
- 运行时恢复验证记录：`<data-dir>/restore-last.json`。当前验证覆盖解压、校验、服务启动和认证，不代表已逐条执行全部历史任务或完成整机恢复。
- 脚本为 root 管理，DSH 仍是独立无 sudo 账户，不需要为了备份或监控提升 DSH 权限。

## 查看状态与人工运行

DSH 和普通账户可读取不含凭据的状态摘要：

```sh
cat <data-dir>/status.json
systemctl list-timers 'dsh-*' --no-pager
```

管理员可执行：

```sh
sudo systemctl start dsh-backup.service
sudo systemctl start dsh-restore-verify.service
sudo systemctl start dsh-monitor.service
sudo cat <data-dir>/backup-last.json
sudo cat <data-dir>/restore-last.json
sudo journalctl -u dsh-backup -u dsh-restore-verify -u dsh-monitor --since today
```

不要把备份包或 `/etc/dsh-ops/smtp.json` 的内容贴到聊天或发送邮件。

## 告警与邮件

- DSH 不可用、Tailscale 不在线等通常连续两次检查后报警；DSH 启动前 180 秒及受控备份维护窗口会抑制误报。
- 可用内存低于 200 MiB 或负载超过 CPU 核数两倍，持续五次检查后报警。
- 磁盘达到 80%、备份超过 26 小时、恢复验证超过 8 天、10 分钟内三次异常重启、OOM 等会进入告警状态。
- 同一持续故障只产生一次打开事件，恢复时产生一次恢复事件；事件日志滚动保留约 5 MiB。
- 邮件队列为 root 专属，最多 200 条；启用后不会发送超过一周的积压事件。发送失败退避重试；部分收件人拒收时只重试未接受的地址。
- SMTP 示例：`/etc/dsh-ops/smtp.example.json`；实际配置路径为 `/etc/dsh-ops/smtp.json`，必须 root:root 600、父目录 700。
- SMTP 仅支持 TLS 465 或 STARTTLS 587，验证服务器证书。告警正文只含检查项、主机名、时间及异常/恢复状态，不含会话、密码、令牌或原始日志。
- 当前未提供发件邮箱、授权码、收件地址，SMTP 保持关闭。仅完成了不联网的逻辑测试；需用户回来后配置并验证真实收发。
- 当前没有外部心跳监测，整机断电或完全断网时无法靠本机发送告警。

## 启动与存储优化

- 启动辅助程序同时验证 Tailscale 状态为 Running、返回有效 tailnet IPv4 且地址实际存在于 tailscale0。
- 最多等待约 45 秒；未就绪时以失败状态退出，不回落到 127.0.0.1。systemd 每 15 秒重试，取消启动频率封锁。
- 已停用 Docker、docker.socket、containerd、CUPS/打印浏览和 Avahi；保留软件包、停止的 Kuma 容器及其数据，不做卸载或 Docker prune。
- 已清理可重新下载的 APT 缓存约 760 MiB。
- systemd 日志预算：持久日志 200 MiB、运行时日志 50 MiB、保留最多 30 天，尽量为系统盘留出 1 GiB。
- 不自动删除用户会话、工作区、模型产物或手动备份；这些数据增长由磁盘与备份阈值报警。

## 回滚及待办

本轮配置变更前的备份及原服务启用状态位于 `/var/backups/dsh-recovery/20261025-operations`。

```sh
sudo python3 /var/backups/dsh-recovery/20261025-operations/rollback.py
```

回滚会停止并禁用本轮新增定时器、恢复之前的启动与日志配置、恢复精简前的服务状态；保留备份与监控数据。回滚前先确认没有备份或验证任务正在执行。

仍需用户决定或参与：发件/收件邮箱及授权码、真实邮件测试、异地备份位置及独立保存的加密恢复密钥、外部心跳监测目的地、整机重启和 Tailscale 故障救援演练。本轮没有修改密码、云安全组、计费产品或执行整机重启。

## 这是什么

**运行与发布档案柜 + 公开仓门禁**：部署历史、部署归档清单、应用/文档/邮件/验证记录、以及那个决定"能不能推公开仓"的脚本。想查"哪天部署了什么、上次怎么回滚、这次为什么被门禁拦"，看这里。

## 结构

| 文件 | 内容 |
| --- | --- |
| `tools/prepublish-check.sh` | **发布门禁**：A 凭据文件名 / B 密钥内容 / C 内网地址与个人路径 / D 体积上限（单文件 5MB / 单模块 3MB / 全仓 50MB）/ E 运行态与临时文件 / F 模块六段结构 / G 文件名只用可打印 ASCII |
| `tools/path-audit.sh` | **路径引用审计**：把全部 Markdown 反引号里的路径分七类（仓内 / 服务器 / 本机 / HTTP 路由 / 占位 / 目录前缀 / 未知），未知项才可能是笔误 |
| `tools/smoke-all.sh` | **全仓语法冒烟**：`node --check` / `bash -n` / `py_compile` 逐文件过一遍（`03.01-titan` 为上游原件，跳过） |
| `deploy-history/state.json` / `deploy-archives.md` | 部署流水（当前版、上一版与历史动作）与归档包清单 |
| `apps-verification.json` / `document-verification.json` / `mail-verification.json` / `verification.json` | 各面验证记录 |
| `services.json` | 部署侧服务台账（端口/单元/健康判据）——**只登记站点面 8 项**；云端另有 44 个 timer（含系统自带）与 `mihomo`、`gall` 等运维面单元不入册，实时数以 `systemctl list-units` 为准 |
| `node-red-README.md` / `mail-README.md` / `files-and-documents-README.md` | 三个子系统的说明 |

体量：19 个文件 / 约 106K（含 `tools/` 三个脚本、`handoff/` 五份交接）。

## 怎么跑

```bash
bash 04.02-pallas/tools/prepublish-check.sh              # 提醒模式，退出码 0 = 可推
EI_GATE_STRICT=1 bash 04.02-pallas/tools/prepublish-check.sh   # 严格模式，F 段也阻断
bash 04.02-pallas/tools/path-audit.sh                    # 路径审计；加 --list-unknown 看明细
bash 04.02-pallas/tools/smoke-all.sh                     # 全仓冒烟，末行给出三类计数与失败数
```

当前基线（2026-12-19 实测）：门禁 `提醒 0 项`；路径审计 `仓内 66 / 服务器 30 / 本机 63 / 接口 34 / 占位 34 / 前缀 98 / 未知 45`；冒烟 `JS 80 / Shell 83 / Python 85，失败 0`。

未知项不是笔误——绝大多数是服务器运行期资产（`/ei-*.css`、`sherpa.aar`、`cpp/llama.cpp`）与本仓不入库的二进制；另有一批是 `app/.../Xxx.kt` 这种缩写路径和交接书里指向**别的仓**的路径（`02-polaris/docs/STATUS.md`、`00_ATLAS/gate/changes.jsonl`）。

> 口径修正：改名之前这份审计报的是「仓内 44 / 未知 21」，比现在少。原因是旧脚本用 `git ls-files` 直接喂 `xargs grep`，而 10 个中文文件名默认被转成八进制转义，`grep` 打不开这些路径又静默失败——**那 10 篇文档当时根本没被扫到**。现在 `git -c core.quotepath=false ls-files -z | xargs -0` 才扫全，所以数字变大是补上了漏项，不是新增问题。

已挂 `.githooks/pre-push`（`git config --local core.hooksPath .githooks`），`git push` 自动跑，不通过直接拦下。

## 数据与凭据

- 门禁只**读**文件内容做判定，不上传、不联网、不留日志。
- 档案本身已脱敏：内网地址、个人主目录、令牌文件名一律不出现（否则会被自己的 C 段拦下）。

## 实测

2026-12-16：

- 门禁自身跑通：当前仓 **A–E 全通过、F 段提醒 0 项、退出码 0**。
- 有效性验证：改名后曾发现 F 段枚举正则仍是 `^[0-9]{2}-`，对新目录名静默失效（"永远通过却什么都不查"），已改为 `^[0-9]{2}\.[0-9]{2}-`，改后立刻正确列出 13 个模块。
- 真实拦截记录：C 段查出 `tun/diag.ps1` 等脚本里写死的内网网关，已改为运行时取默认网关；A 段查出的令牌文件名类文件已排除入库。

## 相关

- `04.01-vesta` — 门禁 F 段的判据（六段名）与分类规范都源自那里。
- 所有模块 — 推送前都要过这道闸。
