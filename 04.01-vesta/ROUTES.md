# Entry Infinity 路由清单（自动生成）

生成时间：2026-12-10 18:23:32

来源：`/etc/nginx/sites-enabled/entryinfinity.xyz` + `<srv-dir>/entry-infinity-arch/services.json`

## 服务

| 服务 | 端口 | unit | 代码 | 数据 |
|---|---|---|---|---|
| `nginx` | - | nginx.service | `/etc/nginx/sites-enabled/entryinfinity.xyz` | /var/www/ei-edge<br>/var/www/ei-models<br>/var/www/ei-app<br>/var/www/oauth-policy<br><srv-dir>/entryinfinity-theme |
| `web-static` | - | - | `<srv-dir>/web-entryinfinity/current/public` | - |
| `chatapp` | - | - | `<srv-dir>/entryinfinity-chatapp` | - |
| `web` | 8090 | web-entryinfinity.service | `<srv-dir>/web-entryinfinity/current/server` | <data-dir>/data<br><data-dir>/library<br><data-dir>/knowledge |
| `pdlm` | 8100 | pdlm-gateway.service | `<home>/pdlm/pdlm_gateway.py` | <srv-dir>/library<br><data-dir>/knowledge<br><home>/Documents/archives/chatgpt/library |
| `share` | 8110 | share-entryinfinity.service | `<srv-dir>/web-entryinfinity/current/server/share-api.mjs` | <data-dir>/share |
| `dsh` | 3000 | dsh-web.service | `/usr/local/bin/dsh-web-start.sh` | <data-dir> |
| `dsh-boot` | 8093 | dsh-boot.socket<br>dsh-boot@.service | `/usr/local/sbin/dsh-boot` | /run/dsh-boot |
| `monitor` | 19998 | entry-monitor-shim.service | `/usr/local/bin/entry-monitor-shim` | - |
| `calibre` | 8083, 8091 | calibre-web.service<br>calibre-wake.socket | `<srv-dir>/calibre-web/venv/lib/python3.12/site-packages/calibreweb/cps` | <data-dir><br><srv-dir> |
| `agent-gate` | 8095 | agent-gate.service | `<srv-dir>/agent-gate/agent-gate.mjs` | /run |
| `cli-bridge` | 8096 | ei-cli-bridge.service | `<srv-dir>/ei-chat/ei-cli-bridge.mjs` | /etc/ei-cli-bridge.env |

检索 owner：`pdlm`；8100 owns archive/corpus/memory/chat; 8090 calls /api/pdlm/unified/search?mode=corpus; qqsearch.mjs 已下线

## 对外入口

