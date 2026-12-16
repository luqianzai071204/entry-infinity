package xyz.entryinfinity.app

import android.app.ActivityManager
import android.content.Context
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

/**
 * 设备档位 + 模型调用策略。
 *
 * 目的：把"用哪个模型、给多大上下文、开几个线程、摘要读多少字"从散落的硬编码
 * 收拢到一处，换机型（8 Elite / 天玑 / 麒麟）只改判断，不改调用点。
 */
data class DeviceProfile(
    val manufacturer: String,
    val model: String,
    val soc: String,
    val cores: Int,
    val ramGb: Float,
    val tier: String,
    val rom: String,
    val llmCtx: Int,
    val threads: Int,
    val maxInputChars: Int,
    val allowLlm: Boolean,
    val notes: List<String>,
) {
    val label: String
        get() = when (tier) {
            "high" -> "高配（可跑 1.5B，4K 上下文）"
            "mid" -> "中配（1.5B，2–3K 上下文）"
            else -> "低配（仅向量检索）"
        }

    fun toJson(): JSONObject = JSONObject().apply {
        put("manufacturer", manufacturer)
        put("model", model)
        put("soc", soc)
        put("cores", cores)
        put("ramGb", ramGb.toDouble())
        put("tier", tier)
        put("rom", rom)
        put("llmCtx", llmCtx)
        put("threads", threads)
        put("maxInputChars", maxInputChars)
        put("allowLlm", allowLlm)
        put("label", label)
        put("notes", JSONArray(notes))
    }

    companion object {
        fun detect(ctx: Context): DeviceProfile {
            val am = ctx.getSystemService(ActivityManager::class.java)
            val mi = ActivityManager.MemoryInfo()
            runCatching { am?.getMemoryInfo(mi) }
            val ramGb = (mi.totalMem / 1073741824.0).toFloat()
            val cores = Runtime.getRuntime().availableProcessors().coerceAtLeast(2)
            val soc = if (Build.VERSION.SDK_INT >= 31) Build.SOC_MODEL else Build.HARDWARE
            val brand = Build.MANUFACTURER.orEmpty()
            val rom = when {
                brand.contains("oppo", true) || brand.contains("oneplus", true) || brand.contains("realme", true) -> "ColorOS"
                brand.contains("xiaomi", true) || brand.contains("redmi", true) -> "HyperOS/MIUI"
                brand.contains("huawei", true) || brand.contains("honor", true) -> "HarmonyOS/EMUI"
                brand.contains("vivo", true) || brand.contains("iqoo", true) -> "OriginOS"
                brand.contains("samsung", true) -> "OneUI"
                else -> Build.DISPLAY.take(24)
            }
            val tier = when {
                ramGb >= 11.5f && cores >= 8 -> "high"
                ramGb >= 7.0f -> "mid"
                else -> "low"
            }
            // llama.cpp 的线程要和物理性能核对齐：cores-2 在 1+3+4 的 SoC 上会把小核算进去，
            // 小核主频低、还会拖慢同步，实测比只用大核更慢。这里按最高频那一档的核数取。
            val bigCores = BigCores.count().coerceAtLeast(2)
            // 带能效核的 SoC 上，性能核全开会让一个 worker 落到低频簇上：8 Gen 3（1+3+2+2）
            // 实测 6 线程 31.5 tok/s 且抖动 29.4–33.7，5 线程 34.1（34.01–34.12），4 线程 30.1。
            // 所以 bigCores ≥ 6 且存在小核时少给一个，留一个核给 UI/音频/JIT。
            // 全大核 SoC（8 Elite：2+6）cores == bigCores，不走这条，维持 6 线程 41–44 tok/s。
            val threads = (if (cores > bigCores && bigCores >= 6) bigCores - 1 else bigCores)
                .coerceIn(2, 6)
            val ctxSize = when (tier) { "high" -> 4096; "mid" -> 3072; else -> 2048 }
            val chars = when (tier) { "high" -> 6000; "mid" -> 4000; else -> 2400 }
            val allow = ramGb >= 7.0f
            val notes = ArrayList<String>()
            if (rom == "ColorOS") notes += "ColorOS：需允许自启动并在电池设置里设为「不优化」，否则息屏后服务会被回收"
            if (rom == "HyperOS/MIUI") notes += "HyperOS：需开启「自启动」并关闭省电限制，端侧服务才能常驻"
            if (rom == "HarmonyOS/EMUI") notes += "HarmonyOS 5 及以上不再兼容 APK，本机只能用网页版"
            if (!allow) notes += "内存不足 7GB：只启用向量检索，不加载生成模型"
            return DeviceProfile(brand, Build.MODEL, soc, cores, ramGb, tier, rom, ctxSize, threads, chars, allow, notes)
        }
    }
}

