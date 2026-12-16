package xyz.entryinfinity.app

/**
 * 第三方服务页面的「超轻量主题层」。
 *
 * 只做四件事：换纸底、换字体、圆角归零、把主按钮换成信号黄。
 * 不碰布局、不碰尺寸、不碰第三方业务组件——升级第三方时这层样式不会连带失效。
 */
internal object WebSkin {
    private const val BASE = """
html,body{background:#F4F1E8 !important;color:#0A0A0A !important;}
body{font-family:'HarmonyOS Sans SC','Noto Sans SC',system-ui,-apple-system,sans-serif !important;}
"""

    /** DeepSeek Harness：白底极简 SPA。 */
    val DSH: String = BASE + """
body *{border-radius:0 !important;box-shadow:none !important;}
button{background:transparent !important;color:#0A0A0A !important;border:1px solid #DCD7C6 !important;}
button[type='submit'],button[data-ei-send='1']{background:#E4EF00 !important;border-color:#E4EF00 !important;}
textarea,input,[contenteditable='true']{background:#FFFFFF !important;border:1px solid #DCD7C6 !important;color:#0A0A0A !important;}
"""

    /** 书库：网页端已由 nginx 注入，这里做兜底，保证 APK 内一致。 */
    val CALIBRE: String = BASE + """
body *{border-radius:0 !important;}
"""
}
