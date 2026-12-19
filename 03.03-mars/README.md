# 03.03-mars · Android 客户端

> 分类号 **03.03** · Mars 火星 · 前台　｜　规范见 [../04.01-vesta/CLASSIFICATION.md](../04.01-vesta/CLASSIFICATION.md)

Entry Infinity 是 `https://entryinfinity.xyz/` 的专用 Android 客户端。它使用设备自带的系统 WebView。applicationId 为 `xyz.entryinfinity.one`（namespace `xyz.entryinfinity.app`），测试包加 `.debug` 后缀。最低 Android 8（API 26）。启动图标为临时的 ∞ 标识。

## 构建与安装

在 Android Studio 打开工程根目录，或在安装了 JDK 17、Android API 35 平台和 Build Tools 35.0.0 的 PC 上执行：

```powershell
.\gradlew.bat :app:testDebugUnitTest :app:lintDebug :app:assembleDebug
adb devices -l
adb -s <设备序列号> install -r app/build/outputs/apk/debug/app-debug.apk
adb -s <设备序列号> shell am start -n xyz.entryinfinity.one.debug/xyz.entryinfinity.app.MainActivity
```

macOS/Linux 使用 `./gradlew`。构建输出位于 `app/build/outputs/apk/debug/`，单测报告位于 `app/build/reports/tests/testDebugUnitTest/`，lint 报告位于 `app/build/reports/`。

debug 包用于测试侧载。正式侧载包由所有者在 Android Studio 的 **Generate Signed Bundle / APK** 中选择 APK 并自行签名。keystore 放在仓库外。使用 `apksigner verify --verbose --print-certs` 和 `Get-FileHash -Algorithm SHA256` 记录正式包的签名及校验值。

## 首版行为

- 站内主框架只接受主域 HTTPS 443。合规站外 HTTPS 进入 Custom Tabs。主站、`/dsh`、`/harness/` 和 `/codex/` 可在应用内导航。独立服务 401/403 有专门提示，服务授权由网站完成。
- 使用网站表单和网站退出入口。应用不自动提交登录、不记录凭据。WebView 管理会话。顶部提供首页、DSH、Codex、书库、WBOS 和 Memos 六个标签，首次选中时加载，切换后保留各自页面。返回键优先使用当前标签的网页历史，服务标签无历史时回首页，首页无历史时两秒内再次按下退出。
- 界面使用内置的 HarmonyOS Sans SC Regular 和 Medium，取自华为官方字体包，原文件随 APK 分发。版权及许可见 `app/src/main/res/raw/harmonyos_sans_license.txt`。Entry Infinity 自有网页引用相同字体，WebView 对两个已知版本的字体请求直接读取 APK 内置资源。
- 冷启动恢复上次选中的服务入口。长按标签可刷新或回到服务入口。「更多 → 最近访问」保存至多 50 条符合白名单的入口，可暂停或清空。含查询参数的链接及授权跳转不会进入记录。
- 普通 HTTPS 附件会先安全下载至临时文件，再唤起系统保存界面。初始位置请求公共 Downloads，最终由用户每次选择，初始位置是否生效取决于设备的文档选择器。下载上限 200 MB，自动重定向关闭并手工逐跳校验。
- 「更多 → 下载记录」保存至多 50 条下载结果。已保存文件可通过系统打开或分享。下载重试所需的链接仅在当前进程内保留。应用重启后可回来源服务重新下载。
- 「更多 → 主题」提供跟随系统、浅色和深色。改变实际配色时，确认后重新加载服务入口。应用将主题传给 Entry Infinity 自有网页，网页需部署配套主题资源。各独立服务仍由自身页面决定配色。
- 「诊断」显示应用、Android 和 WebView 版本。debug 版的「测试下载 favicon.svg」和「测试文件选择」可验证宿主能力。文件选择测试页随 debug 包提供，所选文件数量仅在本地测试页显示。
- 会话 Cookie 仅在校验通过的站内下载请求中临时附加。应用不启用明文、混合内容、第三方 Cookie、本地文件访问或 JS bridge。

## 已知限制

- 当前站点的 blob 导出显示无法直接保存的提示。浏览器需要自己的登录会话。
- 当前工作台标签页历史由站点实现决定。首版沿用站点现状，保留真实 WebView 页面历史。
- 文件选择支持文件、图片、多选与取消。网站端真实上传 T28 未验收。
- 旧 WebView 可能无法运行工作台，诊断会提示升级。
- 真机记录位于 `docs/TEST-RECORD.md` 和对应版本的 `docs/TEST-RECORD-*.md`。登录由设备所有者在手机上操作。

## 版本

