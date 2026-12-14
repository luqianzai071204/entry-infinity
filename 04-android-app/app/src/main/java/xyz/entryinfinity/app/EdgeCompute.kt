package xyz.entryinfinity.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.zip.GZIPInputStream
import okhttp3.OkHttpClient
import okhttp3.Request
import kotlin.concurrent.thread

/**
 * 端侧算力层（Edge Daemon）。
 * - 模型仓：从 DSH 站点拉 manifest，按需下载 GGUF，sha256 校验后落盘
 * - 嵌入索引：PDLM 快照 → 本机 bge 嵌入 → SQLite，本地检索
 * - 本地摘要：Qwen2.5-1.5B Q4_K_M，llama.cpp CPU 后端
 * - 对外只暴露 127.0.0.1:7420，页面与原生面板共用同一套 HTTP
 */
object EdgeConst {
    const val HOST = "127.0.0.1"
    const val PORT = 7420
    const val SITE = "https://entryinfinity.xyz"
    const val BASE = "$SITE/api/models"
    const val LOG = "EiEdgeCompute"
}

// ---------------- 模型仓 ----------------

data class EdgeModel(
    val id: String,
    val name: String,
    val role: String,
    val file: String,
    val size: Long,
    val sha256: String,
    val url: String,
    val ctx: Int,
    /** 对话模板：chatml / qwen3 / llama3 / gemma3 / phi3，空按 chatml 处理。 */
    val template: String = "chatml",
    /** 额外停止串，命中就截断并取消生成。 */
    val stop: List<String> = listOf("<|im_end|>", "<|endoftext|>"),
    /** 一句话说明，显示在模型列表里。 */
    val note: String = "",
    /** 体积/速度标记，只用于 UI 展示。 */
    val tag: String = "",
    /** 参数规模，如 "0.6B"，由 manifest 的 params 字段给出。 */
    val params: String = "",
    /** 短标签，如 "q3 0.7" / "q4 1.5"，模型选择器上直接显示。 */
    val label: String = "",
    /** 量化方式，如 Q3_K_M。 */
    val quant: String = ""
) {
    /** stop 为空时退回 ChatML 的默认串，避免旧 manifest 完全不断句。 */
    val stops: List<String>
        get() = stop.filter { it.isNotBlank() }.ifEmpty { listOf("<|im_end|>", "<|endoftext|>") }

    val sizeLabel: String
        get() = if (size >= 1_000_000_000L) String.format("%.2f GB", size / 1024.0 / 1024 / 1024)
        else String.format("%.0f MB", size / 1024.0 / 1024)
}

/**
 * 编进包的模型清单：只在"从没成功联网过"的时候用。
 * 数值和线上 manifest 对齐；sha256 留空表示不校验（体积校验还在）。
 */
private val BUILTIN_MODELS: List<EdgeModel> = listOf(
    EdgeModel(
        id = "qwen2.5-1.5b-instruct-q4km", name = "Qwen2.5 1.5B Instruct", role = "llm",
        file = "qwen2.5-1.5b-instruct-q4_k_m.gguf", size = 1_117_320_736L, sha256 = "",
        url = "${EdgeConst.BASE}/files/qwen2.5-1.5b-instruct-q4_k_m.gguf", ctx = 4096,
        template = "chatml", note = "能基于本地资料整句作答，慢但准", tag = "推荐",
        params = "1.5B", label = "q4 1.5", quant = "Q4_K_M"
    ),
    EdgeModel(
        id = "qwen3-0.6b-q3km", name = "Qwen3 0.6B", role = "llm",
        file = "qwen3-0.6b-q3_k_m.gguf", size = 347_127_488L, sha256 = "",
        url = "${EdgeConst.BASE}/files/qwen3-0.6b-q3_k_m.gguf", ctx = 4096,
        template = "qwen3", note = "只用于检索视图，不生成答案", tag = "省内存",
        params = "0.6B", label = "q3 0.7", quant = "Q3_K_M"
    ),
    EdgeModel(
        id = "bge-small-zh-v1.5-q8", name = "BGE small zh v1.5", role = "embed",
        file = "bge-small-zh-v1.5-q8_0.gguf", size = 26_472_640L, sha256 = "",
        url = "${EdgeConst.BASE}/files/bge-small-zh-v1.5-q8_0.gguf", ctx = 512,
        template = "", note = "中文向量，按需建库", tag = "检索",
        params = "24M", label = "bge", quant = "Q8_0"
    )
)

class ModelStore(private val ctx: Context) {

    val dir: File = File(ctx.filesDir, "models").apply { mkdirs() }
    private val client = OkHttpClient.Builder().build()
    private val prefs = ctx.getSharedPreferences("ei-models", Context.MODE_PRIVATE)

    @Volatile var manifest: List<EdgeModel> = emptyList()
    @Volatile var manifestError: String? = null
    @Volatile var knowTokenError: String? = null

    @Volatile var downloadingId: String? = null
    @Volatile var downloadProgress: Float = 0f
    @Volatile var downloadBytes: Long = 0L
    @Volatile var downloadTotal: Long = 0L
    @Volatile var downloadError: String? = null
    @Volatile var lastManifestAt: Long = 0

    fun model(id: String): EdgeModel? = manifest.firstOrNull { it.id == id }

    fun modelsOf(role: String): List<EdgeModel> = manifest.filter { it.role == role }

    /** 用户在面板里点过的那个模型；没点过就退回清单里的第一项。 */
    fun selected(role: String): EdgeModel? {
        val key = if (role == "embed") "embed-id" else "llm-id"
        val id = prefs.getString(key, null)
        manifest.firstOrNull { it.id == id && it.role == role }?.let { return it }
        return manifest.firstOrNull { it.role == role }
    }

    fun selectedId(role: String): String? = selected(role)?.id

    fun select(m: EdgeModel) {
        val key = if (m.role == "embed") "embed-id" else "llm-id"
        prefs.edit().putString(key, m.id).apply()
    }

    fun file(m: EdgeModel) = File(dir, m.file)

    /**
     * 装没装：文件在、而且不小于声明体积（允许 manifest 只给个约数；
     * 以前用 == 严格比较，服务端 size 写错就永远显示“未下载”）。
     */
    fun installed(m: EdgeModel): Boolean {
        val f = file(m)
        if (!f.exists()) return false
        if (m.size <= 0) return f.length() > 0
        return f.length() >= (m.size * 0.98).toLong()
    }

    /** 清掉 manifest 里已经不存在的老模型文件，避免换模型后留下 1GB 孤儿。 */
    fun prune() {
        val keep = manifest.map { it.file }.toSet()
        runCatching {
            dir.listFiles()?.forEach { f ->
                if (f.isFile && !f.name.endsWith(".part") && f.name !in keep) f.delete()
            }
        }
    }

