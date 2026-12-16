# Entry Infinity 0.4.0 验收记录

2026-11-12。小米 14 Ultra（24031PN0DC），Android 16，HyperOS `OS3.0.308.0.WNACNXM`，Android System WebView `156.0.8078.47`。在已有 0.3.0 的设备上覆盖安装 debug APK。

| 场景 | 结果 | 观察 |
| --- | --- | --- |
| 覆盖安装和冷启动 | 通过 | `adb install -r` 成功，强制停止后启动正常。 |
| 下载与保存 | 通过 | 下载主站 `favicon.svg`，在系统保存界面选公共 Downloads，记录显示已保存。 |
| 下载记录与文件授权跨重启 | 通过 | 强制停止后仍可找到记录，通过记录进入 Android 分享选择器，随后退出选择器。 |
| 标签长按和刷新 | 通过 | WBOS 长按显示刷新页面、回到服务入口，执行刷新后可切回首页。 |
| 最近访问 | 通过 | 最近访问出现 WBOS 条目，暂停、恢复和清空确认均可进入。在清空确认处取消。 |
| Android 主题与 WebView | 通过 | 切深色后诊断页报告实际 WebView 配色为深色，内置字体载入。随后恢复跟随系统并冷启动。 |
| 自有网页主题 | 本地通过，线上待测 | 本地候选验证 320、390、820、1440 像素宽度及应用主题覆盖浏览器系统配色。线上待执行静态资源发布。 |
| 独立服务的深色外观、下载失败重试、其他设备 | 本轮未测 | 这次真机回归覆盖小米 14 Ultra 和上述场景。 |
| 网站真实上传 T28 | 未验收 | 文件选择器和网站上传是两个独立验收项。 |

构建执行 `./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug` 的 Windows wrapper，5 个单元测试通过，lint 无问题，debug APK 构建成功。

APK SHA-256 `E998913A381C78D0C96EE16F44A86AC99E9DD2A7F807B604EFA1911DB1995648`。
