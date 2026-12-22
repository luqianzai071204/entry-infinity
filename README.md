# Entry Infinity

Entry Infinity 是一个面向个人使用的 AI 工作与资料管理系统。

项目最初围绕个人资料管理和 AI 对话展开。随着使用场景增加，系统逐渐扩展到文件处理、工具调用、客户端接入以及多个 AI 实例之间的协作。

在实际使用中，资料检索只是其中一部分。如何管理 AI 对资料和文件的访问，如何确认一次操作是否得到允许，以及如何追踪操作产生的变化，同样是系统需要处理的问题。

目前，项目主要由以下几个部分组成：

- **Vega**：负责个人资料的组织、索引与检索，保留检索内容与原始资料之间的对应关系。
- **Polaris**：负责操作权限与执行前检查，控制 AI 和其他调用方能够执行的操作。
- **Klio**：负责记录操作过程及其结果，为文件变更追踪、问题排查和后续核对提供依据。
- **Cygnus**：Entry Infinity 的 Android 客户端，提供移动端访问入口及相关功能。

这些模块并不是彼此独立的产品，而是围绕同一套个人工作环境逐步建立起来的不同部分。

项目目前仍在持续开发中。部分功能已经投入实际使用，另一些功能仍处于规格整理和实现阶段。仓库主要保存公开的架构说明、模块规格、接口契约和相关开发记录。

具体到每一块：Polaris 与 Klio 已经在日常的构建、归档和文件修改流程里跑；Vega 的公开部分目前是档案模型和检索约定，实现还没有稳定下来；Cygnus 已经有能装上的客户端。完整状态按“已实现 / 正在实现 / 设计中 / 计划”列在[开发路线图](docs/roadmap.md)，这里不重复。

## 项目文档

- [系统架构](docs/architecture.md)
- [模块说明](docs/modules.md)
- [系统总览](diagrams/system-overview.md)
- [模块规格](specs/README.md)
- [接口契约](docs/contracts/README.md)
- [架构决策记录](docs/adr/README.md)
- [开发路线图](docs/roadmap.md)

## Cygnus 客户端

客户端安装包、各渠道版本信息与 SHA256 校验方式见[下载说明](docs/downloads.md)。主包可以直接下载：[Cygnus alpha1.0.79](https://entryinfinity.xyz/api/app/files/cygnus-1.0.0-alpha.apk)（arm64-v8a，Android 8.0 及以上）。

安装包不进入 Git 历史，当前由公开分发入口提供；GitHub Releases 尚未启用。

## 仓库说明

本仓库保存项目的公开文档、规格与接口约定。个人资料、运行数据、部署凭据以及客户端签名材料不包含在公开仓库中。客户端源码仓库 `cygnus` 目前仍是私有副本，对外只提供脱敏后的契约和下载入口。

## 许可

本仓库的文档与示意图使用 [MIT License](LICENSE)。文中提到的第三方工具与组件归各自项目所有，见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。