    fun freeGb(): Float = runCatching {
        dir.usableSpace / 1073741824f
    }.getOrDefault(0f)

    /** manifest 落在本地：断网时也要能列出已装模型，否则面板一片空白。 */
    private val cacheFile = File(ctx.filesDir, "manifest.json")

    private fun parseManifest(body: String): List<EdgeModel> {
        val obj = JSONObject(body)
        val arr = obj.optJSONArray("models") ?: JSONArray()
        val list = ArrayList<EdgeModel>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.getJSONObject(i)
            val role = o.optString("role", "llm")
            val stops = ArrayList<String>()
            o.optJSONArray("stop")?.let { s ->
                for (k in 0 until s.length()) stops.add(s.optString(k))
            }
            if (stops.isEmpty()) {
                stops.add("<|im_end|>")
                stops.add("<|endoftext|>")
            }
            list += EdgeModel(
                id = o.getString("id"),
                name = o.optString("name", o.getString("id")),
                role = role,
                file = o.getString("file"),
                size = o.optLong("size", 0),
                sha256 = o.optString("sha256", ""),
                url = o.optString("url", "${EdgeConst.BASE}/files/${o.getString("file")}"),
                ctx = o.optInt("ctx", if (role == "embed") 512 else 4096),
                template = o.optString("template", "chatml"),
                stop = stops,
                note = o.optString("note", ""),
                tag = o.optString("tag", ""),
                params = o.optString("params", ""),
                label = o.optString("label", ""),
                quant = o.optString("quant", "")
            )
        }
        return list
    }

    /** 断网兜底：先用上次成功拿到的清单，再不行用编译进包的默认清单。 */
    private fun fallbackManifest(why: String) {
        val cached = runCatching { cacheFile.takeIf { it.exists() }?.readText() }.getOrNull()
        val fromCache = cached?.let { runCatching { parseManifest(it) }.getOrNull() }
        if (!fromCache.isNullOrEmpty()) {
            manifest = fromCache
            manifestError = "$why（用本地缓存清单）"
            return
        }
        manifest = BUILTIN_MODELS
        manifestError = "$why（用内置清单）"
    }

    fun refreshManifest(): Boolean {
        return try {
            val req = Request.Builder().url("${EdgeConst.BASE}/manifest.json")
                .build()
            client.newCall(req).execute().use { resp ->
                val body = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) {
                    fallbackManifest("HTTP ${resp.code}")
                    return false
                }
                val list = parseManifest(body)
                manifest = list
                manifestError = null
                lastManifestAt = System.currentTimeMillis()
                runCatching { cacheFile.writeText(body) }
                prune()
                true
            }
        } catch (t: Throwable) {
            fallbackManifest(t.message ?: t.javaClass.simpleName)
            false
        }
    }

    fun download(m: EdgeModel, done: (Boolean, String?) -> Unit) {
        if (downloadingId != null) { done(false, "已有下载在进行"); return }
        val need = (m.size * 1.06).toLong() + 80L * 1024 * 1024
        if (m.size > 0 && dir.usableSpace < need) {
            done(false, "存储空间不足：需要约 ${need / 1073741824.0f}GB，剩 ${dir.usableSpace / 1073741824.0f}GB")
            return
        }
        downloadingId = m.id
        downloadProgress = 0f
        downloadBytes = 0L
        downloadTotal = if (m.size > 0) m.size else 0L
        downloadError = null
        thread(name = "edge-download") {
            var ok = false
            var err: String? = null
            val tmp = File(dir, m.file + ".part")
            try {
                var have = if (tmp.exists()) tmp.length() else 0L
                // 断点续传：服务端支持 Range 就接着下，不支持就从头来
                while (true) {
                    val builder = Request.Builder().url(m.url)
                    if (have > 0) builder.header("Range", "bytes=$have-")
                    val resp = client.newCall(builder.build()).execute()
                    resp.use {
                        val code = resp.code
                        if (code != 200 && code != 206) throw IllegalIO("HTTP $code")
                        if (code == 200 && have > 0) {
                            // 服务端不认 Range，重新来
                            have = 0L
                            runCatching { tmp.delete() }
                        }
                        val total = if (m.size > 0) m.size else have + (resp.body?.contentLength() ?: 0L)
                        downloadTotal = total
                        downloadBytes = have
                        resp.body?.byteStream()?.use { input ->
                            java.io.FileOutputStream(tmp, have > 0).use { out ->
                                val buf = ByteArray(128 * 1024)
                                var read = have
                                while (true) {
                                    val n = input.read(buf)
                                    if (n <= 0) break
                                    out.write(buf, 0, n)
                                    read += n
                                    downloadBytes = read
                                    if (total > 0) downloadProgress = (read.toFloat() / total).coerceIn(0f, 1f)
                                }
                            }
                        }
                    }
                    break
                }
                if (m.size > 0 && tmp.length() < (m.size * 0.98).toLong()) {
                    throw IllegalIO("长度不符 ${tmp.length()}/${m.size}")
                }
                if (m.sha256.isNotBlank()) {
                    val got = sha256(tmp)
                    if (!got.equals(m.sha256, ignoreCase = true)) throw IllegalIO("sha256 不符，删掉重下")
                }
                val target = file(m)
                target.delete()
                if (!tmp.renameTo(target)) throw IllegalIO("落盘失败")
                downloadProgress = 1f
                downloadBytes = target.length()
                downloadTotal = downloadBytes
                ok = true
            } catch (t: Throwable) {
                err = t.message ?: t.javaClass.simpleName
                downloadError = err
                // 校验失败才删 .part；网络中断保留，下次接着续
                if (err?.contains("sha256") == true || err?.contains("长度不符") == true) {
                    runCatching { tmp.delete() }
                }
            } finally {
                downloadingId = null
                done(ok, err)
            }
        }
    }

    private fun sha256(f: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        f.inputStream().use { input ->
            val buf = ByteArray(1 shl 20)
            while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                md.update(buf, 0, n)
            }
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }

    class IllegalIO(message: String) : Exception(message)
}

// ---------------- LLM / 嵌入运行时 ----------------

/** 一次生成的分段耗时；tps 只按 decode 段算，别把读 prompt 的时间摊进去。 */
data class LlmStats(
    val prefillMs: Long,
    val decodeMs: Long,
    val promptTokens: Int,
    val genTokens: Int,
    val firstTokenMs: Long,
    val tps: Float,
)

/** 问答结果：答案 + 引用校验。grounded=false 表示模型一句资料都没引，前端要标出来。 */
data class AskResult(
    val answer: String,
    val citations: List<Int>,
    val grounded: Boolean,
    val refused: Boolean,
    val stats: LlmStats?,
    val error: String? = null,
)

class LlamaRunner {

