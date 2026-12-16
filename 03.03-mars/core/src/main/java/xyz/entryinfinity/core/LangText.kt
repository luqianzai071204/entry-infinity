package xyz.entryinfinity.core

/**
 * 朗读语言判定与数字改写。
 *
 * 中文读法交给 [SpeechText]（汉字），俄语、英语在这里各自做数字 / 年份 / 时间改写。
 * 为什么必须自己改：Supertonic 内置的规范化只对英语数字可靠，俄语年份会读成
 * "две тысячи двадцатом"（2026 读成 2020 的格），"9:30" 直接念成乱码；
 * 而 matcha 对阿拉伯数字更是完全不给面子。所以朗读前统一在客户端改写。
 */
object LangText {

    const val RU = "ru"
    const val EN = "en"
    const val ZH = "zh"

    /** 按字符集占比判语种：西里尔优先，其次汉字，其余按英语。 */
    fun detect(text: String): String {
        var cyr = 0
        var han = 0
        var lat = 0
        for (c in text) {
            when {
                c in '\u0400'..'\u04FF' -> cyr++
                c in '\u4E00'..'\u9FFF' -> han++
                c in 'A'..'Z' || c in 'a'..'z' -> lat++
            }
        }
        return when {
            cyr > 0 && cyr >= han && cyr >= lat -> RU
            han > 0 && han >= lat -> ZH
            else -> EN
        }
    }

    /** 朗读前把正文改写成该语言的口语读法。 */
    fun prepare(text: String, lang: String): String = when (lang) {
        RU -> ru(text)
        EN -> en(text)
        else -> SpeechText.normalize(text)
    }

    // ---------------------------------------------------------------- 俄语

    private val RU_ONES = arrayOf(
        "ноль", "один", "два", "три", "четыре", "пять", "шесть", "семь", "восемь", "девять"
    )
    private val RU_TEENS = arrayOf(
        "десять", "одиннадцать", "двенадцать", "тринадцать", "четырнадцать",
        "пятнадцать", "шестнадцать", "семнадцать", "восемнадцать", "девятнадцать"
    )
    private val RU_TENS = arrayOf(
        "", "", "двадцать", "тридцать", "сорок", "пятьдесят",
        "шестьдесят", "семьдесят", "восемьдесят", "девяносто"
    )
    private val RU_HUNDREDS = arrayOf(
        "", "сто", "двести", "триста", "четыреста",
        "пятьсот", "шестьсот", "семьсот", "восемьсот", "девятьсот"
    )

    private fun ruBelow1000(n: Int, fem: Boolean): String {
        if (n <= 0) return ""
        val sb = StringBuilder()
        val h = n / 100
        if (h > 0) sb.append(RU_HUNDREDS[h]).append(' ')
        val r = n % 100
        if (r in 10..19) {
            sb.append(RU_TEENS[r - 10])
        } else {
            val t = r / 10
            val u = r % 10
            if (t > 0) sb.append(RU_TENS[t]).append(' ')
            if (u > 0) sb.append(if (u == 1 && fem) "одна" else if (u == 2 && fem) "две" else RU_ONES[u])
        }
        return sb.toString().trim()
    }

    private fun ruPlural(n: Long, one: String, few: String, many: String): String {
        val n100 = (n % 100).toInt()
        val n10 = (n % 10).toInt()
        return when {
            n100 in 11..14 -> many
            n10 == 1 -> one
            n10 in 2..4 -> few
            else -> many
        }
    }

    /** 基数词：350 → триста пятьдесят。 */
    fun ruCardinal(value: Long, fem: Boolean = false): String {
        if (value == 0L) return "ноль"
        var x = value
        val parts = ArrayList<String>()
        val millions = x / 1_000_000
        x %= 1_000_000
        val thousands = x / 1000
        x %= 1000
        if (millions > 0) {
            parts.add(ruBelow1000(millions.toInt(), false) + " " +
                ruPlural(millions, "миллион", "миллиона", "миллионов"))
        }
        if (thousands > 0) {
            parts.add(ruBelow1000(thousands.toInt(), true) + " " +
                ruPlural(thousands, "тысяча", "тысячи", "тысяч"))
        }
        if (x > 0) parts.add(ruBelow1000(x.toInt(), fem))
        return parts.joinToString(" ").trim()
    }

