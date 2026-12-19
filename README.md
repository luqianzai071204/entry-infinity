# Entry Infinity

个人项目集合的公开工程归档：**一套本地资产 / 知识管理系统 + 端侧检索与边缘推理 + 一个跑在自家服务器上的阅读站 + 一个 Android 薄壳客户端**。全部自建、自用、自己运维，这里放代码、构建配置和踩坑记录，不放运行数据。

## 三十秒看懂

| 想看什么 | 从这里进 |
| --- | --- |
| 这堆东西到底怎么拼起来的 | [`04.01-vesta/`](04.01-vesta/) — 分类体系、鉴权契约、路由清单、两份服务台账的分工 |
| 网站服务端与服务状态怎么管 | [`03.02-ceres/`](03.02-ceres/) — Node 22 原生服务、测试电池（`sh test/run-all.sh`）、已知债务 |
| Android 客户端与发布包 | [`03.03-mars/`](03.03-mars/) — Kotlin + NDK 源码、`RELEASE.md`（包名/SHA-256/证书指纹）、版本号八层对照 |
| 检索与索引怎么做的 | [`01.01-polaris/`](01.01-polaris/)（资产准入与索引）、[`01.02-vega/`](01.02-vega/)（PDLM 原型与网关）、[`02.03-saturn/`](02.03-saturn/)（Agent 门控） |
| 部署与门禁怎么查 | [`04.02-pallas/`](04.02-pallas/) — 部署历史、发布门禁、路径审计与全仓冒烟脚本 |

`01.01-polaris/` 下分两层：上一级是 Windows 实现（`*.ps1` + Python），[`01.01-polaris/linux/`](01.01-polaris/linux/) 是 Linux 上真跑的那一层（33 个 Python / 7806 行，含门禁、审计、索引、心跳、面板、调度器）。

三条值得先知道的约束：**门禁在 push 前跑**（`.githooks/pre-push` → `04.02-pallas/tools/prepublish-check.sh`）；**测试电池在 `03.02-ceres` 一家为真**，其余模块只有语法级冒烟（`04.02-pallas/tools/smoke-all.sh`）；**部署产物不入库**（字体、pdf.js、备案图、keystore、模型），补齐方式写在各自 README。

> 分类体系见 [`04.01-vesta/CLASSIFICATION.md`](04.01-vesta/CLASSIFICATION.md)（v2.0，2026-12-16 定稿）。读法：**数字管排架，天体名管称呼**，写作 `分类号 · 天体名 · 类目`，例如 `01.01 · Polaris 北极星 · 底座`。标识符只用拉丁字母 / 数字 / 连字符；阶段（alpha / beta / gamma / omega）只记台账，不进标识。

> 运行态数据、凭据、模型与构建产物不入库（见 `.gitignore`）；文件名统一为可打印 ASCII，原 10 个中文名的旧→新对照见 [`FILENAMES.md`](FILENAMES.md)。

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
| `05.02` | `05.02-klio/` | Klio 克利俄 | 过程库：只记"发生了什么、什么顺序"的哑巴档案室（859 行单文件 + 三路来源），不含内容本体 |

类目：`01` 底座 · `02` 服务 · `03` 前台 · `04` 档案 · `05` 库藏 · `98` 废止待删 · `99` 运行态。`05` 里的**内容本体**（书库、扫描件、模型）不进本仓，只有 `05.02-klio/` 的代码进来。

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

- `pre-push` 钩子调用 `04.02-pallas/tools/prepublish-check.sh`，七段判据：凭据文件名、密钥内容、内网地址与个人路径、体积、运行态与垃圾文件、模块 README 结构、文件名只用可打印 ASCII。
- 钩子路径需在新克隆时重设：`git config --local core.hooksPath .githooks`。
- 退出码非 0 即阻断；`EI_GATE_STRICT=1` 可把 README 结构提醒升为阻断。
- 体积分三档：单文件 5MB / 单个模块目录 3MB / 全仓 50MB。
- CI 跑四件事：门禁、`03.02-ceres` 测试电池、全仓语法冒烟、`requirements.txt` 安装 + `compileall`。
- 两个自检工具：`04.02-pallas/tools/path-audit.sh`（文档里的路径引用分六类，指出"仓内应有却没有"）、`04.02-pallas/tools/smoke-all.sh`（全仓 JS/Shell/Python 可解析性）。

## 许可与原创性

- 本项目自有部分：MIT，见 [`LICENSE`](LICENSE)。
- `03.01-titan/` 为上游 `deepseek-ai/chat-demo` 原样收录（MIT，DeepSeek 版权所有），**非本项目原创**，其内 `LICENSE` 优先；第三方清单与运行期依赖见 [`THIRD-PARTY.md`](THIRD-PARTY.md)。
- 除 `03.01-titan/` 外，其余模块为本项目自研代码；`02.01-jupiter/` 为已退役工程（P4），保留作研究档案。

## 已知历史暴露（不重写历史，但要说清）

本仓的**当前树**是干净的：`prepublish-check.sh` 的 A/B/C 三段每次 push 都会扫。但**历史提交**里有两类信息，删除需要 `force push` 重写全部提交，代价大于收益，所以保留并在此声明：

| 位置 | 内容 | 为什么不重写 | 应对 |
| --- | --- | --- | --- |
| 初版提交 `76b9ff8` 及其后共 4 个提交 | 一个内网网段地址（`192.168.10.x`）与作者本机家目录用户名 `/home/<user>` | 重写会让另外两台构建机上的克隆全部分叉，且这些地址在 NAT 后已失效 | 地址属于不可路由私网；用户名不含口令。现行树已用占位符替换，门禁 C 段会拦住同类新增 |
| `03.01-titan/` | 上游 `deepseek-ai/chat-demo` 原件（MIT，DeepSeek 版权所有） | 搬迁会打断历史链接与 blame | 已在 `THIRD-PARTY.md` 标明归属，`03.01-titan/LICENSE` 优先 |

除此之外没有密钥、令牌、证书、keystore、数据库或用户语料入过库（`03.02-ceres/README.md`「数据与凭据」段有逐项说明）。

## 说明

- 历史交接文档中出现的内网地址、设备信息与个人语料已在入库前剥离；如需完整运维记录，见本地私有备份。
- 内嵌的第三方推理框架源码以上游项目为准，本仓库不重复收录其全量源码。
- Python 依赖集中在根目录 [`requirements.txt`](requirements.txt)（5 个第三方包，版本取自线上 venv 的 lock）。
