package xyz.entryinfinity.app

import android.content.res.Configuration
import android.graphics.Color

internal enum class ThemeChoice(val label: Int) {
    SYSTEM(R.string.theme_system), LIGHT(R.string.theme_light), DARK(R.string.theme_dark);

    fun isDark(config: Configuration): Boolean = when (this) {
        LIGHT -> false
        DARK -> true
        SYSTEM -> config.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    }

    companion object {
        fun fromStored(value: String?): ThemeChoice = entries.firstOrNull { it.name == value } ?: SYSTEM
    }
}

/**
 * 与网页 wi-skin.css / ei-type.css 对齐的两套外观。
 * 日间 = 终末地：米白为地、黑为块、黄为点；夜间 = 罗德岛：黑为地、白为块、蓝为点。
 * block / onBlock 是「块」：选中项、品牌标记、底部当前项。
 * signal / onSignal 是「点」：只做小面积强调，不做大色块。
 */
internal data class UiAppearance(
    val surface: Int, val page: Int, val surfaceElevated: Int, val divider: Int,
    val text: Int, val muted: Int, val accent: Int, val accent2: Int,
    val signal: Int, val onSignal: Int,
    val selected: Int, val onAccent: Int, val success: Int,
    /** 大色块：日间=黑块，夜间=白块。选中项、品牌标记、底部当前项都用它。 */
    val block: Int, val onBlock: Int
) {
    companion object {
        fun forTheme(dark: Boolean) = if (dark) {
            UiAppearance(
                surface = Color.rgb(12, 17, 22),        // #0C1116
                page = Color.rgb(7, 10, 13),            // #070A0D
                surfaceElevated = Color.rgb(18, 24, 31),// #12181F
                divider = Color.rgb(28, 42, 54),        // #1C2A36
                text = Color.rgb(242, 245, 247),        // #F2F5F7
                muted = Color.rgb(147, 161, 173),       // #93A1AD
                accent = Color.rgb(62, 155, 214),       // #3E9BD6
                accent2 = Color.rgb(127, 185, 221),     // #7FB9DD
                signal = Color.rgb(228, 239, 0),        // #E4EF00 信号黄，深色下仍用品牌色
                onSignal = Color.rgb(10, 10, 10),       // #0A0A0A
                selected = Color.rgb(31, 44, 56),       // #1F2C38 深色下选中底，文字仍用 accent
                onAccent = Color.rgb(5, 9, 14),
                success = Color.rgb(95, 185, 138),      // #5FB98A
                block = Color.rgb(242, 245, 247),       // #F2F5F7 白块
                onBlock = Color.rgb(7, 10, 13)          // #070A0D
            )
        } else {
            UiAppearance(
                surface = Color.rgb(251, 248, 239),    // #FBF8EF
                page = Color.rgb(243, 239, 228),        // #F3EFE4
                surfaceElevated = Color.rgb(237, 233, 220), // #EDE9DC
                divider = Color.rgb(220, 215, 198),     // #DCD7C6
                text = Color.rgb(11, 11, 11),           // #0B0B0B
                muted = Color.rgb(110, 106, 92),        // #6E6A5C
                accent = Color.rgb(29, 78, 111),        // #1D4E6F
                accent2 = Color.rgb(58, 107, 140),      // #3A6B8C
                signal = Color.rgb(228, 239, 0),        // #E4EF00
                onSignal = Color.rgb(10, 10, 10),       // #0A0A0A
                selected = Color.rgb(31, 44, 56),       // #1F2C38 深色下选中底，文字仍用 accent
                onAccent = Color.rgb(248, 246, 238),
                success = Color.rgb(60, 107, 74),       // #3C6B4A
                block = Color.rgb(11, 11, 11),          // #0B0B0B 黑块
                onBlock = Color.rgb(243, 239, 228)      // #F3EFE4
            )
        }
    }
}