    @Volatile private var llmHandle: Long = 0
    @Volatile private var embedHandle: Long = 0
    @Volatile private var llmPath: String = ""
    @Volatile private var embedPath: String = ""
    @Volatile private var llmCtx: Int = 0
    @Volatile private var llmLastUse: Long = 0
    @Volatile var llmState: String = "未加载"
    @Volatile var embedState: String = "未加载"
    @Volatile var lastTokensPerSecond: Float = 0f

    private val lock = Any()

    fun llmLoaded(path: String): Boolean = llmHandle != 0L && llmPath == path

    fun embedLoaded(path: String): Boolean = embedHandle != 0L && embedPath == path

    fun ensureEmbed(path: String, threads: Int): Boolean = synchronized(lock) {
        if (embedHandle != 0L && embedPath == path) return true
        if (embedHandle != 0L) { LlamaNative.freeModel(embedHandle); embedHandle = 0; embedPath = "" }
        if (!LlamaNative.ensureLoaded()) {
            embedState = "原生库加载失败: ${LlamaNative.failure()}"
            return false
        }
        val h = LlamaNative.loadModel(path, 512, threads, 0, true)
        if (h == 0L) {
            embedState = "嵌入模型加载失败"
            return false
        }
        embedHandle = h
        embedPath = path
        embedState = "就绪"
        true
    }

    fun ensureLlm(path: String, ctxSize: Int, threads: Int): Boolean = synchronized(lock) {
        // 换模型时必须真的换掉句柄，不能“已经加载过就直接返回”
        if (llmHandle != 0L && llmPath == path) { llmLastUse = System.currentTimeMillis(); return true }
        if (llmHandle != 0L) { LlamaNative.freeModel(llmHandle); llmHandle = 0; llmPath = ""; llmCtx = 0 }
        if (!LlamaNative.ensureLoaded()) {
            llmState = "原生库加载失败: ${LlamaNative.failure()}"
            return false
        }
        llmState = "加载中"
        // prefill 用满核、decode 用性能核：只在"全性能核"机型（如 8 Elite 的 2+6）上开满，
        // 1+3+2+2 这类带小核的 SoC 开满会拖慢同步，batch 线程沿用生成线程数。
        val batch = if (BigCores.allPerf()) {
            minOf(EdgeRuntime.profile?.cores ?: threads, 8).coerceAtLeast(threads)
        } else threads
        val h = LlamaNative.loadModel(path, ctxSize, threads, batch, false)
        if (h == 0L) {
            llmState = "模型加载失败"
            return false
        }
        llmHandle = h
        llmPath = path
        llmCtx = ctxSize
        llmState = "就绪"
        llmLastUse = System.currentTimeMillis()
        true
    }

    fun embed(text: String): FloatArray? {
        val h = embedHandle
        if (h == 0L) return null
        return LlamaNative.embed(h, text)
    }

    fun summarize(
        text: String,
        maxTokens: Int,
        maxInputChars: Int = 3200,
        tier: String = "mid",
        template: String = "chatml",
        stops: List<String> = listOf("<|im_end|>", "<|endoftext|>"),
        sink: ((String) -> Unit)?,
    ): String? {
        val h = llmHandle
        if (h == 0L) return null
        llmLastUse = System.currentTimeMillis()
        val stopList = stops.filter { it.isNotBlank() }.sortedByDescending { it.length }
        val cacheKey = ModelPolicy.key("$template|${stopList.joinToString(",")}|$text", maxTokens, tier)
        ModelPolicy.cachedSummary(cacheKey)?.let { hit ->
            sink?.invoke(hit)
            Log.i(EdgeConst.LOG, "summarize cache hit ${hit.length}chars")
            return hit
        }
        val prompt = buildPrompt(text, maxInputChars, template)
        val t0 = System.currentTimeMillis()
        val sb = StringBuilder()
        val hold = ((stopList.maxOfOrNull { it.length } ?: 1) - 1).coerceAtLeast(0)
        var pending = ""
        var cut = false
        LlamaNative.generate(h, prompt, maxTokens, 0.3f, 0.9f, 40, 1.1f, 0.0f,
            LlamaNative.TokenSink { piece ->
                if (!cut) {
                    pending += piece
                    var idx = -1
                    for (s in stopList) {
                        val i = pending.indexOf(s)
                        if (i >= 0 && (idx < 0 || i < idx)) idx = i
                    }
                    if (idx >= 0) {
                        // 命中停止串：吐完前面的内容，然后主动取消生成
                        val safe = pending.substring(0, idx)
                        if (safe.isNotEmpty()) { sb.append(safe); sink?.invoke(safe) }
                        pending = ""
                        cut = true
                        LlamaNative.cancel(h)
                    } else if (pending.length > hold) {
                        val emit = pending.substring(0, pending.length - hold)
                        pending = pending.substring(pending.length - hold)
                        sb.append(emit); sink?.invoke(emit)
                    }
                }
            })
        if (!cut && pending.isNotEmpty()) { sb.append(pending); sink?.invoke(pending) }
        val out = sb.toString().trim()
        val dt = (System.currentTimeMillis() - t0).coerceAtLeast(1)
        readPerf(h)
        Log.i(EdgeConst.LOG, "summarize ${out.length}chars in ${dt}ms template=$template")
        if (out.isNotBlank()) ModelPolicy.putSummary(cacheKey, out)
        return out.ifBlank { null }
    }