    // 序数词只做到"最后一段"，够读年份（2026 → две тысячи двадцать шестой）
    private val RU_ORD_STEM = arrayOf(
        "", "перв", "втор", "трет", "четвёрт", "пят", "шест", "седьм", "восьм", "девят",
        "десят", "одиннадцат", "двенадцат", "тринадцат", "четырнадцат", "пятнадцат",
        "шестнадцат", "семнадцат", "восемнадцат", "девятнадцат", "двадцат", "тридцат",
        "сороков", "пятидесят", "шестидесят", "семидесят", "восьмидесят", "девяност",
        "сот", "двухсот", "трёхсот", "четырёхсот", "пятисот", "шестисот", "семисот",
        "восьмисот", "девятисот"
    )
    private val RU_ORD_STRESSED = setOf(2, 6, 7, 8, 22) // второй / шестой / седьмой / восьмой / сороковой

    /** case: nom / gen / dat / acc / ins / pre；只处理 1..999。 */
    private fun ruOrdinal(n: Int, case: String): String {
        if (n <= 0) return ""
        if (n == 3) { // третий 是软变化，单独给
            return when (case) {
                "gen" -> "третьего"
                "dat" -> "третьему"
                "ins" -> "третьим"
                "pre" -> "третьем"
                else -> "третий"
            }
        }
        var prefix = ""
        val idx: Int
        when {
            n < 20 -> idx = n
            n < 100 && n % 10 == 0 -> idx = 18 + n / 10          // 20 → двадцат … 90 → девяност
            n < 100 -> { prefix = RU_TENS[n / 10] + " "; idx = n % 10 }
            n % 100 == 0 -> idx = 27 + n / 100                    // 100 → сот … 900 → девятисот
            n in 100..199 && n % 100 < 20 -> { prefix = "сто "; idx = n % 100 }
            else -> {
                prefix = RU_HUNDREDS[n / 100] + " "
                val r = n % 100
                if (r < 20) idx = r
                else if (r % 10 == 0) idx = 18 + r / 10
                else {
                    prefix += RU_TENS[r / 10] + " "
                    idx = r % 10
                }
            }
        }
        if (idx !in RU_ORD_STEM.indices) return prefix.trim()
        val end = when (case) {
            "gen" -> "ого"
            "dat" -> "ому"
            "ins" -> "ым"
            "pre" -> "ом"
            else -> if (idx in RU_ORD_STRESSED) "ой" else "ый"
        }
        return (prefix + RU_ORD_STEM[idx] + end).trim()
    }

    /** 年份：2026 году → две тысячи двадцать шестом году。 */
    private fun ruYear(year: Int, case: String): String {
        val thousands = year / 1000
        val rest = year % 1000
        val head = if (thousands > 0)
            ruCardinal(thousands.toLong(), true) + " " +
                ruPlural(thousands.toLong(), "тысяча", "тысячи", "тысяч")
        else ""
        val tail = when {
            rest == 0 && thousands > 0 -> when (case) {
                "gen" -> "тысячного"
                "dat" -> "тысячному"
                "ins" -> "тысячным"
                "pre" -> "тысячном"
                else -> "тысячный"
            }
            else -> ruOrdinal(rest, case)
        }
        return (listOf(head, tail).filter { it.isNotBlank() }).joinToString(" ")
    }

    private fun ruCaseOf(word: String): String = when (word) {
        "году", "году." -> "pre"
        "года" -> "gen"
        "годом" -> "ins"
        else -> "nom"
    }