object ModelPolicy {

    enum class Task(val wire: String) {
        SUMMARY("summary"),
        EXTRACT("extract"),
        CLASSIFY("classify"),
        EMBED("embed"),
    }

    /** 任务 → 角色。角色只有 llm / embed 两种，和 manifest 的 role 字段一一对应。 */
    private val routing = mapOf(
        Task.SUMMARY to "llm",
        Task.EXTRACT to "llm",
        Task.CLASSIFY to "llm",
        Task.EMBED to "embed",
    )

    fun roleFor(task: Task): String = routing[task] ?: "llm"

    private val summaryCache = ConcurrentHashMap<String, String>()

    fun key(text: String, maxTokens: Int, tier: String): String {
        val md = MessageDigest.getInstance("SHA-256")
        md.update("$tier|$maxTokens|".toByteArray())
        md.update(text.toByteArray())
        return md.digest().joinToString("") { "%02x".format(it) }
    }

    fun cachedSummary(key: String): String? = summaryCache[key]

    fun putSummary(key: String, value: String) {
        if (summaryCache.size > 64) summaryCache.clear()
        summaryCache[key] = value
    }

    fun clearCache() = summaryCache.clear()
}

/** 嵌入线程数：跟设备档位走，但最多 4（bge-small 再高收益很低）。 */
object EmbedPolicy {
    fun threads(): Int = (EdgeRuntime.profile?.threads ?: 4).coerceIn(2, 4)
}

/**
 * 性能核数量：按 **cpufreq 簇**（policyN/related_cpus）取高频簇的核数。
 *
 * 阈值 0.75，不是 0.85：Snapdragon 8 Elite（SM8750）是 2×4.32GHz + 6×3.53GHz，
 * 第二簇比值 3532/4320 = 0.818，用 85% 会把六个性能核全判成"小核"，只剩 2 核，
 * 线程数被压到 2 —— 实测比 8 Gen 3 慢一截。0.75 能把 2+6 全算进来，
 * 8 Gen 3 的 A520（2.27/3.30 = 0.688）仍在阈值外，行为不变。
 *
 * 先读 policy 簇（一个簇一条记录，最可靠），读不到再退回逐核 cpuinfo_max_freq。
 */
object BigCores {
    private const val RATIO = 0.75f

    fun count(): Int {
        val clusters = policyClusters()
        if (clusters.isNotEmpty()) {
            val top = clusters.maxOf { it.second }
            val n = clusters.filter { it.second >= (top * RATIO).toLong() }.sumOf { it.first }
            return n.coerceAtLeast(2)
        }
        // 退化路径：没有 cpufreq policy 目录（部分内核/模拟器），按逐核频率算
        val freqs = ArrayList<Long>()
        for (i in 0 until 16) {
            val f = File("/sys/devices/system/cpu/cpu$i/cpufreq/cpuinfo_max_freq")
            if (!f.exists()) continue
            val v = runCatching { f.readText().trim().toLong() }.getOrNull() ?: continue
            if (v > 0) freqs.add(v)
        }
        if (freqs.isEmpty()) {
            return (Runtime.getRuntime().availableProcessors() / 2).coerceAtLeast(2)
        }
        val base = freqs.max() * RATIO
        return freqs.count { it >= base.toLong() }.coerceAtLeast(2)
    }

