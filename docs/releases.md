# 发布与归档

## 平台文档（本仓库）

- 本仓库按文档里程碑维护，例如 `docs-v0.1`（标签在内容稳定后创建）。
- 每次里程碑至少包含：架构/模块/规格同步、契约变更记录、未决问题清单。
- 不在本仓库放 APK、模型权重或运行数据。

## 客户端发布包（cygnus）

- 客户端源码、版本号与渠道规则在 `cygnus` 仓库维护。
- **当前状态**：本仓库公开文档与下载索引；`cygnus` 客户端仓库保持私有脱敏副本。五渠道 APK 当前由 Entry Infinity 公开分发入口提供，下载链接、更新清单与校验和见 [downloads.md](downloads.md) 与 [downloads.sha256](downloads.sha256)；GitHub Releases 尚未启用。
- **当前下载入口**：[alpha 主包](https://entryinfinity.xyz/api/app/files/cygnus-1.0.0-alpha.apk) 可直接下载；其他渠道见下载索引。
- **预定发布边界**：若启用 GitHub Releases，只承载 Cygnus alpha 系列 APK；`beta` / `gamma` / `omega` / России tools 与数据补丁是否公开另行决定。
- 每个发布批次提供 SHA256 校验和；数据补丁单独标注适用范围，不伪装成完整 APK。
- 当前版本口径见 [docs/contracts/channel-contract.md](contracts/channel-contract.md)，实际构建以 `cygnus` 的渠道版本文件为准。

| 渠道 | 2026-12-22 版本 | 说明 |
|---|---|---|
| `alpha` | `alpha1.0.79` / vc `1000079` | 正式发布主包 |
| `beta` | `1.1.0-beta.1` / vc `2000077` | 快速迭代测试包 |
| `gamma` | `1.0.0-gamma.76` / vc `5000076` | 个人特化包 |
| `omega` | `0.0.0-omega.1` / vc `4000080` | Omega 学习基础包 |
| `russiantools` | `0.0.0-russiantools.1` / vc `6000002` | России tools 独立工具包 |

## 校验约定

- 每个 APK 发布前用渠道校验脚本回读 `applicationId`、`versionCode`、`versionName` 与 `label`。
- 下载页提供 `downloads.sha256`；下载后先校验再安装。
- 发布物与源码分离：Git 历史只保存源码和文档，不保存二进制。