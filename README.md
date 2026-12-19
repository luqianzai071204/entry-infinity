# Entry Infinity

> **系统总代号：Cygnus（天鹅座）**　｜　分类体系见 [`04.01-vesta/CLASSIFICATION.md`](04.01-vesta/CLASSIFICATION.md)（v2.0，2026-12-16 定稿）。
> 读法：**数字管排架，天体名管称呼。** 写法 `分类号 · 天体名 · 类目`，例如 `01.01 · Polaris 北极星 · 底座`。
> 标识符只用拉丁字母 / 数字 / 连字符；阶段（alpha / beta / gamma / omega）只记台账，不进标识。

个人项目集合：围绕一套本地资产 / 知识管理系统、端侧检索与边缘推理、应用级网络分流、配套 Web 与 Android 客户端的工程归档。

> 本仓库由分散在本机与服务器上的多个工程整理而成，仅收录源码、构建配置与必要的说明文档；运行态数据、凭据、模型与构建产物不入库（见 `.gitignore`）。

## 目录结构

按分类号排序。目录名即分类号（2026-12-16 二批迁移完成），旧名对照见 `04.01-vesta/CLASSIFICATION.md` 表 B 附。

| 分类号 | 目录 | 天体 | 内容 |
| --- | --- | --- | --- |
| `01.01` | `01.01-polaris/` | Polaris 北极星 | 本地资产库机制层：准入门禁、索引与检索、工具集、服务/面板/调度器 |
| `01.02` | `01.02-vega/` | Vega 织女 | PDLM 检索原型与服务端网关、批处理流水线；端侧编排与评测 |
| `01.03` | `01.03-altair/` | Altair 牵牛 | 应用级 / TUN 网络分流脚本（代理规则、守护、系统代理回退、订阅更新） |
| `02.01` | `02.01-jupiter/` | Jupiter 木星 | Chat 服务端 v2/v3 源码、探针/运维脚本与部署件；旧分叉归档 |
| `02.02` | `02.02-mercury/` | Mercury 水星 | EI Chat 服务端与 CLI 桥接 |
| `02.03` | `02.03-saturn/` | Saturn 土星 | Agent 准入门控网关服务 |
| `03.01` | `03.01-titan/` | Titan 土卫六 | 上游 `deepseek-ai/chat-demo` 前端原件（React/TS + rspack），**非本项目原创**，见 `THIRD-PARTY.md` |
| `03.02` | `03.02-ceres/` | Ceres 谷神星 | 原生 Web 服务端与静态前端、站点主题与历史 staging 草稿归档 |
| `03.03` | `03.03-mars/` | Mars 火星 | Android 端客户端源码（Kotlin + NDK），WebView 外壳与端侧检索/朗读 |
| `03.04` | `03.04-enceladus/` | Enceladus 土卫二 | 站点主题配色与排版样式 |
| `04.01` | `04.01-vesta/` | Vesta 灶神星 | 架构约定、鉴权契约与路由说明、服务注册表 |
| `04.02` | `04.02-pallas/` | Pallas 智神星 | 运维注册表、核验记录与部署历史快照 |
| `04.03` | `04.03-halley/` | Halley 哈雷彗星 | 早期独立聊天页（旧版前端，存档） |

类目：`01` 底座 · `02` 服务 · `03` 前台 · `04` 档案 · `05` 库藏（内容本体，不进本仓）· `98` 废止待删 · `99` 运行态。

## Release

- 首个公开研究发布版：对外版本号 `1.0.0`，git 标签 `v1.0.0`。
- Android 签名包 `entry-infinity-1.0.0.apk` 挂在 Release `v1.0.0`；包名 `xyz.entryinfinity.one`，versionCode `100001` / versionName `1.0.0`，支持 `arm64-v8a`、`x86_64`。
- 包名、大小、SHA-256 与证书指纹见 [`03.03-mars/RELEASE.md`](03.03-mars/RELEASE.md)；公开下载无需登录。
- 仓内源码不直接复现正式签名包（缺 keystore / 口令 / 预编译依赖）；密钥材料、运行态数据与模型不入库。

## 本地开发

- 各子目录独立成工程，按其自身 `README` / 构建配置运行。
- 凭据、令牌、签名口令、服务器地址等不写进源码；需要时通过本地配置文件或环境变量注入。
- 首次拉取后，请先阅读对应工程目录下的 `README` 再构建。

## 入库门禁

- `pre-push` 钩子调用 `04.02-pallas/tools/prepublish-check.sh`，六段判据：凭据文件名、密钥内容、内网地址与个人路径、体积、运行态与垃圾文件、模块 README 结构。
- 钩子路径需在新克隆时重设：`git config --local core.hooksPath .githooks`。
- 退出码非 0 即阻断；`EI_GATE_STRICT=1` 可把 README 结构提醒升为阻断。

## 许可与原创性

- 本项目自有部分：MIT，见 [`LICENSE`](LICENSE)。
- `03.01-titan/` 为上游 `deepseek-ai/chat-demo` 原样收录（MIT，DeepSeek 版权所有），**非本项目原创**，其内 `LICENSE` 优先；第三方清单与运行期依赖见 [`THIRD-PARTY.md`](THIRD-PARTY.md)。
- 除 `03.01-titan/` 外，其余模块为本项目自研代码；`02.01-jupiter/` 为已退役工程（P4），保留作研究档案。

## 说明

- 历史交接文档中出现的内网地址、设备信息与个人语料已在入库前剥离；如需完整运维记录，见本地私有备份。
- 内嵌的第三方推理框架源码以上游项目为准，本仓库不重复收录其全量源码。
