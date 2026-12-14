package xyz.entryinfinity.core

/**
 * 中文检索词：没有分词器也能用的 2-gram 方案。
 *
 * 踩过的坑：上一版把整句当子串（"计算机学院转专业面向哪个年级"在 2.3 万个块里
 * 一次都匹配不到），后来又试过按空格切——中文没有空格，整句还是切不开。
 * 这里改成：去掉疑问词/虚词 → 中文按滑动 2-gram、拉丁按整词 → 最多 10 个。
 * 排序在调用方做，按"命中 gram 比例 + 标题命中比例"打分。
 */
object AskTerms {

    private val STOP_WORDS = listOf(
        "什么", "哪个", "哪些", "多少", "怎么", "怎样", "如何", "为什么", "是不是", "有没有",
        "请问", "帮我", "告诉我", "介绍", "说明", "解释", "总结", "概括", "一下", "相关",
        "关于", "区别", "不同", "以及", "还有", "并且", "但是", "因为", "所以", "可以",
        "需要", "应该", "一个", "时候", "现在", "目前", "具体", "主要", "一般", "通常",
    )

    /** 两个都是虚词的 gram 直接丢（"的作"这种），只沾一个字的保留。 */
    private val STOP_CHARS = (
        "的了呢吗吧啊呀是和与或在有会能要就都也很更最不没我你他她它这那些个中上下来去做说看好" +
            "多少大小里对从到把被让给用以及其之于而并等着过得"
        ).toSet()

    private val PUNCT = Regex("[\\p{P}\\p{S}]+")

    fun grams(query: String, max: Int = 10): List<String> {
        var s = query
        for (w in STOP_WORDS) s = s.replace(w, " ")
        val out = LinkedHashSet<String>()
        for (chunk in PUNCT.replace(s, " ").split(Regex("\\s+"))) {
            if (chunk.isEmpty()) continue
            if (chunk.any { it.code < 128 }) {
                val t = chunk.lowercase().trim('.')
                if (t.length >= 2) out += t
                continue
            }
            var i = 0
            while (i + 2 <= chunk.length) {
                val g = chunk.substring(i, i + 2)
                if (!(g[0] in STOP_CHARS && g[1] in STOP_CHARS)) out += g
                i++
            }
        }
        // 单字放开：问"慧琳"这种只有一个字的词，2-gram 切不出任何东西，
        // 整条检索直接空转。只在"一个词都没切出来"时退回单字，不影响正常查询的词面。
        if (out.isEmpty()) {
            for (ch in PUNCT.replace(s, " ")) {
                if (ch.code < 128 || ch.isWhitespace()) continue
                if (ch in STOP_CHARS) continue
                out += ch.toString()
                if (out.size >= 4) break
            }
        }
        val list = out.toList()
        if (list.size <= max) return list
        // 均匀抽：整句的头尾都要覆盖，不要只取前 10 个字
        val step = list.size.toFloat() / max
        return (0 until max).map { list[(it * step).toInt().coerceAtMost(list.size - 1)] }.distinct()
    }

    fun isEmpty(query: String): Boolean = grams(query).isEmpty()
}