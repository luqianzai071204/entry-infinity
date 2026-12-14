package xyz.entryinfinity.core

/**
 * 端侧问答的提示词与预算：纯逻辑，放在 :core 里，不碰 Android。
 *
 * 上一版的问题不是"模型太小"，而是喂给模型的东西不对——
 * 检索接口只回正文前 200 字，按钮叫"摘要第一条"，模型拿到的是一段截断的
 * 片段，再被要求"总结"，产出当然像废话。这里把规矩定死：
 * 1) 资料按编号给，回答必须带 [n]；
 * 2) 资料里没有就说没有，不许拿常识补；
 * 3) 预算按 token 算，截断只切资料正文，绝不切模板和 system。
 */
object AskPrompt {

    /** 一条资料来源（编号从 1 开始）。 */
    data class Doc(val idx: Int, val title: String, val body: String)

    /** Qwen 系中文大约 1.5 字/token；取 1.5 做保守估计，宁可少喂。 */
    private const val CHARS_PER_TOKEN = 1.5

    /**
     * 给 0.6B 这种小模型用：规则越短它越照做。
     *
     * 两次实测的教训：
     * 1) 写"找不到答案就回『资料里没有这方面的内容』"，它把这句话当开场白，
     *    答得出来也先说一句，还把拒答判定带偏；
     * 2) 写"句尾标 [1]，像这样"这种格式示例，它直接把示例 "[1]。" 当答案输出。
     * 结论：小模型不能给格式示例，引用改成事后按文本重合度自动归属。
     */
    private const val SYSTEM_ASK = """你是抽取式问答助手。只从资料里找答案，用一句话回答。找不到就回答：无"""

    private const val SYSTEM_SUMMARY = """你是 Entry Infinity 的端侧摘要助手。用中文：先一句话结论，再给不超过 3 条要点。
只依据给定文本，不编造；文本里没说的，不要补。"""

    fun system(style: String): String = if (style == "summary") SYSTEM_SUMMARY else SYSTEM_ASK

    /** 估算 token 数：中文按字算最不稳，这里给一个偏保守的折中。 */
    fun estimateTokens(text: String): Int = (text.length / CHARS_PER_TOKEN).toInt() + 8

    /**
     * 资料区还能用多少字。
     * ctx 是模型实际装载的上下文（不是清单里写的），maxTokens 要留给生成。
     */
    fun budgetChars(ctx: Int, maxTokens: Int, reserved: Int = 160): Int {
        val forDocs = ctx - maxTokens - reserved - estimateTokens(system("ask"))
        return (forDocs * CHARS_PER_TOKEN).toInt().coerceIn(400, 20000)
    }

    /**
     * 洗掉 OCR 留下的噪声。资料是扫描件识别出来的，满是「## 第 3 页」、
     * 竖线分隔和断行；0.6B 读这些等于读天书，先压成正常句子再喂。
     */
    fun tidy(body: String): String {
        var s = body
        s = s.replace(Regex("##\\s*第\\s*\\d+\\s*页"), " ")
        s = s.replace(Regex("^#.*?(OCR)"), " ")
        s = s.replace(Regex("[ \\t]*\\|[ \\t]*"), " ")
        s = s.replace(Regex("\\n{2,}"), "\n")
        s = s.replace(Regex("(?<=[\\u4e00-\\u9fff])\\n(?=[\\u4e00-\\u9fff])"), "")
        // OCR 会在字间塞全角空格（"组　长：文中华"），不压掉就永远匹配不到"组长"
        s = s.replace(Regex("(?<=[\\u4e00-\\u9fff])[\\s\\u3000]+(?=[\\u4e00-\\u9fff])"), "")
        return s.trim()
    }

    /**
     * 按预算裁剪资料：每条先限 700 字（和索引块大小一致），再按编号顺序装，
     * 装不下就停。不做"每条都砍一半"——那会让每条都只剩开头，问细节时全丢。
     */
    fun clip(docs: List<Doc>, budget: Int, perDoc: Int = 700): List<Doc> {
        val out = ArrayList<Doc>(docs.size)
        var left = budget
        for (d in docs) {
            if (left <= 120) break
            val body = tidy(d.body).take(minOf(perDoc, left))
            if (body.isBlank()) continue
            out += Doc(d.idx, d.title, body)
            left -= body.length + 24
        }
        return out
    }

