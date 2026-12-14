# Auth 契约（2026-12-10）

入口鉴权统一由 8090 `web-entryinfinity` 提供会话判断；三个 `auth_request` 子请求分工如下。

| auth_request | 调用链 | 保护的入口 | 200 | 401 | 403 | 备注 |
|---|---|---|---|---|---|---|
| `/_calibre_whoami` | nginx → 8090 `/api/internal/whoami` | `/pdlm/`、`/api/pdlm/*`、`/calibre/*`、`/chatapp/` | 返回 `X-Auth-User` / `X-Auth-Role` | 未登录 | 非本机来源 | 只接受 127.0.0.1/::1；`proxy_set_header Cookie` 转发会话 |
| `/_entryinfinity_monitor_auth` | nginx → 8090 `/api/dsh/status` | `/monitor/*` | 角色属于 admin/owner/viewer | 未登录 | 角色不足 | 复用业务探测，每次 `/monitor` 会触发一次 DSH 状态查询 |
| `/_entryinfinity_dsh_auth` | nginx → 8095 `/gate/dsh` → 8090 `/api/internal/dsh-auth` | `/harness/`、`/harness/*`、`/modlens/`、`/plugins/agy-link/` | admin/owner + 租户就绪 | 未登录 | 非 admin 或排队中 | 403 时 nginx 走 `@agent_queue`；`X-Gate-Job` 回传队列号 |

## 失败时的页面行为

- 401：`/pdlm/` → `@pdlm_login`；`/calibre/` → `@calibre_login`；`/chatapp/` → `@chatapp_login`；`/harness/` → `@harness_login`；`/monitor/` → `@entryinfinity_monitor_login`。
- 403：仅 `/harness/` 有 `@agent_queue`，返回排队页；其它入口按 403 原样返回。
- 503：`/harness/` 在 `/run/dsh-maintenance` 存在时走 `@dsh_maint`。

## 已知未收敛项

- `/monitor/*` 仍用 `/api/dsh/status` 当门禁，业务探测与鉴权耦合；专用 `/api/internal/monitor-auth` 尚未实现。
- `agent-gate.mjs:174` 的 `tokenOk()` 在 `/etc/agent-gate/token` 不存在时返回 `true`（fail-open）。未改为 fail-closed，因为 `dsh-keepalive-root.service` 直接调用 `http://127.0.0.1:8095/gate/ensure?tenant=dsh`，不带 token；直接改会断 keepalive。
- 11 个 `auth_request` location 已由 `ei-arch check` 校验“有归属”；响应契约仍靠本文档人工维护。