    /**
     * 带编号资料的问答。
     *
     * 和 summarize 的区别：资料是检索出来的正文块（不是 200 字摘要），回答必须带 [n]，
     * 模型说"资料里没有"也算正常结果。返回结构里带引用校验和耗时，前端才敢把它当答案用。
     */
    fun ask(
        question: String,
        docs: List<xyz.entryinfinity.core.AskPrompt.Doc>,
        ctx: Int,
        maxTokens: Int = 300,
        template: String = "chatml",
        stops: List<String> = listOf("<|im_end|>", "<|endoftext|>"),
        sink: ((String) -> Unit)?,
        gen: Boolean = true,
    ): AskResult {
        // 小模型档位走"检索摘录"：不生成、只摘原句。宁可少答，不能瞎答——
        // 实测 0.6B 会给出"可以""二年级"这种与资料相反的回答。
        // 这条路径不碰 llama，因此也不需要加载模型（省 1GB 内存、秒回）。
        if (!gen) {
            val hits = xyz.entryinfinity.core.AskPrompt.extractAll(question, docs)
            if (hits.isEmpty()) {
                return AskResult("本机索引里没有和这个问题对得上的段落。", emptyList(), false, true, null, null)
            }
            // 一条一段原文，前面标编号，和 sources 里的编号对得上
            val text = hits.joinToString("\n\n") { (n, s) -> "[$n] $s" }
            sink?.invoke(text)
            return AskResult(text, hits.map { it.first }, true, false, null, null)
        }

        val h = llmHandle
        if (h == 0L) return AskResult("", emptyList(), false, false, null, "模型未加载")
        llmLastUse = System.currentTimeMillis()
        val stopList = stops.filter { it.isNotBlank() }.sortedByDescending { it.length }
        val prompt = xyz.entryinfinity.core.AskPrompt.build(question, docs, ctx, maxTokens, template, "ask")
        if (prompt.length < 4000) {
            Log.i(EdgeConst.LOG, "ask prompt ${prompt.length} chars ≈${xyz.entryinfinity.core.AskPrompt.estimateTokens(prompt)} tok, docs=${docs.size}")
        }

        var firstAt = 0L
        val t0 = System.currentTimeMillis()
        // 思考块要在流式阶段就挡掉，否则屏幕上先刷一大段内心戏
        val gate = ThinkingGate { piece -> sink?.invoke(piece) }
        val raw = streamGenerate(h, prompt, maxTokens, 0.2f, 0.9f, 20, 1.15f, 0.02f, stopList,
            onFirst = { firstAt = System.currentTimeMillis() - t0 }) { piece ->
            gate.feed(piece)
        }
        gate.flush()
        val text = xyz.entryinfinity.core.AskPrompt.clean(raw)

        val refused = xyz.entryinfinity.core.AskPrompt.refused(text)
        // 4.3.1：引用的编号在范围内，不代表引用是对的。再过一道"这篇是不是答这题的"。
        // 模型已经说"无"的时候一律不算引用——4.3.0 的自检里 Q9/Q10 明明拒答了，
        // 却因为回退了"检索最靠前的一条"而记成 grounded=true，等于把拒答算成有据可依。
        val rawCites = if (refused) emptyList() else xyz.entryinfinity.core.AskPrompt.citations(text, docs.size).ifEmpty {
            // 模型没听话标编号，就按重合度自动归属，别让"没引用"变成假警报。
            // 4.4.1：短答案（≤24 字）算不出重合度，改挂到"问题词命中最多的那篇"，
            // 不再无脑取检索第一名——第一名常常只是沾边的旁支资料。
            // 两个字的答案（"不能"）由 support() 里的极短答案通道兜住。
            xyz.entryinfinity.core.AskPrompt.attribute(text, docs).ifEmpty {
                if (text.length in 1..24) xyz.entryinfinity.core.AskPrompt.pick(question, docs)?.let { listOf(it) } ?: emptyList()
                else emptyList()
            }
        }
        val cites = xyz.entryinfinity.core.AskPrompt.support(question, text, docs, rawCites)
        if (cites.size < rawCites.size) {
            Log.i(EdgeConst.LOG, "cite dropped ${rawCites} -> $cites for: ${question.take(24)}")
        }
        val stats = readPerf(h)?.let { it.copy(firstTokenMs = firstAt) }
        return AskResult(
            answer = text,
            citations = cites,
            grounded = cites.isNotEmpty(),
            refused = refused,
            stats = stats,
            error = if (text.isBlank()) "模型没有输出" else null,
        )
    }

    /**
     * 思考块闸门：没看到  之前先攒着，判断出"没有思考块"再放行，
     * 这样既不会把内心戏推给用户，也不会吞掉正常回答的开头。
     */
    private class ThinkingGate(private val onText: (String) -> Unit) {
        private val buf = StringBuilder()
        private var decided = false

        fun feed(piece: String) {
            buf.append(piece)
            if (!decided) decide()
            if (decided && buf.isNotEmpty()) {
                onText(buf.toString())
                buf.setLength(0)
            }
        }

        private fun decide() {
            val s = buf.toString()
            val start = s.indexOf("<think")
            if (start >= 0) {
                val end = s.indexOf("/think>", start)
                if (end > start) {
                    val after = s.substring(end + 7).trimStart('\n', ' ')
                    buf.setLength(0)
                    buf.append(after)
                    decided = true
                } else if (s.length > 4000) {
                    // 思考停不下来：整段丢掉，别让用户等
                    buf.setLength(0)
                    decided = true
                }
            } else if (s.length >= 48) {
                decided = true
            }
        }

        fun flush() {
            if (buf.isNotEmpty()) {
                onText(buf.toString())
                buf.setLength(0)
            }
        }
    }

    /**
     * 生成 + 停止串处理。字符串停止要"边攒边切"，否则 `<|im_end|>` 会漏进正文；
     * 另外吐第一个字的时间单独记，它才是用户感知的"卡不卡"。
     */
    private fun streamGenerate(
        h: Long,
        prompt: String,
        maxTokens: Int,
        temp: Float,
        topP: Float,
        topK: Int,
        rep: Float,
        minP: Float,
        stopList: List<String>,
        onFirst: () -> Unit,
        onText: (String) -> Unit,
    ): String {
        val sb = StringBuilder()
        val hold = ((stopList.maxOfOrNull { it.length } ?: 1) - 1).coerceAtLeast(0)
        var pending = ""
        var cut = false
        var seen = false
        LlamaNative.generate(h, prompt, maxTokens, temp, topP, topK, rep, minP,
            LlamaNative.TokenSink { piece ->
                if (!seen) { seen = true; onFirst() }
                if (cut) return@TokenSink
                pending += piece
                var idx = -1
                for (s in stopList) {
                    val i = pending.indexOf(s)
                    if (i >= 0 && (idx < 0 || i < idx)) idx = i
                }
                if (idx >= 0) {
                    val safe = pending.substring(0, idx)
                    if (safe.isNotEmpty()) { sb.append(safe); onText(safe) }
                    pending = ""
                    cut = true
                    LlamaNative.cancel(h)
                } else if (pending.length > hold) {
                    val emit = pending.substring(0, pending.length - hold)
                    pending = pending.substring(pending.length - hold)
                    sb.append(emit); onText(emit)
                }
            })
        if (!cut && pending.isNotEmpty()) { sb.append(pending); onText(pending) }
        return sb.toString()
    }

    /** 读原生层的分段耗时；拿不到就返回 null，不要让统计把主流程拖崩。 */
    private fun readPerf(h: Long): LlmStats? = runCatching {
        val raw = LlamaNative.lastPerf(h)
        val p = raw.split(',')
        val pre = p.getOrNull(0)?.toLongOrNull() ?: 0L
        val dec = p.getOrNull(1)?.toLongOrNull() ?: 0L
        val np = p.getOrNull(2)?.toIntOrNull() ?: 0
        val ng = p.getOrNull(3)?.toIntOrNull() ?: 0
        val tps = if (dec > 0) ng * 1000f / dec else 0f
        lastTokensPerSecond = tps
        LlmStats(pre, dec, np, ng, 0, tps)
    }.getOrNull()

    fun cancel() {
        val h = llmHandle
        if (h != 0L) LlamaNative.cancel(h)
    }