    /** 按模板拼 prompt。模板只写前缀，收尾统一交给这里，避免各处手抄。 */
    fun build(
        question: String,
        docs: List<Doc>,
        ctx: Int,
        maxTokens: Int,
        template: String,
        style: String = "ask",
    ): String {
        val sys = system(style)
        val budget = budgetChars(ctx, maxTokens)
        val tail = "\n\n问题：$question\n答案：".length
        val head = "资料：\n".length
        var room = (budget - head - tail).coerceAtLeast(160)
        var kept = if (docs.isEmpty()) emptyList() else trimToQuestion(question, docs, room)
        var body = assemble(kept, question)
        // 兜底：万一一条资料就撑爆预算，按超出量再收一次；实在装不下就只留问题，
        // 绝不把「问题 + 答案：」截掉——4.4.0 之前 body.take(budget) 就会这么干，
        // 资料一长，模型连问的是什么都没看到。
        if (body.length > budget) {
            room = (room - (body.length - budget) - 40).coerceAtLeast(120)
            kept = trimToQuestion(question, docs, room)
            body = assemble(kept, question)
        }
        if (body.length > budget) body = "资料：（无）\n\n问题：$question\n答案："
        return wrap(sys, body, template)
    }

    private fun assemble(docs: List<Doc>, question: String): String {
        if (docs.isEmpty()) return "资料：（无）\n\n问题：$question\n答案："
        return buildString {
            append("资料：\n")
            for (d in docs) {
                append('[').append(d.idx).append("] ")
                if (d.title.isNotBlank()) append('《').append(d.title).append("》: ")
                append(d.body.trim()).append("\n\n")
            }
            append("问题：").append(question).append("\n答案：")
        }
    }

    /**
     * 按"命中窗口"裁资料：只留问题词附近那一段，而不是每篇前 700 字。
     *
     * 为什么改：4.4.0 自检首字要 19 秒、prompt 1128 token——三篇各塞满 700 字，
     * 一多半是标题行、页码和无关段落。小模型 prefill 与长度近线性，喂得越长越慢，
     * 而答案通常只在命中词前后两三句里。这里按「最稀有的问题词」定位窗口（KWIC 思路），
     * 一篇取一条上下文：既少喂噪声，也不会把答案切走。
     */
    fun trimToQuestion(question: String, docs: List<Doc>, budget: Int, perDoc: Int = 460): List<Doc> {
        val gs = AskTerms.grams(question, 8)
        val out = ArrayList<Doc>(docs.size)
        var left = budget
        for (d in docs) {
            if (left <= 140) break
            val text = tidy(d.body)
            if (text.isBlank()) continue
            val cap = minOf(perDoc, left)
            var snip = window(text, gs, cap)
            if (snip.length > cap) snip = snip.take(cap)
            if (snip.isBlank()) continue
            out += Doc(d.idx, d.title, snip.trim())
            left -= snip.length + 24
        }
        return out
    }

    /** 稀有词优先定位：一个出现 1 次的词比出现 20 次的词更能圈住答案。 */
    private fun window(text: String, grams: List<String>, cap: Int): String {
        if (text.length <= cap) return text
        if (grams.isEmpty()) return headOf(text, cap)
        val hay = text.lowercase()
        var bestAt = -1
        var bestScore = 0f
        for (g in grams) {
            val g2 = g.lowercase()
            val at = hay.indexOf(g2)
            if (at < 0) continue
            var count = 0
            var i = at
            while (i >= 0 && count < 40) { count++; i = hay.indexOf(g2, i + g2.length) }
            val sc = g.length.toFloat() / count
            if (sc > bestScore) { bestScore = sc; bestAt = at }
        }
        if (bestAt < 0) return headOf(text, cap)
        var from = (bestAt - cap / 3).coerceAtLeast(0)
        // 起点往回收一档到句界，别从半个词开始读
        val cut = text.lastIndexOfAny(charArrayOf('。', '！', '？', '\n'), (from - 1).coerceAtLeast(0))
        if (cut in 0 until from) from = cut + 1
        var to = (from + cap).coerceAtMost(text.length)
        if (to < text.length) {
            val tail = text.indexOfAny(charArrayOf('。', '！', '？', '\n'), to)
            if (tail in to until minOf(text.length, to + 80)) to = tail + 1
        }
        val snip = text.substring(from, to).trim()
        return if (snip.length < 40) headOf(text, cap) else snip
    }

