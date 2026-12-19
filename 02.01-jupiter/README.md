# 02.01-jupiter · 服务器部署工程

> 分类号 **02.01** · Jupiter 木星 · 服务　｜　规范见 [../04.01-vesta/CLASSIFICATION.md](../04.01-vesta/CLASSIFICATION.md)

线上服务器上的网关服务、部署脚本、systemd unit、nginx 片段与维护/迁移/备份脚本。

## 目录

- `server/` — Chat Infinity v2 服务端网关：`gateway.mjs` 入口，`deepseek.mjs` provider，`cli.mjs`/`ei-cli-bridge.mjs` CLI 桥接，`files.mjs` 附件，`registry.mjs`/`store.mjs` 会话与存储，`readable.mjs` 正文抽取，`login.html` 登录页。
- `deploy/` — v2 安装脚本、`chat-infinity-v2.service` systemd unit、`nginx-chat-infinity-v2.block` nginx 位置片段。
- `web1/` — 早期 Web1 站点：`app.js`/`overview.js`/`index.html`/`pdlm-index.html` 与 `deploy-web1.sh`。
- `v3/` — v3 记忆/网关维护脚本：上下文与归档检索、FTS 重建、记忆元数据与迁移、热拷贝、备份、网关/意图部署、启停与回滚演练。探针/审计/评测脚本未入库。

## 凭据与部署细节

- 令牌（CLI 桥接令牌等）在运行时从本机 systemd 环境或令牌文件读取，源码内为占位（如 `__CLI_TOKEN__`），不含明文口令；`EnvironmentFile=-/etc/entry-infinity-ai.env` 未入库。
- 服务路径（`<srv-dir>/...`、`/var/lib/...`）、内部端口与 loopback 地址为本机部署位置，按实际环境调整。
- 第三方模型端点为公开 API（DeepSeek），密钥走环境变量。

## 未入库

- `/opt` 下 root 属主的其他站点源码（本轮无 sudo 权限未取）、`node_modules/`、`dist/`、SQLite、上传/附件、日志、备份归档、探针与审计产物。

## 这是什么

线上服务器的**网关与服务侧**：Chat Infinity v2 的 node 网关本体，加上把它装起来、跑起来、维护下去的那一整套——部署脚本、systemd unit、nginx 片段、v3 记忆/归档维护与探针审计。是"服务怎么活着"的那一层，不是前端。

## 结构

| 路径 | 内容 |
| --- | --- |
| `server/` | v2 网关：`gateway.mjs` 入口，`deepseek.mjs` provider，`cli.mjs` / `ei-cli-bridge.mjs` CLI 桥接，`files.mjs` 附件，`registry.mjs` / `store.mjs` 会话与注册表 |
| `deploy/` | 安装脚本、`chat-infinity-v2.service`、`nginx-chat-infinity-v2.block` |
| `web1/` | 早期 Web1 站点（`app.js` / `overview.js` / `pdlm-index.html`）与 `deploy-web1.sh` |
| `v3/` | 记忆与维护：上下文/归档检索、FTS 重建、记忆元数据与迁移、热拷贝、备份、网关/意图部署、启停与回滚演练、探针审计 |

体量：92 个文件 / 832K，Shell 37、ESM 21、Python 20。

## 怎么跑

服务端不手工起，由 systemd 单元常驻（系统级，单元文件在 `/etc/systemd/system/`）；单元与部署脚本都在本目录。

```bash
node server/gateway.mjs                  # 前台试跑
bash v3/probes/dsh_probe.sh              # 探针示例
```

部署脚本里的路径是**占位符**（`<home>` `<srv-dir>` `<data-dir>` `<user>`），上机前按实际环境替换；本仓不含任何真实路径、域名与令牌。

## 数据与凭据

- provider 密钥、CLI 令牌一律运行时从服务侧配置读取，源码内无明文。
- 数据库、归档、备份产物、`*.sqlite`、日志均不入库。
- 内网地址与个人主目录路径已全部替换为占位符（这是脱敏的代价，见「实测」）。

## 实测

2026-12-16，Ubuntu 24.04 / Node 22：

- `node --check` 21 个 `.mjs`：**全部通过**。
- `python3 -m compileall` 20 个 `.py`：**全部通过**。
- `bash -n` 78 个 `.sh`：**首轮 8 个语法错误**。根因是脱敏把路径写成裸占位符（`DATA=<data-dir>`、`ls -lah <home>`），`<` 被 bash 当成重定向。修法：占位符加引号，全目录共 80 处、涉及 27 个脚本；改后 **78/78 通过**。
- 服务侧在跑：网关、素材、PDLM 等 8 个 systemd 单元，2026-11 记录为 active（这套属旧架构，现由 `01.02-vega` 接替），公网入口 302 正常。

## 相关

- `02.02-mercury` — 对话前端接的 Chat 服务，与 v2 网关同源。
- `02.03-saturn` — Agent 准入门控，网关的上一层闸。
- `03.02-ceres` — Web 服务端，消费本目录的指标与余额接口。