    fun releaseIdle(maxIdleMs: Long) {
        val h = llmHandle
        if (h != 0L && System.currentTimeMillis() - llmLastUse > maxIdleMs) {
            synchronized(lock) {
                if (llmHandle != 0L) {
                    LlamaNative.freeModel(llmHandle)
                    llmHandle = 0
                    llmPath = ""
                    llmCtx = 0
                    llmState = "已释放（空闲）"
                }
            }
        }
    }

    fun releaseAll() {
        synchronized(lock) {
            if (llmHandle != 0L) { LlamaNative.freeModel(llmHandle); llmHandle = 0 }
            if (embedHandle != 0L) { LlamaNative.freeModel(embedHandle); embedHandle = 0 }
            llmPath = ""; embedPath = ""; llmCtx = 0
            llmState = "已释放"
            embedState = "已释放"
        }
    }

    fun releaseLlm() {
        synchronized(lock) {
            if (llmHandle != 0L) {
                LlamaNative.freeModel(llmHandle)
                llmHandle = 0
                llmPath = ""
                llmCtx = 0
                llmState = "已释放"
            }
        }
    }

    fun releaseEmbed() {
        synchronized(lock) {
            if (embedHandle != 0L) {
                LlamaNative.freeModel(embedHandle)
                embedHandle = 0
                embedPath = ""
                embedState = "已释放"
            }
        }
    }

    private fun buildPrompt(text: String, maxInputChars: Int, template: String): String {
        val clipped = text.take(maxInputChars)
        val sys = "你是 Entry Infinity 的端侧摘要助手。用中文回答：先一句话结论，再给不超过 3 条要点。只依据给定文本，不要编造。"
        return when (template.lowercase()) {
            // Qwen3 是混合思考模型：摘要这种短任务必须关思考，否则 220 token 全用在推理上
            "qwen3" -> "<|im_start|>system\n$sys /no_think\n<|im_end|>\n" +
                "<|im_start|>user\n$clipped\n<|im_end|>\n<|im_start|>assistant\n"
            "llama3" -> "<|start_header_id|>system<|end_header_id|>\n\n$sys<|eot_id|>" +
                "<|start_header_id|>user<|end_header_id|>\n\n$clipped<|eot_id|>" +
                "<|start_header_id|>assistant<|end_header_id|>\n\n"
            "gemma3" -> "<start_of_turn>user\n$sys\n\n$clipped<end_of_turn>\n<start_of_turn>model\n"
            "phi3" -> "<|system|>\n$sys<|end|>\n<|user|>\n$clipped<|end|>\n<|assistant|>\n"
            else -> "<|im_start|>system\n$sys\n<|im_end|>\n" +
                "<|im_start|>user\n$clipped\n<|im_end|>\n<|im_start|>assistant\n"
        }
    }
}

// ---------------- 本地索引 ----------------

/**
 * 端侧检索命中（2026-12-11）。
 * 和 [KnowIndex.search] 的向量检索不同，这一路不依赖嵌入模型，只靠同步下来的正文做词面匹配。
 * 目的很直接：断网、或者这台设备根本没下 bge 模型时，仍然能在本地库里搜到东西（验收 A8）。
 */
data class LocalHit(
    val id: String,
    val title: String,
    val body: String,
    val score: Int
)

class KnowIndex(private val ctx: Context, private val store: ModelStore, private val runner: LlamaRunner) {

    private val db = EdgeDb(ctx)
    private val client = OkHttpClient.Builder().build()

    @Volatile var building = false
    @Volatile var buildProgress = 0f
    @Volatile var buildError: String? = null
    @Volatile var lastSync: Long = 0

    data class Snapshot(val docs: Int, val generatedAt: Long)

    fun docCount(): Int = db.count()
    fun embeddedCount(): Int = db.countEmbedded()

    /** 上次同步时间：内存里没有就读库里记的，进程重启后也能显示真实时间。 */
    fun syncedAt(): Long {
        if (lastSync > 0) return lastSync
        return db.metaGet("syncedAt")?.toLongOrNull() ?: 0L
    }

    /** 服务停止时把连接关掉，别留给 GC 报 was leaked。 */
    fun close() {
        runCatching { db.close() }
        cache.clear()
        queryCache.clear()
    }

    private val cache = ConcurrentHashMap<String, FloatArray>()
    private val queryCache = ConcurrentHashMap<String, FloatArray>()

    /**
     * 服务器出清单、端侧按需拉（2026-12-10）。
     *
     * 老做法是整包下 5.88MB 的 snapshot.json.gz，那个文件是手工生成的一次性静态快照，
     * 服务器上没有 timer 管它，拉完就冻结在生成那天。现在改成：
     *   1. 先拉 know/manifest.json，里面列出每个知识块的 id 和 sha256；
     *   2. 只下 sha256 跟本地 meta 里记录不一样的那几块；
     *   3. 每块按块记录 sha256，下次同步就能跳过。
     * 清单 404 时自动退回老的整包路径，保证老服务端也能用。
     */
    fun syncFromManifest(): Boolean {
        return try {
            buildError = null
            val mreq = Request.Builder().url("${EdgeConst.BASE}/know/manifest.json")
            if (BuildConfig.EI_SERVER_KEY.isNotBlank()) mreq.header("X-EI-Edge", BuildConfig.EI_SERVER_KEY)
            val manifestText = client.newCall(mreq.build()).execute().use { resp ->
                if (resp.code == 404) return syncSnapshot()
                if (!resp.isSuccessful) {
                    buildError = "清单 HTTP ${resp.code}"
                    return false
                }
                resp.body?.string() ?: ""
            }
            val man = JSONObject(manifestText)
            val blocks = man.optJSONArray("blocks") ?: JSONArray()
            if (blocks.length() == 0) {
                buildError = "清单里没有知识块"
                return false
            }

            var pulled = 0
            var failed = 0
            var incomplete = false
            // 这次清单里出现的全部 id，用来判断本地哪些条目已经从服务器消失
            val seen = HashSet<String>()
            db.beginBulk()
            try {
                for (i in 0 until blocks.length()) {
                    val b = blocks.getJSONObject(i)
                    val id = b.getString("id")
                    val sha = b.optString("sha256", "")
                    val cachedIds = db.metaGet("ids:$id")
                    if (sha.isNotEmpty() && db.metaGet("blk:$id") == sha && cachedIds != null) {
                        // 块没变：用上次存下来的 id 清单参与回收判断，不重复下载
                        if (!mergeIds(seen, cachedIds)) incomplete = true
                        buildProgress = (i + 1f) / blocks.length().toFloat()
                        continue
                    }
                    val breq = Request.Builder().url("${EdgeConst.BASE}/know/blocks/$id.json.gz")
                    if (BuildConfig.EI_SERVER_KEY.isNotBlank()) breq.header("X-EI-Edge", BuildConfig.EI_SERVER_KEY)
                    val ok = client.newCall(breq.build()).execute().use { resp ->
                        if (!resp.isSuccessful) {
                            buildError = "块 $id HTTP ${resp.code}"
                            false
                        } else {
                            val gz = resp.body?.byteStream()
                            if (gz == null) {
                                buildError = "块 $id 空响应"
                                false
                            } else {
                                val text = GZIPInputStream(gz).use { it.readBytes().toString(Charsets.UTF_8) }
                                val arr = JSONObject(text).optJSONArray("chunks") ?: JSONArray()
                                val blockIds = JSONArray()
                                for (j in 0 until arr.length()) {
                                    val o = arr.getJSONObject(j)
                                    val docId = o.getString("id")
                                    blockIds.put(docId)
                                    seen.add(docId)
                                    db.upsert(
                                        id = docId,
                                        kind = o.optString("kind", "chunk"),
                                        title = o.optString("title", ""),
                                        body = o.optString("text", ""),
                                        updated = o.optLong("updated", 0L)
                                    )
                                }
                                // 记下这块包含哪些 id：下次跳过时才能参与回收判断
                                db.metaPut("ids:$id", blockIds.toString())
                                true
                            }
                        }
                    }
                    if (ok) {
                        db.metaPut("blk:$id", sha)
                        pulled++
                    } else {
                        failed++
                    }
                    buildProgress = (i + 1f) / blocks.length().toFloat()
                }
            } finally {
                // 中途失败也把已下的块提交掉，下次接着补剩下的，不白拉
                db.endBulk()
            }

            // 删除回收：只有全部块都成功、且每个跳过块的 id 清单都在手，才敢动手，避免误删
            var reclaimed = 0
            if (failed == 0 && !incomplete && seen.isNotEmpty()) {
                val stale = db.allIds().filterNot { seen.contains(it) }
                if (stale.isNotEmpty()) {
                    db.beginBulk()
                    try {
                        db.deleteIds(stale)
                    } finally {
                        db.endBulk()
                    }
                    reclaimed = stale.size
                }
            }

            db.metaPut("manifest", manifestText)
            db.metaPut("syncedAt", System.currentTimeMillis().toString())
            lastSync = System.currentTimeMillis()
            cache.clear()
            queryCache.clear()
            Log.i(
                "EiEdge",
                "know sync: blocks=${blocks.length()} pulled=$pulled failed=$failed docs=${db.count()} reclaimed=$reclaimed"
            )
            true
        } catch (t: Throwable) {
            buildError = t.message ?: t.javaClass.simpleName
            false
        }
    }

