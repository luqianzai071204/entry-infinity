# Entry Infinity 0.2.0 小米真机验收

2026-11-12。Xiaomi 14 Ultra（24031PN0DC），Android 16（API 36），HyperOS `OS3.0.308.0.WNACNXM`，系统 WebView `com.google.android.webview` `156.0.8078.47`。

| 项目 | 结果 | 证据 |
|---|---|---|
| 覆盖安装与启动 | 通过 | `adb install -r` 返回 Success，启动为 COLD / ok |
| 五个顶部标签 | 通过 | 首页、DSH、Codex、书库、WBOS 均可见 |
| 新窗口进入服务标签 | 通过 | 调试页的 `target=_blank` 同站链接选中 WBOS 标签 |
| 标签切换保留页面 | 通过 | 从 WBOS 返回首页后，调试页上的勾选状态仍在 |
| 返回键 | 通过 | WBOS 无网页历史时，系统返回键选中首页 |
| 错误隔离 | 通过 | Codex 断网报错；切回首页，调试页状态仍在；再切到 Codex 仍显示该标签的错误。随后恢复网络 |
| 冷启动入口恢复 | 通过 | 选中 WBOS 后强制停止并冷启动，选中的标签恢复为 WBOS |
| 主站与各服务授权后内容 | 未测 | 登录由用户本人完成 |
| 后台长连接、流式输出及低内存回收 | 未测 | 需要真实业务场景 |

构建命令为 `gradlew.bat :app:testDebugUnitTest :app:lintDebug :app:assembleDebug`。4 个单测通过，lint 无问题，debug APK 签名校验通过。正式包签名由所有者管理。

Debug APK SHA-256 为 `4FD23A922256772E0102179AE70F77F08730861AD74951E0FA21376FF79BF408`。
