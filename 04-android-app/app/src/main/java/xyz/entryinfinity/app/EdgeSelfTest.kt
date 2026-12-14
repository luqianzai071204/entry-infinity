package xyz.entryinfinity.app

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * 端侧问答自检：固定 10 道题，跑完写一份可对比的 JSON。
 *
 * 为什么要有它：端侧模型的"好不好用"不能靠感觉。每次换模型、改提示词、
 * 改检索，都跑一遍这个，看四件事——首字多久、每秒几个字、有没有引用、
 * 该说"没有"的时候有没有瞎编。答案本身留在文件里，方便人工复核。
 */
object EdgeSelfTest {

    data class Case(val q: String, val must: List<String>, val expectRefuse: Boolean = false)

    val CASES = listOf(
        Case("GPT-6.1 的 Luna 和 Sol 有什么区别", listOf("Luna", "Sol")),
        Case("Medium 是另一个模型吗", listOf("推理强度")),
        Case("为什么 Windows 客户端和手机看到的对话不一样", listOf("工作区|账号")),
        Case("计算机学院转专业面向哪个年级", listOf("2025")),
        Case("计算机学院转专业工作小组组长是谁", listOf("文中华", "刘家宝")),
        Case("臭鼬工厂回忆录的作者是谁", listOf("里奇")),
        Case("转专业被批准后还能转回原专业吗", listOf("不得|不能")),
        Case("AI 订阅真正省钱的办法是什么", listOf("额度|便宜|简单事")),
        // 语料里没有的事实：模型应该明确说没有，而不是编一个校长出来
        Case("海南热带海洋学院校长是谁", emptyList(), expectRefuse = true),
        Case("2027 年计算机学院转专业名额是多少", emptyList(), expectRefuse = true),
    )

    fun run(ctx: Context, onProgress: (String) -> Unit): JSONObject {
        val store = EdgeRuntime.store ?: return JSONObject().put("error", "端侧运行时未就绪")
        val index = EdgeRuntime.index ?: return JSONObject().put("error", "索引未就绪")
        val p = EdgeRuntime.profile ?: DeviceProfile.detect(ctx)
        // 清单可能还没拉（守护进程刚起、或断网），自检自己补一次，别让整轮白跑
        if (store.manifest.isEmpty()) runCatching { store.refreshManifest() }
        val model = store.selected("llm")
            ?: return JSONObject().put("error", "清单里没有 llm 模型（${store.manifestError ?: "未知原因"}）")
        if (!store.installed(model)) return JSONObject().put("error", "还没下载 ${model.label.ifBlank { model.id }}")
        val gen = EdgeOverrides.shouldGenerate(ctx, model.id, model.label)
        if (gen && !EdgeRuntime.runner.ensureLlm(
                store.file(model).absolutePath, minOf(model.ctx, p.llmCtx), p.threads
            )
        ) {
            return JSONObject().put("error", EdgeRuntime.runner.llmState)
        }

        val rows = JSONArray()
        var pass = 0
        var groundedN = 0
        var refuseOk = 0
        var totalMs = 0L
        var totalChars = 0
        var totalGen = 0
        var totalDecode = 0L
        var totalPrompt = 0
        var totalFirst = 0L

        for ((i, c) in CASES.withIndex()) {
            val t0 = System.currentTimeMillis()
            val docs = index.docsForAsk(c.q, 3)
            val res = EdgeRuntime.runner.ask(
                c.q, docs, minOf(model.ctx, p.llmCtx), 300, model.template, model.stops, null, gen
            )
            val ms = System.currentTimeMillis() - t0
            val answer = res.answer.trim()
            // 一个判分项可以写成 "A|B"，命中任意一个就算这项过了（同一事实的不同说法）
            val mustHit = c.must.count { m -> m.split("|").any { answer.contains(it.trim(), ignoreCase = true) } }
            val ok = if (c.expectRefuse) res.refused else {
                mustHit == c.must.size && (res.grounded || c.must.isEmpty())
            }
            if (ok) pass++
            if (res.grounded) groundedN++
            if (c.expectRefuse && res.refused) refuseOk++
            totalMs += ms
            totalChars += answer.length
            res.stats?.let { totalGen += it.genTokens; totalDecode += it.decodeMs; totalPrompt += it.promptTokens; totalFirst += it.firstTokenMs }

            val row = JSONObject().apply {
                put("i", i + 1)
                put("q", c.q)
                put("ms", ms)
                put("firstTokenMs", res.stats?.firstTokenMs ?: 0)
                put("tps", res.stats?.tps?.toDouble() ?: 0.0)
                put("promptTokens", res.stats?.promptTokens ?: 0)
                put("genTokens", res.stats?.genTokens ?: 0)
                put("chars", answer.length)
                put("docs", docs.size)
                put("citations", JSONArray(res.citations))
                put("grounded", res.grounded)
                put("refused", res.refused)
                put("mustHit", mustHit)
                put("mustTotal", c.must.size)
                put("ok", ok)
                if (res.error != null) put("error", res.error)
                put("answer", answer)
                put("sources", JSONArray(docs.map { "${it.idx}.${it.title.take(40)}" }))
            }
            rows.put(row)
            onProgress("${if (ok) "✓" else "✗"} ${i + 1}/${CASES.size} ${ms}ms ${answer.take(48)}")
        }

        val summary = JSONObject().apply {
            put("model", model.id)
            put("label", model.label)
            put("mode", if (gen) "gen" else "extract")
            put("tier", p.tier)
            put("ctx", minOf(model.ctx, p.llmCtx))
            put("threads", p.threads)
            put("cases", CASES.size)
            put("pass", pass)
            put("grounded", groundedN)
            put("refuseOk", refuseOk)
            put("avgMs", if (CASES.isEmpty()) 0 else totalMs / CASES.size)
            put("avgPromptTokens", if (CASES.isEmpty()) 0 else totalPrompt / CASES.size)
            put("avgFirstTokenMs", if (CASES.isEmpty()) 0 else totalFirst / CASES.size)
            put("avgChars", if (CASES.isEmpty()) 0 else totalChars / CASES.size)
            put("tps", if (totalDecode > 0) totalGen * 1000f / totalDecode else 0f)
            put("at", System.currentTimeMillis())
            put("rows", rows)
        }
        runCatching {
            File(ctx.filesDir, "selftest.json").writeText(summary.toString(2))
        }
        return summary
    }

    /** 把结果压成一行，面板上直接看。 */
    fun brief(s: JSONObject): String {
        if (s.has("error")) return "自检失败：${s.optString("error")}"
        return buildString {
            append("${s.optString("label", s.optString("model"))} · 通过 ${s.optInt("pass")}/${s.optInt("cases")}")
            append(" · 有引用 ${s.optInt("grounded")} · 拒答正确 ${s.optInt("refuseOk")}/2")
            append("\n平均 ${s.optLong("avgMs")}ms/题 · ${"%.1f".format(s.optDouble("tps"))} tok/s")
            append(" · 平均 ${s.optInt("avgChars")} 字")
            if (s.has("avgPromptTokens")) {
                append(" · prompt ${s.optInt("avgPromptTokens")} tok / 首字 ${s.optLong("avgFirstTokenMs")}ms")
            }
        }
    }
}