    /** 把块 id 清单合并进集合；解析失败返回 false，表示这块没把握、不做回收。 */
    private fun mergeIds(into: MutableSet<String>, json: String): Boolean {
        return try {
            val a = JSONArray(json)
            for (k in 0 until a.length()) into.add(a.getString(k))
            true
        } catch (t: Throwable) {
            false
        }
    }

    fun syncSnapshot(): Boolean {
        return try {
            val builder = Request.Builder().url("${EdgeConst.BASE}/know/snapshot.json.gz")
            // 快照是私有知识库数据，服务端要求一个只读 key；key 不写死进源码，
            // 由构建时的 local.properties / gradle property 注入，方便轮换。
            if (BuildConfig.EI_SERVER_KEY.isNotBlank()) {
                builder.header("X-EI-Edge", BuildConfig.EI_SERVER_KEY)
            }
            val req = builder.build()
            client.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) {
                    buildError = "快照 HTTP ${resp.code}"
                    return false
                }
                val stream = resp.body?.byteStream() ?: return false
                val json = GZIPInputStream(stream).use { it.readBytes().toString(Charsets.UTF_8) }
                val obj = JSONObject(json)
                val arr = obj.optJSONArray("docs") ?: JSONArray()
                db.beginBulk()
                for (i in 0 until arr.length()) {
                    val o = arr.getJSONObject(i)
                    db.upsert(
                        id = o.getString("id"),
                        kind = o.optString("kind", "chunk"),
                        title = o.optString("title", ""),
                        body = o.optString("text", ""),
                        updated = o.optLong("updated", 0)
                    )
                }
                db.endBulk()
                lastSync = System.currentTimeMillis()
                db.metaPut("syncedAt", lastSync.toString())
                cache.clear()
                queryCache.clear()
                true
            }
        } catch (t: Throwable) {
            buildError = t.message ?: t.javaClass.simpleName
            false
        }
    }

    /** 逐步把没有向量的文档补上向量；limit 是本轮最多处理多少条。 */
    fun buildEmbeddings(limit: Int = 3000) {
        if (building) return
        val model = store.selected("embed") ?: run {
            buildError = "没有嵌入模型"; return
        }
        val f = store.file(model)
        if (!f.exists()) { buildError = "嵌入模型未下载"; return }
        building = true
        buildError = null
        thread(name = "edge-index") {
            try {
                if (!runner.ensureEmbed(f.absolutePath, EmbedPolicy.threads())) {
                    buildError = runner.embedState
                    return@thread
                }
                val total = db.pendingEmbedding(Int.MAX_VALUE).size.coerceAtLeast(1)
                var done = 0
                while (true) {
                    val pending = db.pendingEmbedding(limit)
                    if (pending.isEmpty()) break
                    for ((id, title, body) in pending) {
                        val text = (if (title.isBlank()) "" else "$title\n") + body.take(700)
                        val vec = runCatching { runner.embed(text) }.getOrNull() ?: FloatArray(0)
                        if (vec.isNotEmpty()) db.setVector(id, vec)
                        done++
                        buildProgress = (done.toFloat() / total).coerceIn(0f, 1f)
                    }
                }
                buildProgress = 1f
                cache.clear()
            } catch (t: Throwable) {
                buildError = t.message ?: t.javaClass.simpleName
            } finally {
                building = false
            }
        }
    }

    fun search(query: String, topK: Int): List<Triple<Float, String, String>> {
        val model = store.selected("embed") ?: return emptyList()
        if (!store.file(model).exists()) return emptyList()
        if (!runner.ensureEmbed(store.file(model).absolutePath, EmbedPolicy.threads())) return emptyList()
        val q = queryCache[query] ?: (runner.embed(query) ?: return emptyList()).also {
            if (queryCache.size > 128) queryCache.clear()
            queryCache[query] = it
        }
        if (cache.isEmpty()) {
            for ((id, vec) in db.allVectors()) cache[id] = vec
        }
        val scored = ArrayList<Triple<Float, String, String>>(cache.size)
        for ((id, vec) in cache) {
            if (vec.size != q.size) continue
            var dot = 0f
            for (i in vec.indices) dot += vec[i] * q[i]
            scored += Triple(dot, id, db.titleOf(id) ?: id)
        }
        scored.sortByDescending { it.first }
        return scored.take(topK)
    }

    fun bodyOf(id: String): String? = db.bodyOf(id)

    /**
     * 端侧词面检索：不加载模型、不建向量，只扫已同步的知识块正文。
     * 调用方要放在 IO 线程（全表 LIKE，几万条下大约几十到一两百毫秒）。
     */
    fun searchText(query: String, limit: Int = 20): List<LocalHit> {
        val grams = xyz.entryinfinity.core.AskTerms.grams(query)
        if (grams.isEmpty()) return emptyList()
        // 一次 OR 扫描捞候选，打分在内存里做：SQL 里 LIKE 次数不等于相关度
        val rows = db.searchAny(grams, 800)
        if (rows.isEmpty()) return emptyList()
        val needle = query.trim().lowercase()
        val need = maxOf(2, Math.ceil(grams.size * 0.35).toInt())
        val scored = ArrayList<LocalHit>(rows.size)
        for ((id, title, body) in rows) {
            val th = title.lowercase()
            val bh = (title + "\n" + body).lowercase()
            var cov = 0
            var tcov = 0
            for (g in grams) {
                if (bh.contains(g)) cov++
                if (th.contains(g)) tcov++
            }
            if (cov < need) continue
            // 正文覆盖 55 分 + 标题覆盖 35 分：标题全中的条目通常是"就是讲这个的"
            var score = 55f * cov / grams.size + 35f * tcov / grams.size
            if (needle.length >= 4 && bh.contains(needle)) score += 10f
            scored.add(LocalHit(id, title, body, score.toInt()))
        }
        return scored.sortedWith(compareByDescending<LocalHit> { it.score }.thenBy { it.title }).take(limit)
    }

    /**
     * 问答用：检索并把正文块整理成带编号的资料。
     * 同一篇文档最多取 2 块——全给同一篇会浪费上下文，只给 1 块又可能正好漏掉答案那一段。
     */
    fun docsForAsk(query: String, k: Int = 4): List<xyz.entryinfinity.core.AskPrompt.Doc> {
        val hits = searchText(query, k * 4)
        if (hits.isEmpty()) return emptyList()
        val out = ArrayList<xyz.entryinfinity.core.AskPrompt.Doc>(k)
        val perDoc = HashMap<String, Int>()
        for (h in hits) {
            val docId = h.id.substringBefore('#')
            val used = perDoc[docId] ?: 0
            if (used >= 2) continue
            val body = (bodyOf(h.id) ?: h.body).trim()
            if (body.isEmpty()) continue
            perDoc[docId] = used + 1
            out.add(xyz.entryinfinity.core.AskPrompt.Doc(out.size + 1, h.title, body))
            if (out.size >= k) break
        }
        return out
    }
}

