# Release 20261216-show1

当前线上 release：`20261216-show1`（`/opt/web-entryinfinity/current` 指向它，2026-12-16 22:58:47 切换）。
上一版：`20261216-type1`。机器上只保留三个 release（`20261216-dualview`、`20261216-type1`、`20261216-show1`），12-18 存储清理时把更早的删了。

流水细节见 `04.02-pallas/deploy-history/state.json`，原始日志在服务器 `/var/log/ei-release.log`。

## 2026-12-16 三次切换

| 时间（UTC+8） | release | 结果 | 说明 |
| --- | --- | --- | --- |
| 22:29:19 | `20261216-dualview` | ok（8 项全过） | 首次带 cookie 的完整部署；此前 22:28:36 那次因 `version.json` 没切过来自动回滚 |
| 22:42:04 | `20261216-type1` | degraded（4 过 4 跳） | 没带 session cookie，受保护检查被跳过 |
| 22:58:47 | `20261216-show1` | degraded（4 过 4 跳） | 同上；仍是当前版本 |

> `degraded` 不等于失败：是说"页面能起来，但需要登录才能验的那 4 项没验"。补验方式见下方「校验方式」。

## 2026-12-10 审计修正（仍然有效）

- 实际服务 unit 是 `web-entryinfinity.service`，不是 `entry-infinity.service`。
- 发布入口是 `ei-release`；`entry-deploy` 已冻结为 `.disabled-20261210`。
- `/api/pdlm/*` 的前端入口是 nginx `^~ /api/pdlm/`，上游 `127.0.0.1:9102`（隧道到三亚本机）；云端 8100 只是断链备份，改 8090 不影响这条路径。
- `share-entryinfinity.service` 的 WorkingDirectory 已对齐 `current/server`。

## 服务状态口径（2026-12-19 实测）

八项在主站注册表里，但 systemd 的 `enabled` 与 `active` 不是一回事，别拿 `disabled` 当故障：

| 服务 | unit | active | enabled | 为什么是这样 |
| --- | --- | --- | --- | --- |
| 主站 | `web-entryinfinity.service` | active | enabled | 常驻 |
| DSH | `dsh-web.service` | active | enabled | 注册表标 `idle`：空闲 30 分钟自动停机，访问 `/harness/` 再拉起 |
| 监控 | `entry-monitor-shim.service` | active | enabled | 常驻 |
| 书库 | `calibre-web.service` | active | **disabled** | 由 `calibre-wake.socket`（enabled）按需唤醒，`ei-calibre-idle.timer` 回收；service 故意不 enable |
| 文档库 | `pdlm-gateway.service` | **inactive** | **disabled** | 云端 8100 是备份链路，主链路是隧道 9102；备份未启用属正常 |
| 分享 | `share-entryinfinity.service` | active | enabled | 常驻 |
| 网关 | `agent-gate.service` | active | enabled | 常驻 |
| CLI 桥 | `ei-cli-bridge.service` | active | enabled | 常驻，端口 8096；与 12-18 记录的"下线 ei-chat"不是同一个东西（全机无 `ei-chat` unit） |

## 校验方式

```bash
# 版本是否真的切过来了（degraded 部署也要查这条）
curl -s http://127.0.0.1:8090/api/version.json

# 受保护项需要登录态，用 ei-release 带 cookie 复核
ei-release verify --cookie-file <cookie.txt>

# 八项是否按注册表活着
curl -s http://127.0.0.1:8090/api/services | head
```

## 回滚

`ei-release rollback <release>`，或手动把 `<srv-dir>/web-entryinfinity/current` 切回旧目录后重启 `web-entryinfinity`。
机器上只剩三个 release，回滚范围就是这三个；更早版本需要从备份恢复。
