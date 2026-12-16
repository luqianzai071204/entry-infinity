# Release 20261210-qqsearch

基线：20261201-website-v24。本目录原名与说明不一致，2026-12-10 架构审计时更正。

## 2026-12-10 审计修正
- 实际服务 unit 是 `web-entryinfinity.service`，不是 `entry-infinity.service`。
- 发布入口改用 `ei-release`；`entry-deploy` 已冻结为 `.disabled-20261210`。
- `/api/pdlm/*` 的前端入口是 nginx `^~ /api/pdlm/`，上游 8100；改 8090 不会影响这条路径。
- `share-entryinfinity.service` 的 WorkingDirectory 已对齐 `current/server`。

## 回滚
`ei-release rollback <release>`，或手动把 `<srv-dir>/web-entryinfinity/current` 切回旧目录后重启 `web-entryinfinity`。
