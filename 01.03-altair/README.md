# 01.03-altair · 应用级网络分流

> 分类号 **01.03** · Altair 牵牛 · 底座　｜　规范见 [../04.01-vesta/CLASSIFICATION.md](../04.01-vesta/CLASSIFICATION.md)

应用级 / TUN 分流脚本、守护与系统代理回退。

## 这是什么

Windows 侧的**网络分流工装**：把"哪些程序走代理、哪些直连"从手工点开关变成可复现的脚本流程，并在切换失败时能自己退回来。解决的是三个实际问题——TUN 模式与应用级分流共存时的回环/劫持、订阅失效后无人察觉、改错系统代理后断网。

不碰服务器侧的 mihomo 内核配置：那是部署侧的事，本目录只管客户端这一头。

## 结构

分两层：根目录管"分流策略与菜单"，`tun/` 管"TUN 模式下的实验与保险"。

| 根目录 | 用途 |
| --- | --- |
| `route-menu.ps1` / `route-menu.cmd` | 命令行菜单入口与双击启动 |
| `route-lib.ps1` | 分流规则库，菜单调用的底座 |
| `route-apps.json` | 应用规则表（哪些进程走代理） |
| `apply-clash.ps1` | 把规则写入 Clash Verge 并生效 |
| `app-route.ps1` | 应用级分流（ProxiFyre + Clash 配合） |
| `clash-guard.ps1` | 自愈守护：定时检查网络，异常自动恢复 |
| `sub-update.ps1` | 订阅自动探测/更新：按 token 逐域探测接口、校验 YAML、备份后覆盖、重启并验 204 |
| `finalize.ps1` | 开机自启 + 重启内核 + 校验 |
| `sysproxy-restore.ps1` / `sysproxy-backup.json` | 系统代理的备份与回退 |
| `cleanup-clashmi.ps1` | 清理旧客户端残留 |
| `test-apply.ps1` | 端到端走一遍"菜单第 6 项" |

| `tun/` | 用途 |
| --- | --- |
| `fire.ps1` … `fire5.ps1` | 点火与递进验收：开 TUN → 节点/域名直连 → `route-exclude-address` → 完整验收 → 出站绑定物理网卡 |
| `diag.ps1` | TUN 开启后的深度诊断（约 40 秒一轮） |
| `deadman.ps1` | 保险丝：每分钟跑一次，断网自动关 TUN 恢复 |
| `check-tun-cfg.ps1` | 只重启 Verge（TUN 关闭态） |
| `lib-tun.ps1` | 公共函数：状态探查、网关获取等 |

体量：23 个文件、1941 行，PowerShell 19 个（根 10 / `tun/` 9）+ 2 JSON + 1 CMD。

## 怎么跑

Windows + PowerShell 7，需要管理员（改系统代理、动 TUN 适配器、写开机自启）。

```powershell
.\route-menu.cmd                          # 交互菜单，日常入口
pwsh -File .\tun\deadman.ps1              # 保险丝，建议挂计划任务每分钟
pwsh -File .\tun\diag.ps1                 # TUN 出问题时先跑这个
```

Linux 下只能校验语法，不能执行：脚本依赖 Windows 网络栈、Clash Verge 进程与注册表。

## 数据与凭据

- **不含订阅链接与 token**：`sub-update.ps1` 在运行时用正则从 Verge 配置里取当前 token，再逐域探测 `/api/v1/client/subscribe`，不落盘明文。
- `route-apps.json` 是进程名规则表，无个人信息；`sysproxy-backup.json` 是系统代理快照。
- 脚本内的本机地址一律运行时取默认网关（`Get-NetRoute ... NextHop`），不写死网段——这也是本轮从公开仓门禁里改出来的。

## 实测

2026-12-16，Ubuntu 24.04 + pwsh 7：

- `pwsh` 解析器逐个解析 19 个 `.ps1`：**语法错误 0**（含 `tun/` 全部 9 个）。
- **未做**：Windows 实机功能验证。本机是 Linux 服务器，既没有 Clash Verge 也没有 TUN 适配器；跑 `apply-clash.ps1` 反而会改坏这台机器的网络。因此本仓不附"分流成功率"，只保证语法可解析、路径已参数化。

## 相关

- `04.02-pallas` — 公开仓发布门禁；本目录曾有写死的内网网关，就是被它查出来的。
- `02.01-jupiter` / `02.02-mercury` — 服务侧，与客户端分流是两条独立链路，改动互不影响。
- 运行侧分流内核（mihomo）配置不在本仓，属部署侧。