// ---------------- SQLite ----------------

class EdgeDb(ctx: Context) : android.database.sqlite.SQLiteOpenHelper(ctx, "edge_index.db", null, 4) {

    override fun onCreate(db: android.database.sqlite.SQLiteDatabase) {
        db.execSQL("CREATE TABLE docs(id TEXT PRIMARY KEY, kind TEXT, title TEXT, body TEXT, updated INTEGER, vec BLOB, dim INTEGER)")
        db.execSQL("CREATE TABLE meta(k TEXT PRIMARY KEY, v TEXT)")
        db.execSQL("CREATE TABLE IF NOT EXISTS pending(id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT, title TEXT, body TEXT, state TEXT, tries INTEGER, err TEXT, created INTEGER, updated INTEGER)")
    }

    // v3：只加 meta 表（记录每个知识块的 sha256），不再 DROP docs。
    // 旧实现每次升级都会把本地索引整个清空，等于每次升级强制重拉一遍全量。
    // v4：加 pending 表（写回队列）。
    override fun onUpgrade(db: android.database.sqlite.SQLiteDatabase, old: Int, new: Int) {
        db.execSQL("CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT)")
        db.execSQL("CREATE TABLE IF NOT EXISTS pending(id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT, title TEXT, body TEXT, state TEXT, tries INTEGER, err TEXT, created INTEGER, updated INTEGER)")
        if (old < 2) {
            db.execSQL("DROP TABLE IF EXISTS docs")
            db.execSQL("CREATE TABLE IF NOT EXISTS docs(id TEXT PRIMARY KEY, kind TEXT, title TEXT, body TEXT, updated INTEGER, vec BLOB, dim INTEGER)")
        }
    }

    private var bulk: android.database.sqlite.SQLiteDatabase? = null

    fun beginBulk() {
        bulk = writableDatabase
        bulk?.beginTransaction()
    }

    fun endBulk() {
        bulk?.setTransactionSuccessful()
        bulk?.endTransaction()
        bulk = null
    }

    fun metaGet(key: String): String? = readableDatabase.rawQuery("SELECT v FROM meta WHERE k=?", arrayOf(key)).use {
        if (it.moveToFirst()) it.getString(0) else null
    }

    fun metaPut(key: String, value: String) {
        writableDatabase.execSQL(
            "INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v",
            arrayOf(key, value)
        )
    }

    fun upsert(id: String, kind: String, title: String, body: String, updated: Long) {
        val db = writableDatabase
        db.execSQL(
            "INSERT INTO docs(id,kind,title,body,updated,vec,dim) VALUES(?,?,?,?,?,NULL,0) " +
                "ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,title=excluded.title,body=excluded.body,updated=excluded.updated",
            arrayOf(id, kind, title, body, updated)
        )
    }

    fun count(): Int = readableDatabase.rawQuery("SELECT count(*) FROM docs", null).use {
        if (it.moveToFirst()) it.getInt(0) else 0
    }

    /** 本地全部 doc id，用于回收服务器端已经删掉的条目。 */
    fun allIds(): List<String> {
        val out = ArrayList<String>()
        readableDatabase.rawQuery("SELECT id FROM docs", null).use { c ->
            while (c.moveToNext()) out.add(c.getString(0))
        }
        return out
    }

    /** 按 id 批量删除，分片避免 SQLITE_MAX_VARIABLE_NUMBER。 */
    fun deleteIds(ids: List<String>) {
        if (ids.isEmpty()) return
        val db = writableDatabase
        for (part in ids.chunked(200)) {
            val ph = part.joinToString(",") { "?" }
            db.execSQL("DELETE FROM docs WHERE id IN ($ph)", part.toTypedArray<Any?>())
        }
    }

    // ---------- 写回队列 ----------

    data class Pending(val id: Long, val docId: String, val title: String, val body: String, val tries: Int, val err: String)

    fun pendingAdd(docId: String, title: String, body: String) {
        val now = System.currentTimeMillis()
        writableDatabase.execSQL(
            "INSERT INTO pending(doc_id,title,body,state,tries,err,created,updated) VALUES(?,?,?,'new',0,'',?,?)",
            arrayOf(docId, title, body, now, now)
        )
    }

