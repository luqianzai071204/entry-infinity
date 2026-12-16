# 10-architecture · Vesta 灶神星（架构索引 ei-arch）

> 分类号 **04.01** · Vesta 灶神星 · 档案　｜　规范见 [../10-architecture/CLASSIFICATION.md](../10-architecture/CLASSIFICATION.md)

最小改动：**不新建网关；nginx 仍是唯一入口**。2026-12-10 已按 P0/P1 做小改并落地（见下），`ei-arch` 本身保持只读。

## 文件

| 文件 | 作用 |
|---|---|
| `<srv-dir>/entry-infinity-arch/services.json` | 唯一手写文件：服务 → 端口 / unit / 代码 / 数据。改服务归属只改这里。 |
| `/usr/local/bin/ei-arch` | Python3 标准库 CLI，解析 nginx 配置 + services.json。 |
| `<srv-dir>/entry-infinity-arch/ROUTES.md` | 由 `ei-arch snapshot --write` 生成的当前路由清单。 |
| `/usr/local/bin/ei-put` | 统一文本落盘：stdin -> 去 CRLF/CR -> 原子替换；跨 Windows/Linux 写文件走它。 |

## 常用命令

```bash
# 这个 URL 到底走哪个服务、哪份代码
ei-arch explain /api/pdlm/unified/search?q=test
ei-arch explain https://entryinfinity.xyz/pdlm/

# 改这个服务会波及哪些入口（含鉴权依赖）
ei-arch impact pdlm
ei-arch impact web

# 全部对外入口清单
ei-arch list
ei-arch list --markdown

# 一致性检查：端口 cgroup、发布版本、CR 文件名/内容、路由归属、header 覆盖、检索 owner
ei-arch check
sudo ei-arch check          # 额外跑 nginx -T（只读）

# 重新生成 ROUTES.md
sudo ei-arch snapshot --write

# 入口级验收（需要临时会话 cookie 文件；不要把 cookie 提交到仓库）
sudo ei-verify --cookie-file /tmp/ei-session.cookie

# 发布（替代已冻结的 entry-deploy）
sudo ei-release status
sudo ei-release list
sudo ei-release deploy <release> --cookie-file /tmp/ei-session.cookie   # 必须带非空 cookie；否则切换前 REFUSE
sudo ei-release deploy <release> --allow-degraded                       # 无 cookie 应急；只跑公开用例，state 记 degraded=true
sudo ei-release rollback <release> --cookie-file /tmp/ei-session.cookie

# 统一文本落盘（自动去 CR；可保留 owner/mode 并备份）
ei-put <home>/pdlm/foo.py --owner <user>:<user> --mode 664 --backup < foo.py

# 只读导出 nginx -T（需要 root；Bearer 已脱敏；裸 nginx -T 不再对 desk 放行）
sudo ei-arch dump-nginx
```

## 2026-12-10 已落地

- P0-0：`pdlm_gateway.py\r`、`pdlm_index.py\r` 已移到 `<home>/pdlm/_quarantine-20261210/`。
- P0-2：访问日志增加 `$upstream_addr $upstream_status $request_time`；443 server 与所有带 `add_header` 的 location 都有 `X-EI-Upstream`（共 22 条）。
- P0-3：`ei-verify` 8 条用例全部通过（`/api/pdlm/*`=8100，`/api/search/unified`=8090，`/share/`=8110，`/harness/wake`=8093）。
- P0-4：`/usr/local/sbin/entry-deploy` 已冻结为 `.disabled-20261210`。
- P1-2：`ei-release` 已接管发布；用当前 release 实测 deploy + verify 通过；`--allow-degraded` 是无 cookie 时的显式降级通道。
- P1-3：`<data-dir>/services.json` 已更新为 8 个真实服务，`idle_seconds=1800`。
- P1-5：`share-entryinfinity.service` 的 WorkingDirectory 已对齐 `current/server`。
- P1-6：desk 只读 `sudo -n ei-arch dump-nginx` 与 `sudo -n nginx -t`；裸 `nginx -T` 不再放行；`ei-cli-bridge` 的 token 移到 `/etc/ei-cli-bridge.env`（600 root:<user>）。
- `RELEASE.md` 已更正为 `20261210-qqsearch`；`ei-arch check` 0 FAIL、0 WARN。

## 2026-12-10 18:xx 复核修正

- 安全：`sudoers` 只放行 `sudo -n ei-arch dump-nginx` 与 `sudo -n nginx -t`；裸 `nginx -T` 已实测 DENIED，脱敏输出 Bearer=0。旧 sudoers 备份已移出 `/etc/sudoers.d/`（该目录会被 include，备份本身也是规则）。
- CR：`ei-arch check` 增加内容级 `files.cr-content`；5 个含 CR 的 py 已用 `ei-put` 归一为 LF 并保留备份；以后跨系统写文件统一走 `ei-put`。
- Header：`ei-arch check` 增加 `headers.upstream-coverage`；补齐 18 个带 `add_header` 但缺 `X-EI-Upstream` 的 location；现为 22 条 header、0 缺失。
- 检索：8100 接入 `pdlm_corpus`（`mode=all` 含 corpus）；8090 改为 `pdlm-corpus-client.mjs` 调 8100 `mode=corpus`，`qqsearch.mjs` 已改名为 `.legacy-20261210`；`services.json` 的 `retrieval_owner=pdlm`。
- 发布：`ei-release deploy` 强制非空 cookie；无 cookie 必须显式 `--allow-degraded`，state 记 `degraded=true`，不会伪装 8/8。
- 最终：`ei-arch check` 0 FAIL / 0 WARN；`ei-verify` 8/8 PASS；8090 扁平检索已返回 `qq` 结果。


## 设计边界

- 路由的**唯一事实源仍是 nginx**。`ei-arch` 不复制 location 表，而是每次解析 `/etc/nginx/sites-enabled/entryinfinity.xyz`，所以不会出现“清单和 nginx 各说各话”。
- 服务归属的**唯一事实源是 `services.json`**。端口、unit、代码路径、数据目录只在这里写一次。
- 检索的**唯一 owner 是 8100 `pdlm`**：archive/corpus/memory/chat 都在 `/api/pdlm/unified/search`。8090 只通过 `pdlm-corpus-client.mjs` 调 `mode=corpus`，不再直接读 `qq-archive.sqlite` / `archive.sqlite`。
- `check` 的三方对齐用的是 `ss -tlnpe` 的 cgroup 字段，不是 `systemctl is-active`，也不是 `healthz`。
- `list` / `explain` 里的 `active` 只表示该 location 未退役、有上游；**不表示 HTTP 200**。受保护页面在未登录时通常是 302/401，这是门禁存在的证据，不是链路打通的证据。
- `ei-arch` 本身不写 `/etc`、不写 `<srv-dir>/web-entryinfinity`、不 restart、不 reload；发布与回滚由 `ei-release` 执行，切换前会先跑 `ei-verify`。

## 已知限制

- 正则 location 的匹配顺序按文件顺序模拟；nginx 的完整优先级（尤其是嵌套正则）比这更复杂。当前站点只有 1 条正则（`/monitor/`），够用。
- `include` 进来的 snippet 若新增 location，`ei-arch` 不会解析；`sudo ei-arch check` 会用 `nginx -T` 的 location 计数提示漂移。
- `check` 的发布一致性只比对 `readlink` / `/api/version.json` / `RELEASE.md` 三个来源；`entry-deploy` 已冻结，`state.json` 只作为历史值记录，不再作为当前发布依据。
