# 11-ops-config · Pallas 智神星

> 分类号 **04.02** · Pallas 智神星 · 档案　｜　规范见 [../10-architecture/CLASSIFICATION.md](../10-architecture/CLASSIFICATION.md)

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
