package xyz.entryinfinity.core

/**
 * 朗读前的文本整理。
 *
 * 端侧 TTS（matcha-icefall-zh-baker）只认汉字读音，遇到阿拉伯数字会念成
 * "202又错的年凑1二" 这类乱码；系统 TTS 也会把 3.5G、12/11 读得别扭。
 * 这里把阿拉伯数字统一改写成中文读法，保留英文单词与标点。
 */
object SpeechText {

    private const val DIGITS = "零一二三四五六七八九"
    private val SMALL_UNIT = arrayOf("", "十", "百", "千")
    private val BIG_UNIT = arrayOf("", "万", "亿")

    /** 读整串数字（年份、编号、电话）：逐位念。 */
    fun digitWise(s: String): String = buildString {
        for (c in s) {
            if (c in '0'..'9') append(DIGITS[c - '0']) else append(c)
        }
    }

    /** 读数值（12 → 十二，105 → 一百零五）。超过 8 位按逐位念。 */
    fun value(s: String): String {
        val raw = s.trimStart('0').ifEmpty { "0" }
        if (raw.length > 8) return digitWise(s)
        val n = raw.toLongOrNull() ?: return digitWise(s)
        return readLong(n)
    }

    private fun readLong(n: Long): String {
        if (n == 0L) return "零"
        val groups = ArrayList<Int>() // 低位在前，每段四位
        var x = n
        while (x > 0) {
            groups.add((x % 10000L).toInt())
            x /= 10000L
        }
        val sb = StringBuilder()
        var needZero = false
        for (i in groups.indices.reversed()) {
            val g = groups[i]
            if (g == 0) {
                if (sb.isNotEmpty()) needZero = true
                continue
            }
            if (sb.isNotEmpty() && (needZero || g < 1000)) sb.append("零")
            sb.append(readGroup(g))
            if (i > 0) sb.append(BIG_UNIT[i])
            needZero = false
        }
        var out = sb.toString()
        if (out.startsWith("一十")) out = out.substring(1) // 十二 而不是 一十二
        return out
    }

    /** 读 1..9999 的一段：10005 的后四位 5 → 五（前导零由调用方补）。 */
    private fun readGroup(g: Int): String {
        val sb = StringBuilder()
        var started = false
        var unit = 1000
        var idx = 3
        while (unit > 0) {
            val d = g / unit % 10
            if (d != 0) {
                sb.append(DIGITS[d])
                sb.append(SMALL_UNIT[idx])
                started = true
            } else if (started && sb.isNotEmpty() && sb.last() != '零') {
                sb.append('零')
            }
            unit /= 10
            idx--
        }
        return sb.toString().trimEnd('零')
    }

    /**
     * 把一段正文改写成适合朗读的汉字形式。
     * 已按"百分号 → 年份 → 时间 → 小数 → 普通整数"的顺序处理，避免互相覆盖。
     */
    fun normalize(text: String): String {
        if (text.isEmpty()) return text
        var s = text

        // 1) 百分数：12.5% → 百分之十二点五
        s = Regex("""(\d+(?:\.\d+)?)\s*%""").replace(s) { m -> "百分之" + decimal(m.groupValues[1]) }

        // 2) 年份：2026年 → 二零二六年（四位数字后跟 年/年代）
        s = Regex("""(\d{4})\s*(?=年)""").replace(s) { m -> digitWise(m.groupValues[1]) }

        // 3) 时间：10:30 → 十点三十
        s = Regex("""(\d{1,2}):(\d{2})""").replace(s) { m ->
            value(m.groupValues[1]) + "点" + (if (m.groupValues[2] == "00") "整" else value(m.groupValues[2]))
        }

        // 4) 小数：3.5 → 三点五
        s = Regex("""\d+\.\d+""").replace(s) { m -> decimal(m.value) }

        // 5) 普通整数
        s = Regex("""\d+""").replace(s) { m ->
            val t = m.value
            when {
                t.length >= 6 -> digitWise(t)   // 电话、单号、身份证片段
                t.length == 4 && t.startsWith("0") -> digitWise(t)
                else -> value(t)
            }
        }
        return s
    }

    private fun decimal(s: String): String {
        val parts = s.split(".")
        val head = value(parts[0])
        val tail = digitWise(parts.getOrElse(1) { "" })
        return if (tail.isEmpty()) head else "$head" + "点" + tail
    }
}