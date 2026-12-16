# 04-web-server · Entry Infinity Web 服务端

> 代号：IV · Ceres 谷神星 · K(19) 钾 Potassium · alpha→beta　｜　规范见 [../10-architecture/CODENAME.md](../10-architecture/CODENAME.md)

独立 Node.js Web 服务：账户认证（scrypt + 签名 HttpOnly Cookie）、静态资源、书库/文档服务、只读主机指标、DeepSeek 余额查询；可选的 DSH 只读桥接。

## 目录

- `server/` — 服务端入口与账户/库/指标/服务逻辑。
  - `init-auth.mjs` 初始化账户（scrypt 哈希 + 随机会话密钥 + SHA-256 令牌哈希）；`set-password.mjs` 改密；`auth-lock.mjs` 跨进程锁与原子写。
  - `server.mjs` HTTP 服务；`ops.mjs`/`library.mjs`/`services.mjs`/`calibre.mjs` 业务；`parse-document.py` 文档解析。
- `public/` — 前端页面与脚本：登录、工作台、书库、服务、个人空间、操作页等。
- `test/` — 并发、独立启动、服务集成、冒烟、静态检查等测试夹具。
- `plugin/server.js` — 余额/监控桥接。

## 凭据与配置

- 账户名/密码、令牌、DSH 只读令牌都从环境变量或本机 `data/` 下的令牌文件读取，源码内不含明文口令；`data/auth.json`、`*.token` 不入库。
- 部署地址在源码中已替换为占位 `<server-host>`；实际主机通过 `EI_HOST`/`DSH_URL` 等环境变量配置。
- 第三方模型密钥（如 `DEEPSEEK_API_KEY`）走环境变量，不硬编码。

## 未入库

- `data/`（auth.json、令牌、会话）、SQLite、上传/附件目录、日志、`node_modules/`、构建产物与备份。
