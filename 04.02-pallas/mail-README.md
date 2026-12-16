# 主备邮件告警

状态：2026-10-25 已启用，用户确认四封 TEST 邮件全部收到。

## 发件与收件

- 主发：163，备用发件：QQ。
- 当前仅配置用户本轮指定的一个 QQ 收件地址，没有额外抄送地址。
- 两条 SMTP 连接均使用端口465、TLS 1.3，验证服务器证书；收件方无需开启 SMTP 或端到端加密邮件功能。
- 发送服务与 DSH/Node-RED 独立运行，不依赖模型判断是否需要报警。

## 自动行为

- 每分钟处理本机告警队列；既有监控产生故障事件后发信，故障恢复后发送恢复事件。
- 同一持续故障只生成一次告警，不按分钟反复发送。
- 主发连接/认证失败或服务器明确拒收时尝试备用发件。
- 部分收件人已接受时只对其余地址重试。
- 若发送过程中连接中断，不能确认服务器是否已接受邮件，会记录 delivery_uncertain 并暂停自动重发该邮件，等待管理员核查。
- 已得到成功投递确认后的 QUIT 连接关闭错误不会触发备用重复发送。
- 普通失败采用退避重试；原始 SMTP 响应、授权码、会话内容不写入告警邮件或日志。

## 凭据与文件

- `/etc/dsh-ops/smtp.json`：root:root 600，父目录700；包含发件账号和授权码，禁止贴到聊天或复制到普通共享目录。
- DSH、Node-RED 无法读取该文件。它会随 root 专属配置备份保存，未复制到本机。
- `/usr/local/libexec/dsh-mail-transport.py`：主备传输逻辑，不含授权码。
- `<data-dir>/mail-status.json`：内部邮件状态。
- `<data-dir>/mail-queue/`：待发送或待核查邮件。
- `<data-dir>/status.json`：不含凭据的健康摘要，email_enabled 当前为 true。
- `<data-dir>/mail-verification.json`：不含凭据的验收结果。

## 检查与停用

```sh
systemctl status dsh-mail-dispatch.timer --no-pager
sudo cat <data-dir>/mail-status.json
sudo journalctl -u dsh-mail-dispatch --since today
sudo systemctl start dsh-mail-dispatch.service
```

手动 start 会处理已有队列，不会凭空发送新邮件。

暂停发送：

```sh
sudo systemctl stop dsh-mail-dispatch.timer dsh-mail-dispatch.service
```

如需跨重启保持停用，用 disable --now。SMTP配置的 enabled=false 也会阻止发送，但定时器可以继续保留。

## 已完成验收

1. 163 直发到指定收件人。
2. QQ 直发到同一收件人。
3. 在测试进程内模拟主发连接失败，QQ 发出 TEST ALERT。没有停止真实服务，也没有向主邮箱提交错误密码。
4. 163 发出 TEST RECOVERED。
5. 用户确认上述四封均已收到。
6. 离线验证部分拒收重试、投递状态不确定时暂停、成功后的 QUIT 失败不重复发送；没有再发测试邮件。

本轮只完成事件告警及恢复通知，未配置日报、周报、收件箱读取或邮件指令执行。整机断电/完全断网仍需要外部监测方通知。

回滚实现：`sudo python3 /var/backups/dsh-recovery/20261025-mail-failover/rollback.py`。会恢复此前的实现和已有旧配置；如此前没有配置则关闭发送，保留新授权码文件的root权限，防止意外继续发送。
