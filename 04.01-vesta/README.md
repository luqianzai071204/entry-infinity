# 04.01-vesta · 架构索引（ei-arch）

> 分类号 **04.01** · Vesta 灶神星 · 档案　｜　规范见 [CLASSIFICATION.md](CLASSIFICATION.md)

最小改动：**不新建网关；nginx 仍是唯一入口**。2026-12-10 已按 P0/P1 做小改并落地（见下），`ei-arch` 本身保持只读。

## 文件

| 文件 | 作用 |
|---|---|
| `<srv-dir>/entry-infinity-arch/services.json` | 部署面台账：服务 → 代码路径 / 数据目录 / 静态归属。仓内镜像见本目录 `services.json`（路径已脱敏）。 |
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
- 台账分两份、各写一件事，**不要互相抄**：
  - **启停与端口**的唯一源是主站读的注册表 `<data-dir>/services.json`（8 项，带 `prefix` / `activation` / `unit` / `port`），仓内镜像 `04.02-pallas/services.json`；
  - **代码路径与数据目录**的唯一源是本目录的 `services.json`（12 项，`nginx` / `web-static` / `chatapp` / `dsh-boot` 这些不进主站注册表的也在里面）；
  - 判据：问「这个服务现在该不该活着、在哪个端口」查 04.02；问「它的代码和数据在哪」查这里。
- 检索的**唯一 owner 是 8100 `pdlm`**：archive/corpus/memory/chat 都在 `/api/pdlm/unified/search`。8090 只通过 `pdlm-corpus-client.mjs` 调 `mode=corpus`，不再直接读 `qq-archive.sqlite` / `archive.sqlite`。
- `check` 的三方对齐用的是 `ss -tlnpe` 的 cgroup 字段，不是 `systemctl is-active`，也不是 `healthz`。
- `list` / `explain` 里的 `active` 只表示该 location 未退役、有上游；**不表示 HTTP 200**。受保护页面在未登录时通常是 302/401，这是门禁存在的证据，不是链路打通的证据。
- `ei-arch` 本身不写 `/etc`、不写 `<srv-dir>/web-entryinfinity`、不 restart、不 reload；发布与回滚由 `ei-release` 执行，切换前会先跑 `ei-verify`。

## 已知限制

- 正则 location 的匹配顺序按文件顺序模拟；nginx 的完整优先级（尤其是嵌套正则）比这更复杂。当前站点只有 1 条正则（`/monitor/`），够用。
- `include` 进来的 snippet 若新增 location，`ei-arch` 不会解析；`sudo ei-arch check` 会用 `nginx -T` 的 location 计数提示漂移。
- `check` 的发布一致性只比对 `readlink` / `/api/version.json` / `RELEASE.md` 三个来源；`entry-deploy` 已冻结，`state.json` 只作为历史值记录，不再作为当前发布依据。

## 这是什么

全仓的**架构档案柜**：分类规范、路由清单、服务台账、认证契约四份权威文档放一处，谁要查"这个项目叫什么号、服务走哪个路由、认证怎么约的"，只看这一个目录。

它不是代码，是**判据**——其它模块的 README、目录名、门禁规则都以这里的文件为准。

## 结构

| 文件 | 内容 |
| --- | --- |
| `CLASSIFICATION.md` | **分类体系 v2.0 权威规范**：七类目、15 个项目、子分类号规则、命名纪律、取号流程、迁移批次 |
| `CODENAME.md` | v1.0 旧代号体系的**废弃指针**（约 25 行），只留废止理由与翻历史的命令 |
| `ROUTES.md` | 路由清单，自动生成：入口路径 → 上游服务 |
| `services.json` | 部署面台账：代码路径、数据目录、绑定地址、单元名（启停与端口口径以 `04.02-pallas/services.json` 为准，文件头 `status: reference-only` 即此意） |
| `AUTH-CONTRACT.md` | 认证契约：Cookie 形态、令牌哈希、会话生命周期 |

体量：6 个文件 / 52K。

## 怎么跑

不用跑，全是文档与一份 JSON 台账。校验方式：

```bash
python3 -c "import json;json.load(open('04.01-vesta/services.json'))"   # 台账 JSON 合法性
bash 04.02-pallas/tools/prepublish-check.sh                            # 门禁会对照本目录规范
```

## 数据与凭据

- 台账只写端口、单元名、路由前缀，**不写域名、不写 IP、不写令牌**。
- `AUTH-CONTRACT.md` 描述机制（scrypt / 签名 Cookie / SHA-256 哈希），不含任何实际密钥或口令。

## 实测

2026-12-16：

- `services.json` JSON 解析：**通过**。
- 规范自洽性：门禁 A–E 段全通过、F 段按本目录的六段要求逐个模块核对，13 个模块已补齐、剩 0 项。
- 交叉核对：`CLASSIFICATION.md` 表 B 的 15 行与磁盘实际目录逐一比对，13 个在仓、2 个（`05.01` / `05.02`）按规则不进公开仓，**无失配**。

## 相关

- `04.02-pallas` — 门禁与部署档案，判据取自本目录。
- 全部 13 个模块 — 名字与号都从这里的表 B 来。