    /** 没命中任何问题词（或窗口太碎）时的退路：取开头一段，按句界收尾。 */
    private fun headOf(text: String, cap: Int): String {
        if (text.length <= cap) return text
        val cut = text.indexOfAny(charArrayOf('。', '！', '？', '\n'), (cap * 3 / 4).coerceAtLeast(0))
        val end = if (cut in 0 until cap) cut + 1 else cap
        return text.substring(0, end).trim()
    }

    fun wrap(sys: String, user: String, template: String): String = when (template.lowercase()) {
        // Qwen3 是混合思考模型：短任务必须关思考，否则 token 全花在推理上。
        // 只写 system 里 0.6B 仍会输出  thinking（实测），所以 system 和 user 两头都压一次。
        "qwen3" -> "<|im_start|>system\n$sys /no_think<|im_end|>\n" +
            "<|im_start|>user\n$user /no_think<|im_end|>\n<|im_start|>assistant\n"
        "llama3" -> "<|start_header_id|>system<|end_header_id|>\n\n$sys<|eot_id|>" +
            "<|start_header_id|>user<|end_header_id|>\n\n$user<|eot_id|>" +
            "<|start_header_id|>assistant<|end_header_id|>\n\n"
        "gemma3" -> "<start_of_turn>user\n$sys\n\n$user<end_of_turn>\n<start_of_turn>model\n"
        "phi3" -> "<|system|>\n$sys<|end|>\n<|user|>\n$user<|end|>\n<|assistant|>\n"
        else -> "<|im_start|>system\n$sys<|im_end|>\n" +
            "<|im_start|>user\n$user<|im_end|>\n<|im_start|>assistant\n"
    }

    private val CITE = Regex("\\[(\\d{1,2})]")

    /**
     * 清理模型输出里那些"不是给人看的"东西：
     * - 没关掉的思考块 ` thinking…`（0.6B 常见）
     * - 它自己发明的引用标记 `[Cite ref="…"]`
     * - 收尾的半截 markdown 标记
     */
    fun clean(raw: String): String {
        var s = raw
        // 只用 ASCII 片段定位，避免源码里出现不可见字符
        val open = s.indexOf("<think")
        if (open >= 0) {
            val close = s.indexOf("/think>", open)
            s = if (close > open) s.substring(0, open) + s.substring(close + 7) else s.substring(0, open)
        }
        s = s.replace(Regex("\\[Cite[^\\]]*]"), "")
        s = s.replace(Regex("</?think>"), "")
        s = s.replace(Regex("[ \\t]+"), " ")
        s = s.replace(Regex("\n{3,}"), "\n\n")
        return s.trim()
    }

    /**
     * 不做生成，直接从资料里摘最相关的一句。
     *
     * 为什么要它：0.6B 级别的小模型在这套语料上答对率只有三成，
     * 更糟的是会给出"可以""二年级"这种反向瞎答——对一个知识库产品来说，
     * 瞎答比拒答危险得多。低配档位改成"检索摘录"：不生成、不改写、
     * 只把最匹配的原句拿出来，快、可核对、零幻觉。
     */
    fun extract(question: String, docs: List<Doc>): Pair<Int, String>? {
        val gs = AskTerms.grams(question, 8)
        if (gs.isEmpty()) return null
        var best: Pair<Int, String>? = null
        var bestScore = 0f
        for (d in docs) {
            val text = tidy(d.body)
            // 按句切开；OCR 出来的句子经常没标点，用换行兜底
            for (raw in text.split(Regex("[。！？；\\n]+"))) {
                val s = raw.trim().trim('，', ',', ' ', '*', '-')
                if (s.length < 8 || s.length > 160) continue
                // 公文套话、页码、目录行信息量为零，命中再多也不是答案
                if (BOILER.any { s.contains(it) }) continue
                val hit = gs.count { s.contains(it) }
                if (hit == 0) continue
                // 密度：同样命中数，句子越短越可能是那条答案
                var sc = hit.toFloat() / (1f + s.length / 45f)
                // 前几条资料更可信，后面的轻微降权
                sc *= (1f - 0.08f * (d.idx - 1).coerceAtLeast(0))
                if (sc > bestScore) {
                    bestScore = sc
                    best = d.idx to s
                }
            }
        }
        // 英文/缩写类问题可能只切出一个 gram，这时命中 1 次也算
        val need = if (gs.size <= 2) 1f else 1.2f
        return if (bestScore >= need / 3f) best else null
    }