    /** 俄语正文改写：年份、时间、小数、百分数、普通整数。 */
    fun ru(text: String): String {
        if (text.isEmpty()) return text
        var s = text

        // 0) 日期：11 декабря → одиннадцатого декабря（口语里日期用属格序数）
        s = Regex("""\b(\d{1,2})\s+(января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)""")
            .replace(s) { m ->
                val d = m.groupValues[1].toInt()
                if (d in 1..31) ruOrdinal(d, "gen") + " " + m.groupValues[2] else m.value
            }

        // 1) 年份：в 2026 году / 2026 год / 2026 г.
        s = Regex("""(\d{4})\s*(году|года|годом|год|г\.)""").replace(s) { m ->
            ruYear(m.groupValues[1].toInt(), ruCaseOf(m.groupValues[2])) + " " + m.groupValues[2]
        }

        // 2) 百分数：85% → восемьдесят пять процентов
        s = Regex("""(\d+(?:[.,]\d+)?)\s*%""").replace(s) { m ->
            val raw = m.groupValues[1].replace(',', '.')
            val n = raw.toDoubleOrNull()
            if (n == null) raw else {
                val v = Math.round(n)
                ruCardinal(v) + " " + ruPlural(v, "процент", "процента", "процентов")
            }
        }

        // 3) 时间：9:30 → девять тридцать；9:05 → девять ноль пять
        s = Regex("""\b(\d{1,2}):(\d{2})\b""").replace(s) { m ->
            val h = m.groupValues[1].toInt()
            val mi = m.groupValues[2].toInt()
            val hh = ruCardinal(h.toLong(), true)
            when {
                mi == 0 -> "$hh ноль ноль"
                mi < 10 -> "$hh ноль " + ruCardinal(mi.toLong())
                else -> "$hh " + ruCardinal(mi.toLong())
            }
        }

        // 4) 小数：3,5 → три целых пять десятых
        s = Regex("""\d+[.,]\d+""").replace(s) { m ->
            val v = m.value.replace(',', '.')
            val parts = v.split(".")
            val ip = parts[0].toLongOrNull() ?: 0L
            val frac = parts[1]
            val fv = frac.toLongOrNull() ?: 0L
            val intWord = when (ip % 10) {
                1L -> if (ip % 100 == 11L) ruCardinal(ip) + " целых" else "одна целая"
                2L -> if (ip % 100 == 12L) ruCardinal(ip) + " целых" else "две целых"
                else -> ruCardinal(ip) + " целых"
            }
            val fracWord = when {
                frac.length == 1 && fv == 1L -> "одна десятая"
                frac.length == 1 -> ruCardinal(fv) + " десятых"
                frac.length == 2 && fv % 10 == 1L && fv % 100 != 11L -> ruCardinal(fv, true) + " сотая"
                frac.length == 2 && fv % 10 in 2L..4L && fv % 100 !in 12L..14L -> ruCardinal(fv) + " сотых"
                else -> ruCardinal(fv) + " сотых"
            }
            "$intWord $fracWord"
        }

        // 5) 普通整数
        s = Regex("""\d+""").replace(s) { m ->
            val t = m.value
            when {
                t.length > 9 -> t.map { c -> RU_ONES[c - '0'] }.joinToString(" ")
                t.length >= 5 && t.startsWith("0") -> t.map { c -> RU_ONES[c - '0'] }.joinToString(" ")
                else -> ruCardinal(t.toLongOrNull() ?: 0L)
            }
        }
        return s
    }

    // ---------------------------------------------------------------- 英语

    private val EN_SMALL = arrayOf(
        "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
        "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen",
        "seventeen", "eighteen", "nineteen"
    )
    private val EN_TENS = arrayOf(
        "", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"
    )

    fun enCardinal(value: Long): String {
        if (value == 0L) return "zero"
        val parts = ArrayList<String>()
        var x = value
        val billion = x / 1_000_000_000L; x %= 1_000_000_000L
        val million = x / 1_000_000L; x %= 1_000_000L
        val thousand = x / 1000L; x %= 1000L
        if (billion > 0) parts.add(enBelow1000(billion.toInt()) + " billion")
        if (million > 0) parts.add(enBelow1000(million.toInt()) + " million")
        if (thousand > 0) parts.add(enBelow1000(thousand.toInt()) + " thousand")
        if (x > 0) parts.add(enBelow1000(x.toInt()))
        return parts.joinToString(" ")
    }

    private fun enBelow1000(n: Int): String {
        val sb = StringBuilder()
        val h = n / 100
        if (h > 0) sb.append(EN_SMALL[h]).append(" hundred")
        val r = n % 100
        if (r > 0) {
            if (sb.isNotEmpty()) sb.append(" and ")
            if (r < 20) sb.append(EN_SMALL[r])
            else {
                sb.append(EN_TENS[r / 10])
                if (r % 10 > 0) sb.append('-').append(EN_SMALL[r % 10])
            }
        }
        return sb.toString()
    }

