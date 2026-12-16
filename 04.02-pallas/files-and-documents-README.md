# 文件上传、文档解析与网页文件管理

日期：2026-10-26。

## 入口

- DSH：https://<tailscale-host>/；原 http://<tailscale-ip>:3000/ 保留。
- 文件管理：https://<tailscale-host>:8444/；无需 DNS 的原地址 http://<tailscale-ip>:3923/ 保留。
- 设备都需要连接 Tailscale。当前 Windows 电脑已为该主机名增加单独的 DNS 定向规则，不改变其他域名；其他设备使用 HTTPS 域名时需要启用 Tailscale DNS。

文件管理用户名为 `files`，使用独立随机密码，不是服务器或 Beszel 密码。在自己电脑终端查看：

```powershell
ssh -t <user>@<tailscale-host> "sudo cat /etc/copyparty/admin-login.txt"
```

请勿将密码贴回聊天。

## 日常使用

1. 直接将 PDF、Word、Excel 或 PPT 拖入 DSH 对话，也可以使用其官方附件入口。
2. 对 DSH 说：“用本地文档解析器读取这个文件，再回答我的问题。”
3. 若通过文件管理器上传，服务器文件位于 `<srv-dir>/文件名`。让 DSH 读取该路径即可。
4. 让 DSH 把需要下载的结果保存到 `<srv-dir>`，然后在文件管理器下载。

调用方式：

```sh
dsh-document '<srv-dir>/文件.docx' --json
dsh-document '<srv-dir>/文件.pdf' --json --offset 200 --lines 200
```

默认返回 200 行；每次最多 500 行。支持 PDF、DOCX、PPTX、XLSX、TXT、MD、CSV，单文件转换限制 8 MiB，时间上限 60 秒。扫描版 PDF 不保证提取文字，未部署联网 OCR。

## 已部署与验证

- 使用 DSH 已内置的官方通用附件上传，不保留不兼容的 dsh-file-upload 社区插件。
- Microsoft MarkItDown 0.1.9 独立安装在 <srv-dir>/markitdown/venv，未改系统 Python 依赖。解析命令不继承模型密钥环境，并对转换进程设置资源上限。
- 添加 server-document-reader 技能，DSH 官方文件系统技能加载器会发现该指引。
- Copyparty 1.20.26 使用独立无 sudo 的用户；只共享 <srv-dir>，未共享 DSH 主目录、凭据或备份。
- 共享目录初始限额 256 MiB、4000 个文件，单次上传文件上限 100 MiB，并保留至少 2 GiB 磁盘空间；不会自动删除用户文件。文件管理上传限额与文档转换 8 MiB 限额不同。
- TXT 上传下载及匿名读取限制已验证；DOCX、PDF、XLSX、PPTX 合成文档都完成实际 HTTP 上传、下载哈希核对和 DSH 用户环境的内容提取验证。
- 浏览器控制工具无法启动，未实际点击验收浏览器拖拽界面；官方上传组件已在现有 DSH 中提供。

本地转换不消耗模型 API 额度；让 DSH 理解、总结文档仍按其原有模型设置计费。

## 备份延期

用户要求备份明天继续：未启用 Windows 本地拉取计划，未下载服务器备份到本机；新加密导出定时器已停用。服务器原有每日备份保留。加密密钥和拉取脚本已准备在 <backup-dir>/auto-pull，但备份自动化尚未完成。