    /**
     * 低档位用的"检索视图"：每条资料各摘一句最相关的，最多 n 条。
     * 比硬凑一个答案诚实——用户看到的是原文，能自己判断。
     */
    /**
     * 低档位用的"检索视图"：每条资料给一小段命中上下文（KWIC 思路）。
     *
     * 试过两种更聪明的做法，都不成立：
     * 1) 按整句打分挑一句——"组长：文中华、刘家宝"这种只有 12 个字，
     *    永远打不过标题行"海南热带海洋学院计算机科学与技术学院"；
     * 2) 让 0.6B 自己答——它会瞎答（"可以""二年级"），比不答危险。
     * 所以退回到搜索引擎的做法：找到最能区分的那个词，把上下文截给你看。
     */
    fun extractAll(question: String, docs: List<Doc>, n: Int = 3): List<Pair<Int, String>> {
        val gs = AskTerms.grams(question, 8)
        if (gs.isEmpty()) return emptyList()
        val out = ArrayList<Pair<Int, String>>()
        for (d in docs) {
            if (out.size >= n) break
            val text = tidy(d.body)
            // 统一小写再找：问题里的 "gpt-6.1" 要能对上正文的 "GPT-6.1"
            val hay = text.lowercase()
            // 越少见的词越能定位答案：出现 1 次的词比出现 20 次的词值钱
            var bestAt = -1
            var bestScore = 0f
            for (g in gs) {
                val g2 = g.lowercase()
                val at = hay.indexOf(g2)
                if (at < 0) continue
                var count = 0
                var i = at
                while (i >= 0 && count < 40) {
                    count++
                    i = hay.indexOf(g2, i + g2.length)
                }
                val sc = g.length.toFloat() / count
                if (sc > bestScore) {
                    bestScore = sc
                    bestAt = at
                }
            }
            if (bestAt >= 0) {
                var from = (bestAt - 50).coerceAtLeast(0)
                var to = (bestAt + 90).coerceAtMost(text.length)
                // 尽量往句子边界上收，别从半个词开始
                val head = text.lastIndexOfAny(charArrayOf('。', '！', '？', '\n'), from)
                if (head in 0 until from) from = head + 1
                val tail = text.indexOfAny(charArrayOf('。', '！', '？', '\n'), to)
                if (tail > to) to = tail
                val snip = text.substring(from, to).replace("\n", "").trim()
                // 标题本身就是答案的一部分时（"…(本杰明·罗伯特·里奇)…"），一起带上
                val ttl = if (gs.any { d.title.lowercase().contains(it.lowercase()) }) "《${d.title.take(40)}》 " else ""
                if (snip.length >= 8) out += d.idx to (ttl + snip).take(180)
            }
        }
        return out
    }
    private val BOILER = listOf(
        "特制定本实施方案", "精神，结合", "现将有关事项通知如下", "根据《", "文件精神",
        "为充分调动", "具体职责为", "扫 描 版", "OCR", "第 ",
    )

    /** 答案里引到的编号，去重且只保留真实存在的资料编号。 */
    fun citations(answer: String, docCount: Int): List<Int> =
        CITE.findAll(answer)
            .mapNotNull { it.groupValues[1].toIntOrNull() }
            .filter { it in 1..docCount }
            .distinct()
            .sorted()
            .toList()

    /** 有没有引用过任何一条真资料。没引用就等于"没落地"，前端要显式提示。 */
    fun grounded(answer: String, docCount: Int): Boolean = citations(answer, docCount).isNotEmpty()