    private fun enYear(y: Int): String {
        if (y in 2000..2009) return "two thousand" + if (y > 2000) " and " + EN_SMALL[y - 2000] else ""
        if (y < 1000) return enCardinal(y.toLong())
        val hi = y / 100
        val lo = y % 100
        return if (lo == 0) enCardinal(hi.toLong()) + " hundred"
        else enCardinal(hi.toLong()) + " " + if (lo < 10) "oh " + EN_SMALL[lo] else enCardinal(lo.toLong())
    }

    private val EN_ORD_UNIT = arrayOf(
        "", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth"
    )
    private val EN_ORD_TEEN = arrayOf(
        "tenth", "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth",
        "sixteenth", "seventeenth", "eighteenth", "nineteenth"
    )
    private val EN_ORD_TENS = arrayOf(
        "", "", "twentieth", "thirtieth", "fortieth", "fiftieth", "sixtieth", "seventieth", "eightieth", "ninetieth"
    )

    /** 序数词：11 → eleventh，21 → twenty-first。 */
    fun enOrdinal(n: Int): String = when {
        n <= 0 -> "zeroth"
        n < 10 -> EN_ORD_UNIT[n]
        n < 20 -> EN_ORD_TEEN[n - 10]
        n % 10 == 0 && n / 10 in 2..9 -> EN_ORD_TENS[n / 10]
        n < 100 -> EN_TENS[n / 10] + "-" + EN_ORD_UNIT[n % 10]
        else -> enCardinal(n.toLong()) + "th"
    }

    private const val EN_MONTHS =
        "January|February|March|April|May|June|July|August|September|October|November|December"

    /** 英语正文改写：年份、时间、小数、百分数、普通整数。 */
    fun en(text: String): String {
        if (text.isEmpty()) return text
        var s = text

        // 日期先处理：December 11 → December eleventh；11th → eleventh
        s = Regex("\\b(" + EN_MONTHS + ")\\s+(\\d{1,2})\\b").replace(s) { m ->
            val d = m.groupValues[2].toInt()
            if (d in 1..31) m.groupValues[1] + " " + enOrdinal(d) else m.value
        }
        s = Regex("""\b(\d{1,2})(st|nd|rd|th)\b""").replace(s) { m ->
            enOrdinal(m.groupValues[1].toInt())
        }

        s = Regex("""\b(1[0-9]{3}|20[0-9]{2})\b""").replace(s) { m -> enYear(m.value.toInt()) }

        s = Regex("""\b(\d{1,2}):(\d{2})\b""").replace(s) { m ->
            val h = m.groupValues[1].toInt()
            val mi = m.groupValues[2].toInt()
            when {
                mi == 0 -> enCardinal(h.toLong()) + " o'clock"
                mi < 10 -> enCardinal(h.toLong()) + " oh " + EN_SMALL[mi]
                else -> enCardinal(h.toLong()) + " " + enCardinal(mi.toLong())
            }
        }

        s = Regex("""(\d+(?:\.\d+)?)\s*%""").replace(s) { m ->
            val v = m.groupValues[1]
            val parts = v.split(".")
            val base = enCardinal(parts[0].toLongOrNull() ?: 0L)
            val tail = if (parts.size > 1) " point " + parts[1].map { c -> EN_SMALL[c - '0'] }.joinToString(" ") else ""
            base + tail + " percent"
        }

        s = Regex("""\d+\.\d+""").replace(s) { m ->
            val parts = m.value.split(".")
            enCardinal(parts[0].toLongOrNull() ?: 0L) + " point " +
                parts[1].map { c -> EN_SMALL[c - '0'] }.joinToString(" ")
        }

        s = Regex("""\d+""").replace(s) { m ->
            val t = m.value
            if (t.length >= 7) t.map { c -> EN_SMALL[c - '0'] }.joinToString(" ")
            else enCardinal(t.toLongOrNull() ?: 0L)
        }
        return s
    }
}