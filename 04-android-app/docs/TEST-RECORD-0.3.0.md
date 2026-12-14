# Entry Infinity 0.3.0 小米真机记录

2026-11-12。Xiaomi 14 Ultra，Android 16，HyperOS `OS3.0.308.0.WNACNXM`，WebView `156.0.8078.47`。

| 项目 | 结果 | 证据 |
|---|---|---|
| 覆盖安装 | 通过 | debug 签名与 0.2.0 相同，`adb install -r` 返回 Success |
| 版本与冷启动 | 通过 | 安装版本为 0.3.0、versionCode 3，`am start -W` 返回 COLD / ok |
| 顶部标签 | 通过 | 首页、DSH、Codex、书库、WBOS、Memos 全部可见 |
| 本地字体 | 通过 | 断网打开测试页，WebView 的字体加载结果为「内置字体已载入」 |
| Memos 隔离 | 通过 | 断网切到 Memos 时只在该标签报错，切回首页仍显示已加载的测试页和字体 |
| Memos 线上入口 | 通过 | 恢复网络后，设备所有者确认点 Memos 进入随笔页 |
| 正式网页与 APK 对照 | 待发布 | 本地网页确认加载相同的 HarmonyOS Sans 字形，生产切换后才能复测 |

构建执行 `gradlew.bat :app:testDebugUnitTest :app:lintDebug :app:assembleDebug`，4 个单测通过，lint 通过。APK 签名校验通过，大小 14,076,694 字节。SHA-256 为 `82450937204DA77EF99832FA6034393FB3F82FF102133002122BFB510161B116`。

APK 内的 Regular、Medium 字体及许可均来自华为原包。测试比对了 APK 解出的字体哈希与网页响应解压后的字体哈希。
