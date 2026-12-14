# Android 发布记录

## 版本策略

- **对外 Release 版本号：`1.0.0`**（首个公开研究发布版），包内 `versionName` 即 `1.0.0`，`versionCode = 100001`。
- `versionCode` 另立 `100001` 段，与本地内部迭代 `1–59` 区分开；历史迭代基线 `4.5.3（versionCode 59）` 仅作迭代记录，不随公开包分发。
- 本地调试侧载仍可用 debug 构建（`applicationIdSuffix = .debug`）；正式签名包在本地签名环境出包后挂到 Release `1.0.0`。

## 构件与分发

- 签名 keystore、签名口令、`local.properties`（端侧令牌）均**不入库**；本仓无法直接复现正式签名包。
- 正式签名 APK 在本地签名环境构建后，作为 Release `1.0.0` 的资产上传；发布时在 Release 说明中登记包名、大小、SHA-256 与 `apksigner` 证书指纹。
- 历史迭代 APK（0.1.0–4.5.3）仅在本目录 `docs/` 留存实测记录与校验指纹，**不随公开 Release 分发**。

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
