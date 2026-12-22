# 渠道契约（客户端）

本契约是 `cygnus` 仓库渠道配置的跨仓库摘要；**最终唯一来源**是 `cygnus` 的 `app/versions/<channel>.properties`。

## 渠道矩阵

| 渠道 | applicationId | versionCodeBase | 定位 |
|---|---|---:|---|
| `alpha` | `xyz.entryinfinity.cygnus.alpha` | 1000000 | 正式发布主包 |
| `beta` | `xyz.entryinfinity.cygnus.beta` | 2000000 | 快速迭代测试包 |
| `gamma` | `xyz.entryinfinity.cygnus.gamma` | 5000000 | 个人特化包（beta 底座 + Omega 能力） |
| `omega` | `xyz.entryinfinity.cygnus.omega` | 4000000 | Omega 学习基础包 |
| `russiantools` | `xyz.entryinfinity.cygnus.omega.russiantools` | 6000000 | России tools 独立工具包 |

## 版本规则

- `versionCode = versionCodeBase + build`；同一 `applicationId` 下只增不减。
- 展示版本 `versionName` 可按渠道使用语义版本或渠道后缀，但升级比较只使用 `versionCode`。
- `betaLegacy` 的 `3000000` 段位已退休，不复用。

## 产物要求

- 架构：`arm64-v8a`；最低 Android API 26。
- 发布物不进入 Git；当前由公开分发入口提供 APK 与 SHA256 校验和（见 [downloads.md](../downloads.md)），GitHub Releases 尚未启用。
- 若启用 GitHub Releases，Release 只面向 Cygnus alpha 系列并附 `SHA256SUMS`；`beta` / `gamma` / `omega` / России tools 与数据补丁是否进入 Release 另行决定。
- 数据补丁与完整 APK 分开标注适用范围，不伪装成完整包。
- 发布前用 `cygnus` 的校验脚本回读 APK 的 `applicationId`、`versionCode`、`versionName`、`label`，必须与版本文件一致。
- Release tag 采用可读命名，以当前版本为例：`alpha-1.0.79`、`ru-zh-patch-1.0.5`。

## 兼容窗口

- 客户端与平台接口至少保留一个发布周期的兼容窗口。
- 破坏性接口变更先在 `docs/contracts` 记录，再更新客户端；不在客户端内置第二套隐式兼容逻辑。