    fun pendingBatch(limit: Int): List<Pending> {
        val out = ArrayList<Pending>()
        readableDatabase.rawQuery(
            "SELECT id,doc_id,title,body,tries,err FROM pending WHERE state IN ('new','failed') ORDER BY id LIMIT ?",
            arrayOf(limit.toString())
        ).use { c ->
            while (c.moveToNext()) {
                out.add(
                    Pending(
                        c.getLong(0), c.getString(1) ?: "", c.getString(2) ?: "",
                        c.getString(3) ?: "", c.getInt(4), c.getString(5) ?: ""
                    )
                )
            }
        }
        return out
    }

    fun pendingMark(id: Long, state: String, err: String) {
        writableDatabase.execSQL(
            "UPDATE pending SET state=?, err=?, tries=tries+1, updated=? WHERE id=?",
            arrayOf(state, err.take(300), System.currentTimeMillis(), id)
        )
    }

    fun pendingCount(): Int = readableDatabase.rawQuery(
        "SELECT count(*) FROM pending WHERE state IN ('new','failed')", null
    ).use { if (it.moveToFirst()) it.getInt(0) else 0 }

    fun countEmbedded(): Int = readableDatabase.rawQuery("SELECT count(*) FROM docs WHERE vec IS NOT NULL", null).use {
        if (it.moveToFirst()) it.getInt(0) else 0
    }

    fun pendingEmbedding(limit: Int): List<Triple<String, String, String>> {
        val out = ArrayList<Triple<String, String, String>>()
        readableDatabase.rawQuery(
            "SELECT id,title,body FROM docs WHERE vec IS NULL ORDER BY updated DESC LIMIT $limit", null
        ).use { c ->
            while (c.moveToNext()) out += Triple(c.getString(0), c.getString(1) ?: "", c.getString(2) ?: "")
        }
        return out
    }

    fun setVector(id: String, vec: FloatArray) {
        val buf = java.nio.ByteBuffer.allocate(vec.size * 4).apply {
            for (v in vec) putFloat(v)
        }.array()
        writableDatabase.execSQL(
            "UPDATE docs SET vec=?, dim=? WHERE id=?",
            arrayOf(buf, vec.size, id)
        )
    }

    fun allVectors(): List<Pair<String, FloatArray>> {
        val out = ArrayList<Pair<String, FloatArray>>()
        readableDatabase.rawQuery("SELECT id,vec,dim FROM docs WHERE vec IS NOT NULL", null).use { c ->
            while (c.moveToNext()) {
                val blob = c.getBlob(1) ?: continue
                val dim = c.getInt(2)
                if (dim <= 0 || blob.size < dim * 4) continue
                val bb = java.nio.ByteBuffer.wrap(blob)
                val arr = FloatArray(dim) { bb.getFloat() }
                out += c.getString(0) to arr
            }
        }
        return out
    }

    fun bodyOf(id: String): String? = readableDatabase.rawQuery(
        "SELECT body FROM docs WHERE id=?", arrayOf(id)
    ).use { if (it.moveToFirst()) it.getString(0) else null }

    fun titleOf(id: String): String? = readableDatabase.rawQuery(
        "SELECT title FROM docs WHERE id=?", arrayOf(id)
    ).use { if (it.moveToFirst()) it.getString(0) else null }

    /**
     * 词面预筛（2026-12-11）：每个词都要求在标题或正文里出现，最多取 [limit] 行。
     * 排序交给调用方——SQL 里 LIKE 次数不等于相关度，先拿候选再算分更准。
     */
    fun searchText(terms: List<String>, limit: Int): List<Triple<String, String, String>> {
        if (terms.isEmpty() || limit <= 0) return emptyList()
        val sql = StringBuilder("SELECT id,title,body FROM docs WHERE ")
        val args = ArrayList<String>()
        terms.forEachIndexed { i, raw ->
            if (i > 0) sql.append(" AND ")
            sql.append("(title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\')")
            val like = "%" + raw.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
            args.add(like)
            args.add(like)
        }
        sql.append(" ORDER BY updated DESC LIMIT ?")
        args.add(limit.toString())
        val out = ArrayList<Triple<String, String, String>>()
        readableDatabase.rawQuery(sql.toString(), args.toTypedArray()).use { c ->
            while (c.moveToNext()) {
                out += Triple(c.getString(0) ?: continue, c.getString(1) ?: "", c.getString(2) ?: "")
            }
        }
        return out
    }

    /**
     * 任一词命中即可（OR），一次全表扫描拿候选。
     * 问答走的这条：疑问句拆出来的词只要有一个在，就先当候选，排序在 Kotlin 侧按命中词数算。
     */
    fun searchAny(terms: List<String>, limit: Int): List<Triple<String, String, String>> {
        if (terms.isEmpty() || limit <= 0) return emptyList()
        val sql = StringBuilder("SELECT id,title,body FROM docs WHERE ")
        val args = ArrayList<String>()
        terms.forEachIndexed { i, raw ->
            if (i > 0) sql.append(" OR ")
            sql.append("(title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\')")
            val like = "%" + raw.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
            args.add(like)
            args.add(like)
        }
        sql.append(" ORDER BY updated DESC LIMIT ?")
        args.add(limit.toString())
        val out = ArrayList<Triple<String, String, String>>()
        readableDatabase.rawQuery(sql.toString(), args.toTypedArray()).use { c ->
            while (c.moveToNext()) {
                out += Triple(c.getString(0) ?: continue, c.getString(1) ?: "", c.getString(2) ?: "")
            }
        }
        return out
    }
}

// ---------------- 运行时总线 ----------------

object EdgeRuntime {
    @Volatile private var appCtx: Context? = null
    val store: ModelStore? get() = appCtx?.let { ModelStoreHolder.of(it) }
    val runner = LlamaRunner()
    val index: KnowIndex? get() = appCtx?.let { IndexHolder.of(it) }

    @Volatile var profile: DeviceProfile? = null
        private set

    fun attach(ctx: Context) {
        appCtx = ctx.applicationContext
        profile = DeviceProfile.detect(ctx.applicationContext)
        ModelStoreHolder.of(ctx)
        IndexHolder.of(ctx)
    }
    private object ModelStoreHolder {
        @Volatile private var v: ModelStore? = null
        fun of(c: Context): ModelStore = v ?: synchronized(this) { v ?: ModelStore(c.applicationContext).also { v = it } }
    }
    private object IndexHolder {
        @Volatile private var v: KnowIndex? = null
        fun of(c: Context): KnowIndex = v ?: synchronized(this) {
            v ?: KnowIndex(c.applicationContext, EdgeRuntime.store ?: ModelStore(c.applicationContext), EdgeRuntime.runner).also { v = it }
        }
        fun close() {
            synchronized(this) { v?.close(); v = null }
        }
    }

    /** 服务销毁时收尾：释放模型、关数据库连接。 */
    fun detach() {
        runner.releaseAll()
        IndexHolder.close()
        WriteBack.close()
        OutboxRunner.closeShared()
        appCtx = null
    }
}
