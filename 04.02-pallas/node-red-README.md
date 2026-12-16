> 邮件补充：163 主发、QQ 备用已配置并启用，用户确认四封测试邮件全部收到。SMTP 授权码仅存服务器 root 配置；详见同目录 mail-runbook.md。此前文档中“SMTP尚未配置”的描述已由本次配置替代。

# 私网自动化工作台

部署日期：2026-10-25。

## 访问与登录

- 流程编辑器：http://<tailscale-ip>:1880/red/
- 状态面板：http://<tailscale-ip>:1880/dashboard/status
- 认证后的 JSON 摘要：http://<tailscale-ip>:1880/status.json
- 需要先连接同一 Tailscale 网络；未开放公网端口。
- 用户名为 `admin`。独立随机密码只保存在服务器 `/etc/node-red/admin-login.txt`，root:root 600。它不是服务器登录密码，没有交给 DSH。

在自己的终端查看凭据：

```sh
ssh -t <user>@<tailscale-host> "sudo cat /etc/node-red/admin-login.txt"
```

编辑器使用登录页，状态面板使用浏览器的用户名/密码提示；二者使用同一套 Node-RED 凭据。仪表盘 WebSocket 另做 Basic 认证和 Origin 检查。

## 已安装与示例

- Node-RED 5.0.9，使用现有 Node.js 22；没有改动 DSH 的 Node 环境。
- FlowFuse Dashboard 1.34.0：安装的是 Dashboard 2，未安装旧版 node-red-dashboard。
- 已部署「服务器状态示例」流程，每 30 秒读取本机只读健康摘要，展示 8 个卡片：DSH、可用内存、磁盘、备份、恢复验证、邮件状态、更新时间和告警。
- 此流程不执行系统维护、不发送邮件。它可以作为学习 Inject → File → JSON → Function → UI 的起点。
- 暂时关闭编辑器中的软件包安装；可正常修改和部署流程。需要额外节点时由管理员按固定版本安装，避免无目的增加依赖。

## 权限、目录与资源

- 服务账户 `nodered` 无 sudo、无 Docker 权限，不能读取 DSH 凭据或管理账户文件。
- 程序位于 `<srv-dir>/node-red`，root 管理；用户数据 `<data-dir>`，仅服务账户和管理员可访问。
- 工作目录 `<data-dir>/workspace`。
- 设置 `/etc/node-red/settings.js`；哈希和流程凭据加密密钥由 root 专属环境文件注入。勿单独丢弃密钥，否则流程中保存的凭据可能无法解密。
- 使用持久化 context，通常每 30 秒刷盘；正常停服会刷新。突然断电仍可能丢失最近尚未刷盘的状态。
- 内存软阈值 256 MiB、上限 384 MiB，Node 堆上限 192 MiB；适合轻量流程，大文件或大量并发任务需重新评估。

## 备份与恢复

- 已加入每天 03:30 的一致性备份。仅暂停当时正在运行的 DSH/Node-RED，归档后恢复原运行状态。
- 备份包含流程、凭据、context、工作区、设置、环境文件及应用 package.json/package-lock.json。
- 不打包 node_modules/npm 缓存；恢复时需要按 `<srv-dir>/node-red/package-lock.json` 重装软件，再恢复数据权限和仪表盘包链接。
- 恢复仪表盘包链接：`<data-dir>/node_modules/@flowfuse/node-red-dashboard` → `<srv-dir>/node-red/node_modules/@flowfuse/node-red-dashboard`。
- 应用账户和路径应与当前部署一致；恢复后应检查凭据文件权限，重载 systemd，再启动 `node-red.service`。
- 本轮已经验证归档内容、两个应用恢复启动、编辑器/HTTP/Socket 认证和实际卡片数据。自动运行时恢复验证仍主要针对 DSH，不等同于新服务器完整恢复演练。

## rclone 与异地备份

- 已安装 Ubuntu 维护的软件包版本 rclone，并用非敏感样本完成本地加密→解密→内容比对，无网络和上传。
- `/etc/dsh-ops/offsite.example.json` 是目标模板；实际配置为 `/etc/dsh-ops/offsite.json`，默认不存在/关闭。
- rclone 配置预留路径 `/etc/dsh-ops/rclone.conf`；两份配置都应 root:root 600，目录 700。
- 只有显式启用且目标是 `crypt` remote，脚本才复制最近成功备份；采用版本目录、copy 和回读校验，不使用会删除远端文件的 sync。
- `dsh-offsite-backup.timer` 已准备但保持 disabled，尚未选定存储服务、授权账号、生成正式恢复密钥或启用上传。
- 决定异地目的地时，需要同时决定费用、访问权限和独立保存加密恢复密钥的位置。

## 云插件及软件源

- 云助手、云监控 Agent 已存在并 active；已加入本机独立监控，没有重复安装。
- 本地发现 `ACS-ECS-SwapConfig`，已有 4 GiB Swap，没有重复执行插件。
- 这不代表已核实云端监控上报、告警规则或通知渠道；控制台自动化工具本轮无法启动，云侧规则未修改。
- APT 内网镜像曾连接超时。已备份 `/etc/apt/sources.list` 并把 Ubuntu 源改为官方阿里云公共 HTTPS 镜像，保留 Ubuntu 签名校验；更新无警告。没有关闭 Tailscale 防护规则。

## 检查与回滚

```sh
systemctl status node-red --no-pager
cat <data-dir>/status.json
sudo journalctl -u node-red --since today
sudo python3 /var/backups/dsh-recovery/20261025-node-red/rollback.py
```

回滚会停用 Node-RED 和预留的异地任务、恢复此前的 DSH 运维配置；保留 Node-RED 软件、流程、凭据和备份。默认保留修复后的公共 APT 源；只有明确加 `--restore-apt` 才恢复原内网源。

SMTP 发件/收件参数、异地目的地、外部心跳和整机重启演练仍待另行完成。
