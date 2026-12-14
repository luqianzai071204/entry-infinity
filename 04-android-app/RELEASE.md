# Android 发布记录

## 版本策略

- **对外 Release 版本号：`1.0.0`**（首个公开研究发布版），包内 `versionName` 即 `1.0.0`，`versionCode = 100001`。
- `versionCode` 另立 `100001` 段，与本地内部迭代 `1–59` 区分开；历史迭代基线 `4.5.3（versionCode 59）` 仅作迭代记录，不随公开包分发。
- 本地调试侧载仍可用 debug 构建（`applicationIdSuffix = .debug`）；正式签名包在本地签名环境出包后挂到 Release `1.0.0`。

## 构件与分发

- 签名 keystore、签名口令、`local.properties`（端侧令牌）均**不入库**；本仓无法直接复现正式签名包。
- 正式签名 APK 在本地签名环境构建后，作为 Release `1.0.0` 的资产上传；发布时在 Release 说明中登记包名、大小、SHA-256 与 `apksigner` 证书指纹。
- 历史迭代 APK（0.1.0–4.5.3）仅在本目录 `docs/` 留存实测记录与校验指纹，**不随公开 Release 分发**。

## 本地构建缺口（截至归档）

构建工具链已具备：SDK `android-35`、NDK `27.2.12479018`、build-tools `35.0.0`、JDK 21。当前本机/服务器归档尚缺以下项，无法直接出 `1.0.0` 签名包：

1. **`app/libs/sherpa.aar`**：端侧朗读预编译库，本机与服务器归档均未留存；缺它 `files(...)` 依赖解析失败。需找回原 aar，或按 sherpa-onnx 官方 Android 预编译包对齐 ABI（arm64-v8a / x86_64）与 Kotlin API 后补齐。
2. **签名口令**：keystore 本体不入库，store/key 口令未取得；release 走 `edge` signingConfig，无口令不能签名。可选：提供现有 keystore 口令，或在签名环境新建一套签名证书（证书指纹将与历史包不同）。
3. **原生工程副本**：本机现存工程为 `4.0.0（vc44）`，仓内源码基线为 `4.5.3`（已标 `1.0.0/vc100001`）；本机 `cpp/llama.cpp` 上游可作参考，与仓内 JNI 包装的兼容性需编译验证。
4. **`local.properties`**：端侧令牌 `EI_SERVER_KEY` 不入库；出包时按需从签名环境注入，缺省为空。

补齐上述项后，在签名环境执行 `gradlew assembleRelease`，产物登记包名、大小、SHA-256 与 `apksigner` 证书指纹后挂到 Release `1.0.0`。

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
