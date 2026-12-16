# 03.02-ceres · Web 服务端

> 分类号 **03.02** · Ceres 谷神星 · 前台　｜　规范见 [../04.01-vesta/CLASSIFICATION.md](../04.01-vesta/CLASSIFICATION.md)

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

## 这是什么

本站的**正式 Web 服务端**：账户认证、静态资源、书库与文档服务、主机只读指标、DeepSeek 余额查询，外加可选的 DSH 只读桥接。用户打开浏览器看到的一切，都由它发出去。

## 结构

| 路径 | 内容 |
| --- | --- |
| `server/` | `server.mjs` HTTP 服务；`init-auth.mjs` 建账户（scrypt 哈希 + 随机会话密钥 + SHA-256 令牌哈希）、`set-password.mjs` 改密、`auth-lock.mjs` 跨进程锁与原子写；`ops.mjs` / `library.mjs` / `services.mjs` / `calibre.mjs` 业务；`parse-document.py` 文档解析 |
| `public/` | 页面与前端脚本：登录、工作台、书库、服务、个人空间、操作页 |
| `plugin/` `test/` `archive/` | 插件、测试、历史归档 |

体量：143 个文件 / 1.5M，Shell 41、JS 30、ESM 25、CSS 20、Python 11。

## 怎么跑

```bash
node server/server.mjs        # 端口由 EI_PORT 环境变量决定
node server/init-auth.mjs     # 首次建账户
```

生产侧由 systemd 用户单元常驻，caddy 在前做 TLS 与路径分发。

## 数据与凭据

- 口令只存 scrypt 哈希，会话为签名 HttpOnly Cookie；令牌存 SHA-256 哈希，**明文不落库**。
- 书库/文档内容、`*.db`、日志、上传产物不入库。
- 仓内无域名、无内网地址、无真实账户。

## 实测

2026-12-16，Node 22：

- `node --check` 全部 25 个 `.mjs`：**通过**。
- `bash -n` 41 个 `.sh`：**通过**。
- `python3 -m compileall` 11 个 `.py`：**通过**。
- 线上在跑：`/` 与 `/share/` 正常响应，认证跳转正常。
- **未做**：浏览器端 30 个 `.js` 的语法校验。这些是 CJS/ESM 混用的页面脚本，`node --check` 误报率高，改由线上运行与门禁覆盖；不把它算作"已验证"。

## 相关

- `03.04-enceladus` — 本服务与 calibre 的配色排版都来自这套 CSS。
- `03.03-mars` — Android 客户端加载的就是本服务的页面。
- `02.01-jupiter` — 指标、余额等接口的上游。
