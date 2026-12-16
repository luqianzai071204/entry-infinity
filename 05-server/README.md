# 05-server · Jupiter 木星（服务器部署工程）

> 分类号 **02.01** · Jupiter 木星 · 服务　｜　规范见 [../10-architecture/CLASSIFICATION.md](../10-architecture/CLASSIFICATION.md)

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