- 1.0.0（versionCode 100001）仓库当前对外 Release 基线，包内 `versionName = 1.0.0`；`versionCode` 另立 100001 段，与本地内部迭代 1–59 区分。旧历史包仅记录校验指纹，不随发布分发。4.5.3（vc59）及更早迭代以 `docs/` 实测记录为准。
- 仓里另有 Gradle、工具链、第三方库、测试机型系统、站点 release、数据契约等 6 套数字，逐层含义见 `RELEASE.md`「版本号分层对照」。
- 4.1.0（versionCode 51）端侧模型改成「清单多选」：q3 0.7（Qwen3 0.6B / Q3_K_M）与 q4 1.5（Qwen2.5 1.5B / Q4_K_M）并列，Q2 1.5 下线；模型条目带 template / stop，Qwen3 走 `/no_think` 并命中停止串即截断。换模型会真正释放旧句柄再加载；下载支持断点续传与空间预检，换名残留自动清理。端侧服务默认只监听 127.0.0.1，局域网访问改为显式开关；pair token 收窄为只读能力，CORS 从 `*` 收到自有站点，token 比较改常量时间。外壳参考 Via 重做：48dp 顶栏 + 五项底栏（首页 / 文档库 / 书库 / DSH / 更多），横竖屏切换只重建外壳、复用同一个 WebView 不再整页重载，宽屏面板居中限宽 640dp，正文最小字号提到 12sp，主按钮统一用黑块。删掉从未被加载的 `ui-tokens.json` 与 `patch-theme.*`，系统控件强调色从紫色对齐到米色/黑。深色下重新用回信号黄做强调色、设置页在横屏收成 760dp 阅读列；返回键在站内 SPA 换页后先回上一页而不是直接退出；`ei-outbox.db` 改单例并在端侧服务销毁时关闭，去掉启动时的 db leaked 警告。
- 0.6.1（versionCode 13）从 Kotlin 工程重编。外部 HTTPS 链接与纯文本分享沿用 WebView 的同源校验。DSH 的两个入口复用已打开的标签，服务返回 401 时提供主站登录与手动重试。来自 0.6.0 二进制补丁的应用锁、打印和桌面快捷方式未移植。
- 0.1.0（versionCode 1）加入安全 WebView 容器、原生文件选择、受限下载及诊断。
- 0.2.0（versionCode 2）加入五个服务标签、逐标签返回与错误状态，以及冷启动入口恢复。
- 0.3.0（versionCode 3）加入 Memos，整理顶部服务栏并内置两种字重的 HarmonyOS Sans SC。
- 0.4.0（versionCode 4）加入下载记录、标签菜单、最近访问及深浅色主题。

## Android 链接验证

安装正式签名 APK 后，Android 的自动打开功能需要服务器通过 HTTPS 直接提供 `/.well-known/assetlinks.json`，内容应包含正式包名 `xyz.entryinfinity.one` 和该 APK 的 SHA-256 签名证书指纹。用 `apksigner verify --print-certs` 读取指纹。测试包使用 `xyz.entryinfinity.one.debug`，与正式包分别验证。服务器关联待发布。

在 Android 12 或以上的兼容设备上，可用 `adb shell pm verify-app-links --re-verify xyz.entryinfinity.one` 发起验证，用 `adb shell pm get-app-links xyz.entryinfinity.one` 检查结果，再从浏览器和分享面板分别打开 `https://entryinfinity.xyz/harness/`。

## 本仓未包含（脱敏 / 体积）

- `local.properties`：端侧令牌 `EI_SERVER_KEY`（`X-EI-Edge` 凭证）在本机该文件内，不入库；构建时缺省为空。
- `keystore/` 与签名口令：release 签名 keystore 本体与口令不入库；口令改从 gradle 属性或环境变量（`EI_STORE_PASSWORD` / `EI_KEY_PASSWORD`）读取。本仓无法直接复现正式签名包。
- 内嵌 `cpp/llama.cpp/`：上游第三方源码，不整体复制；本地按上游 llama.cpp 引入。`cpp/ei_llama.cpp` 为本项目 JNI 包装。
- `app/libs/sherpa.aar`（端侧朗读预编译库）、`res/font/` 字体二进制、编译中间产物（`.cxx/`、`build/`）未入库；`res/raw/` 仅保留字体许可文本。

## 这是什么

`https://entryinfinity.xyz/` 的**专用 Android 客户端**：一层薄壳，用设备自带系统 WebView 加载本站页面，补上原生侧才有的能力（下载、外链、返回栈、离线提示）。`applicationId = xyz.entryinfinity.one`，namespace `xyz.entryinfinity.app`，版本 1.0.0。

## 结构

| 路径 | 内容 |
| --- | --- |
| `app/` | 应用模块：`build.gradle.kts`（compileSdk / applicationId / 签名）、Kotlin 源码、资源与 `AndroidManifest.xml` |
| `core/` | 与界面无关的公共逻辑 |
| `gradle/` + `gradlew` / `gradlew.bat` | Wrapper，锁定 Gradle 版本 |
| `docs/` `RELEASE.md` | 说明与发版记录 |

体量：70 个文件 / 1.1M，Kotlin 41、Markdown 10、XML 7。

## 怎么跑

需要 JDK 17 + Android API 35 + Build Tools 35.0.0：

```powershell
.\gradlew.bat :app:testDebugUnitTest :app:lintDebug :app:assembleDebug
```

装到手机：`adb install -r app\build\outputs\apk\debug\app-debug.apk`。

## 数据与凭据

- 无内嵌账号、无硬编码密钥；登录态走 WebView 里的站点 Cookie。
- 签名文件（`*.jks` / `keystore.properties`）不入库，发版机本地保管。

## 实测

2026-12-16：

- 工程结构核对：Gradle Wrapper、`settings.gradle.kts`、`app/build.gradle.kts` 均在，`applicationId` / `versionName` 与发版记录一致。
- **未构建、未装真机**：本机是 Ubuntu 服务器，没有 Android SDK 与 Build Tools 35，也没有连接设备。构建需在你 Windows 侧做，本仓不写"已通过 lint/单测"这种没跑过的话。

## 相关

- `03.02-ceres` — 客户端加载的页面由它提供。
- `03.04-enceladus` — 页面配色排版，客户端内观感随它变。
