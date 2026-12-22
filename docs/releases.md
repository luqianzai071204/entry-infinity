# 发布与归档

## 平台文档（本仓库）

- 本仓库按文档里程碑维护，例如 `docs-v0.1`（标签在内容稳定后创建）。
- 每次里程碑至少包含：架构/模块/规格同步、契约变更记录、未决问题清单。
- 不在本仓库放 APK、模型权重或运行数据。

## 客户端发布包（cygnus）

- 客户端源码、版本号与渠道规则在 `cygnus` 仓库维护。
- APK/补丁通过 `cygnus` 的 GitHub Releases 发布，并在每个 Release 中附 `SHA256SUMS`。
- 历史归档包迁入 Releases 时沿用原包名标签：

| Release tag | 内容 |
|---|---|
| `alpha-1.0.77` | Cygnus 正式主包 |
| `beta-73` | beta 测试包 |
| `gamma-75` | gamma 个人特化包 |
| `omega-66` | Omega 学习基础包 |
| `russia-tools-1.0.2` | России tools 独立工具包 |
| `ru-zh-patch-1.0.4` | 俄语-中文补丁 |

> 以上是已归档的历史包名；新版本以对应的 `cygnus` Releases 页面为准。源码里的版本号可能领先于已发布包，发布前以构建与校验脚本的结果为准。

## 校验约定

- 每个 APK 发布前用渠道校验脚本回读 `applicationId`、`versionCode`、`versionName` 与 `label`。
- 发布页提供 `SHA256SUMS`；下载后先校验再安装。
- 发布物与源码分离：Git 历史只保存源码和文档，不保存二进制。