| 路径 | location | 上游 | unit | 鉴权 | 状态 | 行 |
|---|---|---|---|---|---|---|
| `/privacy` | `= /privacy` | nginx | nginx.service | `-` | active | 49 |
| `/terms` | `= /terms` | nginx | nginx.service | `-` | active | 54 |
| `/googlee47b073ee9cdd794.html` | `= /googlee47b073ee9cdd794.html` | nginx | nginx.service | `-` | active | 61 |
| `/robots.txt` | `= /robots.txt` | nginx | nginx.service | `-` | active | 65 |
| `/index.html` | `= /index.html` | nginx | nginx.service | `-` | redirect 301 | 66 |
| `/dsh/` | `= /dsh/` | nginx | nginx.service | `-` | redirect 308 | 67 |
| `/harness` | `= /harness` | nginx | nginx.service | `-` | redirect 308 | 68 |
| `/harness/` | `= /harness/` | dsh:3000 | dsh-web.service | `/_entryinfinity_dsh_auth` | active | 71 |
| `/harness/dsh-readonly-v4` | `^~ /harness/dsh-readonly-v4` | nginx | nginx.service | `-` | blocked 404 | 94 |
| `/modlens/` | `^~ /modlens/` | dsh:3000 | dsh-web.service | `/_entryinfinity_dsh_auth` | active | 97 |
| `/plugins/agy-link/` | `^~ /plugins/agy-link/` | dsh:3000 | dsh-web.service | `/_entryinfinity_dsh_auth` | active | 118 |
| `/harness/boot.json` | `= /harness/boot.json` | nginx | nginx.service | `-` | active | 130 |
| `/harness/wake` | `= /harness/wake` | dsh-boot:8093 | dsh-boot.socket<br>dsh-boot@.service | `-` | active | 136 |
| `/chatapp/api/` | `/chatapp/api/` | nginx | nginx.service | `-` | retired 410 | 159 |
| `/chatapp/` | `^~ /chatapp/` | chatapp (static) | - | `/_calibre_whoami` | active | 164 |
| `/harness/` | `/harness/` | dsh:3000 | dsh-web.service | `/_entryinfinity_dsh_auth` | active | 175 |
| `/monitor` | `= /monitor` | nginx | nginx.service | `-` | redirect 308 | 220 |
| `/monitor/(?<ndpath>.*)` | `~ /monitor/(?<ndpath>.*)` | monitor:19998 | entry-monitor-shim.service | `/_entryinfinity_monitor_auth` | active | 224 |
| `/fonts/` | `^~ /fonts/` | nginx | nginx.service | `-` | active | 262 |
| `/calibre` | `= /calibre` | nginx | nginx.service | `-` | redirect 308 | 270 |
| `/ei-palette.css` | `= /ei-palette.css` | nginx | nginx.service | `-` | active | 272 |
| `/ei-type.css` | `= /ei-type.css` | nginx | nginx.service | `-` | active | 279 |
| `/ei-dsh.css` | `= /ei-dsh.css` | nginx | nginx.service | `-` | active | 286 |
| `/calibre-theme.css` | `= /calibre-theme.css` | nginx | nginx.service | `-` | active | 292 |
| `/calibre/static/` | `^~ /calibre/static/` | nginx | nginx.service | `-` | active | 302 |
| `/calibre/show/` | `^~ /calibre/show/` | calibre:8091 | calibre-web.service<br>calibre-wake.socket | `/_calibre_whoami` | active | 314 |
| `/calibre/download/` | `^~ /calibre/download/` | calibre:8091 | calibre-web.service<br>calibre-wake.socket | `/_calibre_whoami` | active | 344 |
| `/calibre/` | `^~ /calibre/` | calibre:8091 | calibre-web.service<br>calibre-wake.socket | `/_calibre_whoami` | active | 375 |
| `/api/ping` | `= /api/ping` | nginx | nginx.service | `-` | static 200 | 419 |
| `/api/health.json` | `= /api/health.json` | nginx | nginx.service | `-` | active | 428 |
| `/api/models/registry.json` | `= /api/models/registry.json` | nginx | nginx.service | `-` | active | 439 |
| `/api/models/manifest.json` | `= /api/models/manifest.json` | nginx | nginx.service | `-` | active | 448 |
| `/api/models/files/` | `^~ /api/models/files/` | nginx | nginx.service | `-` | active | 457 |
| `/api/models/know/snapshot.json.gz` | `= /api/models/know/snapshot.json.gz` | nginx | nginx.service | `-` | active | 468 |
| `/api/app/update.json` | `= /api/app/update.json` | nginx | nginx.service | `-` | active | 479 |
| `/api/app/files/` | `^~ /api/app/files/` | nginx | nginx.service | `-` | active | 487 |
| `/api/internal/whoami` | `= /api/internal/whoami` | nginx | nginx.service | `-` | blocked 404 | 498 |
| `/api/internal/dsh-auth` | `= /api/internal/dsh-auth` | nginx | nginx.service | `-` | blocked 404 | 499 |
| `/api/login` | `= /api/login` | web:8090 | web-entryinfinity.service | `-` | active | 501 |
| `/login` | `= /login` | web:8090 | web-entryinfinity.service | `-` | active | 512 |
| `/chat/next` | `= /chat/next` | nginx | nginx.service | `-` | retired 410 | 524 |
| `/chat/next/` | `^~ /chat/next/` | nginx | nginx.service | `-` | retired 410 | 528 |
| `/chat-v2-api/` | `^~ /chat-v2-api/` | nginx | nginx.service | `-` | retired 410 | 532 |
| `/chat` | `= /chat` | nginx | nginx.service | `-` | retired 410 | 538 |
| `/chat/` | `^~ /chat/` | nginx | nginx.service | `-` | retired 410 | 542 |
| `/chat-api/` | `^~ /chat-api/` | nginx | nginx.service | `-` | retired 410 | 547 |
| `/operations.html` | `= /operations.html` | nginx | nginx.service | `-` | redirect 302 | 553 |
| `/pdlm` | `= /pdlm` | nginx | nginx.service | `-` | redirect 308 | 554 |
| `/pdlm/knowledge.html` | `= /pdlm/knowledge.html` | nginx | nginx.service | `-` | redirect 301 | 557 |
| `/pdlm/know/` | `= /pdlm/know/` | nginx | nginx.service | `-` | redirect 301 | 562 |
| `/pdlm/know` | `= /pdlm/know` | nginx | nginx.service | `-` | redirect 301 | 563 |
| `/pdlm/` | `^~ /pdlm/` | web-static (static) | - | `/_calibre_whoami` | active | 565 |
| `/api/pdlm/` | `^~ /api/pdlm/` | pdlm:8100 | pdlm-gateway.service | `/_calibre_whoami` | active | 579 |
| `/share/` | `^~ /share/` | share:8110 | share-entryinfinity.service | `-` | active | 609 |
| `/` | `/` | web:8090 | web-entryinfinity.service | `-` | active | 621 |

共 55 个对外 location。

## 已知风险（本清单生成时）

- 已修正：`readlink` / `/api/version.json` / `RELEASE.md` 三者一致（`20261210-qqsearch`）。
- 已修正：`pdlm_gateway.py\r`、`pdlm_index.py\r` 已移到 `<home>/pdlm/_quarantine-20261210/`。
- 已修正：`share-entryinfinity.service` 的 WorkingDirectory 已对齐 `current/server`。
- 已冻结：`entry-deploy` -> `.disabled-20261210`；发布用 `ei-release`。
- 已修正：访问日志含 `$upstream_addr` / `$upstream_status` / `$request_time`。
- 未收敛：`agent-gate` 的 `tokenOk()` 在 token 文件不存在时 fail-open；`/monitor/*` 仍复用 `/api/dsh/status`；memos 8092 仍无监听。
