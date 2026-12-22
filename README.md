# Entry Infinity

**一句话：Entry Infinity 是一套把个人知识工作拆成三层边界的模块化系统——Vega 负责找得到，Polaris 负责能不能动，Klio 负责动过什么；Cygnus 是它的 Android 客户端。**

[系统总览](diagrams/system-overview.md) · [架构](docs/architecture.md) · [模块](docs/modules.md) · [接口契约](docs/contracts/README.md) · [下载客户端](docs/downloads.md)

- **Vega**：档案组织与检索。把原始资料整理成可追溯的片段、索引与引用。
- **Polaris**：动作门禁。所有对外/写入/执行动作先经过能力范围与授权检查。
- **Klio**：过程账本。记录一次请求从准入、执行到结果的完整链路，支持复盘与审计。

Cygnus 是这套系统当前的 Android 客户端实现，源码以脱敏的私有仓库维护；公开说明、跨仓库契约与安装包下载索引保留在本总项目中。

> **定位说明**：这不是又一个“装完就能用的第二大脑”产品，也不试图在通用 Local RAG 上和高星项目拼功能。这个仓库展示的是：在一个个人系统里，**检索结果、动作授权、过程记录** 如何被放进同一套边界，而不是三套互不相干的脚本。  
> 当前处于个人迭代阶段；接口和文档会随实现收口，稳定能力以 `specs/` 与 `docs/contracts/` 中的已落地约定为准。

## 下载 Cygnus 客户端

- **推荐主包**：[Cygnus alpha1.0.79 APK](https://entryinfinity.xyz/api/app/files/cygnus-1.0.0-alpha.apk)（`versionCode 1000079`，45,433,035 B，`arm64-v8a`，Android 8.0+）。
- **全部渠道**：`beta` / `gamma` / `omega` / России tools 的下载链接、大小、`applicationId` 与 SHA256 见 [docs/downloads.md](docs/downloads.md)，机器可读校验和见 [docs/downloads.sha256](docs/downloads.sha256)。
- **更新清单**：`https://entryinfinity.xyz/api/app/update.json?channel=alpha&package=xyz.entryinfinity.cygnus.alpha`。
- **说明**：APK 不进入 Git 历史，GitHub Releases 尚未启用；当前由 Entry Infinity 公开分发入口提供。`cygnus` 源码仓库保持私有脱敏副本。

## 当前状态（2026-12-22）

- **Polaris**：已在实际的个人构建、归档与机制修改流程中承担写入前门禁、范围校验、审批与拒绝留痕，不是只停在规则表。
- **Klio**：已用追加事件、trace 封存与校验机制记录真实执行链，支撑复盘与恢复核对。
- **Vega**：以档案模型、检索与引用契约收口；公开仓只展示已确认的边界与规格，不把目标写成已上线能力。
- **Cygnus**：已有可构建的 Android 客户端实现，采用四渠道 + 独立 России tools；图标已切换为深蓝底 + 白色十片光圈，五渠道 APK 可从公开分发入口下载，发布物不进入 Git。

## 三条主线

```mermaid
flowchart LR
    U["用户 / Cygnus"] --> P["Polaris<br/>准入与执行门禁"]
    P -->|授权后的查询| V["Vega<br/>档案与检索"]
    P -->|授权后的动作| T["工具 / 运行环境"]
    V --> K[("Klio<br/>过程账本")]
    T --> K
    P --> K
    K -->|审计 / 复盘| P
```

- **为什么不是只做检索**：检索只能回答“找什么”；个人系统真正容易失控的是“谁允许它动什么”和“动完之后留下了什么”。
- **为什么不是只做日志**：没有检索层的档案组织，日志只是一堆不可复用的文本；没有门禁的日志只是事后解释，不能阻止动作发生。
- **为什么拆成多个模块**：Vega、Polaris、Klio 各自可以独立演进；客户端只依赖稳定契约，不复制内部实现。

## 模块速览

| 模块 | 一句话职责 | 关键不变量 |
|---|---|---|
| **Vega** | 把资料变成可检索、可引用的档案层 | 每个可检索片段都能回到原始来源与定位 |
| **Polaris** | 在动作发生前做能力范围与授权判断 | 默认拒绝；放行必须留下决定与原因 |
| **Klio** | 记录请求、授权、执行与结果的过程账本 | 追加写；关键事件可校验、可复盘 |
| **Cygnus** | Android 客户端与发布渠道 | 端侧能力与云端入口解耦，发布物独立归档 |

详细职责与依赖方向见 [docs/modules.md](docs/modules.md)，整体边界与数据流见 [docs/architecture.md](docs/architecture.md)。

## 从哪里开始看

1. **先看图和边界**：[diagrams/system-overview.md](diagrams/system-overview.md)
2. **再看三套机制**：[diagrams/vega-retrieval.md](diagrams/vega-retrieval.md)、[diagrams/polaris-gate.md](diagrams/polaris-gate.md)、[diagrams/klio-ledger.md](diagrams/klio-ledger.md)
3. **需要实现细节**：读 [specs/](specs/README.md) 与 [docs/contracts/](docs/contracts/README.md)
4. **想看决策取舍**：读 [docs/adr/](docs/adr/README.md)
5. **想下载或查看客户端**：先看 [docs/downloads.md](docs/downloads.md)；`cygnus` 仓库目前保持私有，待发布节奏稳定后再单独开放，本仓库保留已脱敏的接口契约与发布边界。

## 仓库结构

```text
entry-infinity/
├── README.md
├── SECURITY.md
├── THIRD_PARTY_NOTICES.md
├── docs/
│   ├── architecture.md       # 系统边界、数据流与部署假设
│   ├── modules.md            # 模块职责与依赖方向
│   ├── roadmap.md            # 当前阶段与下一步
│   ├── releases.md           # 平台文档与客户端发布的关系
│   ├── downloads.md          # 客户端下载入口、更新清单与校验说明
│   ├── downloads.sha256      # 当前批次 APK 的 SHA256
│   ├── contracts/            # 脱敏后的跨模块/客户端契约
│   └── adr/                  # 架构决策记录
├── diagrams/                 # Mermaid 图与说明
└── specs/                    # Vega / Polaris / Klio 的最小规格
```

## 明确不在这个仓库里的东西

- 内部项目笔记、会议纪要、个人资料库原文；
- 真实服务器地址、内网拓扑、部署凭据和访问令牌；
- 客户端 APK/AAB 产物、签名证书与构建缓存（安装包通过公开分发入口提供，不提交进 Git）。

需要下载安装包请直接看 [docs/downloads.md](docs/downloads.md)；需要接入自己的环境时，按 [docs/contracts/](docs/contracts/README.md) 中的占位配置替换，不要从示例里寻找生产地址。

## 资料与许可

- 文档中的模块名与图为本仓库原创整理；第三方工具/组件名称归各自项目所有。
- 本仓库文档与示意图采用 [MIT License](LICENSE)；第三方名称与组件归各自项目所有，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。