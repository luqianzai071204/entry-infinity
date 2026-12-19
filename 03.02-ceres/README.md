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

生产侧是**系统级** systemd 单元 `web-entryinfinity.service`（单元文件在 `/etc/systemd/system/`，不在用户目录），nginx 1.24.0 在前做 TLS 与路径分发；`/opt/web-entryinfinity/current` 软链指向当前 release。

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

2026-12-19，Node 22，干净克隆直接跑电池：

```bash
cd 03.02-ceres && sh test/run-all.sh    # 末行 release test battery passed，退出码 0
```

- `static-check.mjs`：36 个前端资产，**5 SKIP / 1 WARN / 0 FAIL**。
- `standalone.mjs`：起真进程跑接口、桥失败分级、备份健康保鲜、重启留存，全过。
- `chat-card.mjs`：DSH 卡片轮询、退避、隐藏页、愈合后重载会话列表，全过。
- `smoke.mjs` / `concurrency.mjs`：本仓不含 `plugin/`、`deploy/` 夹具，**skip 并说明原因**，不伪装成通过。

### 测试约定：SKIP / WARN / FAIL 三档

- **FAIL** 才会让电池退出非 0：断言的是"仓内可验证的不变量"。
- **SKIP** 用于部署产物未入库的项（`beian-gongan.png`、`vendor/pdfjs/*`、两个 woff2 字体）。公开仓只保留引用契约，缺失记为 SKIP 并打印原因；**部署前自检要设 `EI_STRICT_ASSETS=1`**，把 SKIP 升级为 FAIL，防止带病上线。
- **WARN** 用于趋势性债务：`server.mjs` 超过 900 行提醒线（当前 1108 行）会打印 WARN 但不阻断，超过 1200 行硬线则 FAIL。

### Python 依赖

本模块 Python 侧只用标准库，唯一例外是 `test/make-documents.py`（造测试文档用）需要 `openpyxl` 与 `python-pptx`；`server/parse-document.py` 需要 `markitdown`。三者都在根目录 [`requirements.txt`](../requirements.txt) 里，装法：

```bash
pip install -r requirements.txt    # 5 个包，版本取自线上 venv 的 lock
```

缺这几个包时电池里相关用例会直接报错，不会静默跳过。

## 已知债务

| 项 | 现状 | 影响 | 下一步 |
| --- | --- | --- | --- |
| `server.mjs` 组合根偏胖 | 1108 行（提醒线 900、硬线 1200） | 改动面集中，评审时难定位 | 按 `hostfacts` / `library` 的既有模式再拆 2–3 个模块 |
| 配额端点退役（**已定：不恢复**） | `/api/dsh/codex-quota` 已删、`chat.js` 的 `quotaBits` 已删；测试里补了一条断言，该路径必须回 404，防止被默默加回来 | 额度数字对自用场景没有决策价值：桥是否可用由 `/api/dsh/status` 的 `BRIDGE_*` 分级（服务停止 / 启动中 / 需重新配对 / 地址错 / 上游 5xx）说清楚，比一个百分数有用；真要看额度该去 codex 侧，不在站点里复刻 | 若哪天要恢复，前提是桥先提供**稳定**的额度接口并纳入被测契约，否则不做 |
| 前端脚本未做语法校验 | 30 个页面脚本 | 只能靠线上运行与门禁发现 | 逐个模块改成 ESM 后再接 `node --check` |

## 相关

- `03.04-enceladus` — 本服务与 calibre 的配色排版都来自这套 CSS。
- `03.03-mars` — Android 客户端加载的就是本服务的页面。
- `02.01-jupiter` — 指标、余额等接口的上游。
