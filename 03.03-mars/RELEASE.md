# Android 发布记录

## 版本策略

- **对外 Release 版本号：`1.0.0`**（首个公开研究发布版），包内 `versionName` 即 `1.0.0`，`versionCode = 100001`。
- `versionCode` 另立 `100001` 段，与本地内部迭代 `1–59` 区分开；历史迭代基线 `4.5.3（versionCode 59）` 仅作迭代记录，不随公开包分发。
- 本地调试侧载仍可用 debug 构建（`applicationIdSuffix = .debug`）；正式签名包挂到 Release `1.0.0`。
- 发布标签（git ref）为 `v1.0.0`，Release 展示名与对外版本号为 `1.0.0`；下载地址 `releases/download/v1.0.0/entry-infinity-1.0.0.apk`。

## 版本号分层对照（八层各管一件事，互不代表对方）

仓里同时能看到多套数字，它们不属于同一个维度。读任何一个数字前先确认它在哪一层：

| 层 | 取值 | 谁在用 | 变了意味着什么 |
| --- | --- | --- | --- |
| 对外 Release | `1.0.0`，tag `v1.0.0`，`versionCode 100001` | GitHub Release、README「发布」段 | 对外发版，包内容有实质变化 |
| 内部迭代 | `0.1.0`–`4.5.3`，`versionCode 1`–`59` | `docs/` 里的历史实测记录 | 只在本机侧载验证，不随 Release 分发 |
| Gradle | `8.11.1` | `gradle/wrapper/gradle-wrapper.properties` | 构建脚本能力变化，与 App 版本无关 |
| 构建工具链 | SDK `35`、build-tools `35.0.0`、NDK `27.3.13750724`、CMake `3.22.1`、JDK `21` | `app/build.gradle.kts`、出包环境 | 只影响能否复现同一个 APK |
| 端侧第三方 | `sherpa-onnx 2.0.4`（`libs/sherpa.aar`，42,076,452 B）、内嵌 `cpp/llama.cpp`（上游，未钉版本） | 朗读与端侧推理 | 升级会改包体与音色/模型行为 |
| 测试机型系统 | Android 16（API 36）、HyperOS `OS3.0.308.0.WNACNXM`、ColorOS `V16.1.0`、WebView `156.0.8078.47` | `docs/TEST-RECORD*.md` | 只是被测环境，不是产品版本 |
| 站点 release | `20261216-show1` 这类时间戳名 | 服务器 `/opt/web-entryinfinity/releases/` | 服务端部署批次，与 APK 版本无对应关系 |
| 数据契约 | `backup-health/1`、`ops snapshot version: 1` 等 | `server/`、`04.02-pallas/` | 文件格式版本，改了就破坏兼容 |

> 易混点：`1.0.0` 与 `4.5.3` 不是「新旧」关系，前者是对外发布基线、后者是内部迭代末位；APK 的 `versionCode 100001` 与站点 release 名之间没有任何换算规则，查部署批次请去 `04.02-pallas/deploy-history/`。

## 1.0.0 构建指纹（本次出包）

- 包名：`xyz.entryinfinity.one`
- `versionCode = 100001` / `versionName = 1.0.0`；minSdk `26` / targetSdk `35`
- ABI：`arm64-v8a`、`x86_64`
- 构件：`app-release.apk`，**100,142,515 字节**
- 文件 SHA-256：
  `AAC23B390210F0EBBE145C22CF2F7247A934295921D17A5E3A5BBE4594F18D17`
- 签名方案：APK Signature Scheme **v2**（v1/v3/v3.1/v4 未启用）
- 签名证书 DN：`CN=Entry Infinity, OU=Edge, O=Entry Infinity, L=Sanya, ST=Hainan, C=CN`
- 证书 SHA-256：
  `75bbfcf859d3803153edaeb2c35d2f9708e43af9c7e54001706dd7749557695e`
- 端侧凭证：公开包内 `EI_SERVER_KEY`（`X-EI-Edge`）**置空**，不含后端访问凭证；端侧身份由首次启动 Android Keystore 随机生成。
- 构建工具链：SDK `android-35`、NDK `27.3.13750724`、CMake `3.22.1`、build-tools `35.0.0`、JDK 21（Temurin）

## 构件与分发

- 签名 keystore、签名口令、`local.properties`（端侧令牌）均**不入库**；本仓无法直接复现正式签名包。
- 正式签名 APK 在本地签名环境出包后，作为 Release `1.0.0` 的资产上传；发布说明登记包名、大小、SHA-256 与 `apksigner` 证书指纹（见上）。
- 历史迭代 APK（0.1.0–4.5.3）仅在本目录 `docs/` 留存实测记录与校验指纹，**不随公开 Release 分发**。

## 构建备注

- native 工程需在**纯 ASCII 路径**下配置；工程置于中文路径（如 `E:\个人资产库\...`）时，CMake/NDK 工具链解析工具路径会触发 `cmake_policy PUSH without matching POP` 原生异常，configure 阶段即失败。构建现场先复制到 ASCII 短路径再出包。
- 依赖 `app/libs/sherpa.aar`（端侧朗读预编译库）、内嵌 `cpp/llama.cpp/` 上游源码、签名材料均不入库；复现正式签名包需在签名环境补齐上述项。

## 校验方式

```sh
sha256sum <release.apk>
apksigner verify --verbose --print-certs <release.apk>
```

## 本仓未包含（脱敏 / 体积 / 第三方）

- `local.properties`：端侧令牌 `EI_SERVER_KEY`（`X-EI-Edge` 凭证），不入库；构建时缺省为空。
- `keystore/` 与签名口令：keystore 本体与口令不入库，口令从 gradle 属性或环境变量读取。
- 内嵌 `cpp/llama.cpp/`：上游第三方源码，按上游 llama.cpp 引入；`cpp/ei_llama.cpp` 为本项目 JNI 包装。
- `app/libs/sherpa.aar`（端侧朗读预编译库）、`res/font/` 字体二进制、编译中间产物（`.cxx/`、`build/`）未入库；`res/raw/` 仅保留字体许可文本。