    /**
     * 引用落地检查：被引的那篇资料，到底和这个问题有没有关系。
     *
     * 为什么加这一步：4.3.0 的自检里，"Windows 客户端和手机看到的对话不一样"
     * 引的是《比较 GPT 套餐差异》，照样算 grounded=true——因为原来只校验了
     * "[n] 的 n 在资料范围内"，没校验"第 n 篇是不是答这题的"。
     * 两条路都放行才算数：问题里的区分词命中，或答案正文与资料有实质重合。
     */
    fun support(question: String, answer: String, docs: List<Doc>, cites: List<Int>): List<Int> {
        if (cites.isEmpty() || docs.isEmpty()) return cites
        val gs = AskTerms.grams(question, 12)
        if (gs.isEmpty()) return cites
        // 三篇资料里都出现的词没有区分度（"的""怎么""什么"这类），先剔掉
        val df = gs.associateWith { g -> docs.count { (it.title + " " + it.body).lowercase().contains(g.lowercase()) } }
        val key = gs.filter { (df[it] ?: 0) in 1 until docs.size }.ifEmpty { gs }
        val need = minOf(2, key.size)
        val answerGrams = AskTerms.grams(answer, 40)
        return cites.filter { n ->
            val d = docs.firstOrNull { it.idx == n } ?: return@filter false
            val hay = (d.title + " " + d.body).lowercase()
            val qHit = key.count { hay.contains(it.lowercase()) }
            val cov = if (answerGrams.isEmpty()) 0f
            else answerGrams.count { hay.contains(it.lowercase()) }.toFloat() / answerGrams.size
            // 两条通道：答案有两成字面出自这篇，或者这篇覆盖了问题的主要区分词。
            // 4.4.1 起不再"只要沾一个词就算"——那样任何提到"客户端/手机"的旁支资料
            // 都能认领 Windows 那道题。
            cov >= 0.20f || qHit >= need
        }
    }

    /**
     * 短答案（"不能""2025级"）该挂到哪一篇：问题词命中最多的那篇。
     *
     * 上一版直接取 docs.first()，那是"检索最靠前"而不是"最可能是答案出处"，
     * 一旦第一篇是沾边的旁支资料，引用就挂错了。
     */
    fun pick(question: String, docs: List<Doc>): Int? {
        if (docs.isEmpty()) return null
        val gs = AskTerms.grams(question, 12)
        if (gs.isEmpty()) return docs.first().idx
        val df = gs.associateWith { g -> docs.count { (it.title + " " + it.body).lowercase().contains(g.lowercase()) } }
        val key = gs.filter { (df[it] ?: 0) in 1 until docs.size }.ifEmpty { gs }
        return docs.maxByOrNull { d ->
            val th = d.title.lowercase()
            val hay = (d.title + " " + d.body).lowercase()
            key.count { hay.contains(it.lowercase()) } * 2 + key.count { th.contains(it.lowercase()) }
        }?.idx
    }

    /**
     * 按文本重合度给答案归属来源。
     *
     * 为什么不让模型自己标 [n]：0.6B 会把示例当成答案整段抄出来（实测两次），
     * 而"这句话到底出自哪一段"是可以用 2-gram 覆盖率算准的，交给算法更稳。
     * 覆盖率 = 答案里的 gram 有多少出现在该资料里；最高的那一篇算主来源，
     * 与之接近（≥75%）的并列输出。
     */
    fun attribute(answer: String, docs: List<Doc>): List<Int> {
        val grams = AskTerms.grams(answer, 40)
        if (grams.isEmpty() || docs.isEmpty()) return emptyList()
        val scores = docs.map { d ->
            val hay = (d.title + " " + d.body).lowercase()
            val hit = grams.count { it.length < 2 || hay.contains(it) }
            d.idx to hit.toFloat() / grams.size
        }
        val best = scores.maxOfOrNull { it.second } ?: 0f
        if (best < 0.35f) return emptyList()
        return scores.filter { it.second >= maxOf(0.35f, best * 0.75f) }.map { it.first }.sorted()
    }

    /**
     * 模型明确说"资料里没有"。新提示词下它应该只回一个「无」，
     * 所以这里认三种：整段就是"无"、开头就是"无"、以及老说法的开头。
     * 只看开头一小段，避免正文里偶然出现"未提及"被误判。
     */
    fun refused(answer: String): Boolean {
        val a = answer.replace(Regex("[\\s。，,.]"), "")
        if (a.isEmpty()) return true
        if (a == "无" || a.startsWith("无。")) return true
        val head = a.take(24)
        return (head.startsWith("无") && a.length <= 8) ||
            head.contains("资料里没有") || head.contains("资料不足")
    }
}