    /** 每项是 (该簇核数, 该簇最高频)。 */
    private fun policyClusters(): List<Pair<Int, Long>> {
        val dir = File("/sys/devices/system/cpu/cpufreq")
        val list = dir.listFiles { f -> f.name.startsWith("policy") } ?: return emptyList()
        val out = ArrayList<Pair<Int, Long>>()
        for (p in list) {
            val max = runCatching { File(p, "cpuinfo_max_freq").readText().trim().toLong() }
                .getOrNull() ?: continue
            val rel = runCatching { File(p, "related_cpus").readText().trim() }.getOrNull().orEmpty()
            val n = rel.split(' ', ',', '\n').count { it.isNotBlank() }
            if (max > 0 && n > 0) out.add(n to max)
        }
        return out
    }

    /**
     * 是否"全性能核"机器：所有簇都在 0.75 阈值以上（8 Elite 的 2×4.32 + 6×3.53 就是）。
     *
     * 这种机器上多开线程只会因为同步和带宽掉速，不会因为跑到小核而掉速，
     * 所以 prefill 可以开满核；带小核的 SoC 不行。读不到簇信息时保守返回 false。
     */
    fun allPerf(): Boolean {
        val clusters = policyClusters()
        if (clusters.isEmpty()) return false
        val top = clusters.maxOf { it.second }
        val per = clusters.filter { it.second >= (top * RATIO).toLong() }.sumOf { it.first }
        val total = clusters.sumOf { it.first }
        return total >= 6 && per >= total
    }
}

/**
 * 设备档位的"人工覆盖"。
 *
 * 档位是按内存和核数猜的：4.8GB 的模拟器、6GB 的老机器都会被判成"仅向量检索"，
 * 但这不代表用户不能自己试试 0.6B。开关存在本机，默认关；
 * 打开后上下文压到 2048，避免小内存机器一上来就 OOM。
 */
object EdgeOverrides {
    private const val PREF = "ei-edge-override"
    private const val FORCE_LLM = "force-llm"

    fun forceLlm(ctx: Context): Boolean =
        ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).getBoolean(FORCE_LLM, false)

    fun setForceLlm(ctx: Context, on: Boolean) {
        ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).edit().putBoolean(FORCE_LLM, on).apply()
    }

    fun llmAllowed(ctx: Context, p: DeviceProfile): Boolean = p.allowLlm || forceLlm(ctx)

    /** 实际装载的上下文：覆盖模式下压到 2048，给 KV cache 留余量。 */
    fun ctxFor(ctx: Context, p: DeviceProfile): Int =
        if (p.allowLlm) p.llmCtx else 2048

    fun threadsFor(p: DeviceProfile): Int =
        if (p.cores > 0) p.threads.coerceIn(2, 6) else 2

    private const val GEN_SMALL = "gen-small"

    /**
     * 小模型（0.6B 级）默认不生成，只做检索摘录。
     *
     * 依据是实测：同一套 10 题，q3 0.6B 生成模式只对 3 题，而且会给出
     * "可以""二年级"这种与资料相反的答案；同语料下摘录模式不产生幻觉。
     * 想强制让它生成，面板里有开关（genSmall=true）。
     */
    fun genSmall(ctx: Context): Boolean =
        ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).getBoolean(GEN_SMALL, false)

    fun setGenSmall(ctx: Context, on: Boolean) {
        ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE).edit().putBoolean(GEN_SMALL, on).apply()
    }

    /** 这个模型要不要真生成。 */
    fun shouldGenerate(ctx: Context, modelId: String, label: String): Boolean {
        val small = modelId.contains("0.6b", true) || modelId.contains("0.5b", true) ||
            label.contains("q3", true)
        return !small || genSmall(ctx)
    }
}
