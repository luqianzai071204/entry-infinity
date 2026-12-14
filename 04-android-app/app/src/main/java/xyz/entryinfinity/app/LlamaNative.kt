package xyz.entryinfinity.app

/**
 * llama.cpp 原生层入口。
 * 一个 handle 对应一个已加载的 GGUF 模型（生成模型或嵌入模型）。
 */
object LlamaNative {

    private var loaded = false
    private var loadError: String? = null

    fun interface TokenSink {
        fun onToken(piece: String)
    }

    @Synchronized
    fun ensureLoaded(): Boolean {
        if (loaded) return true
        loadError = null
        loaded = try {
            System.loadLibrary("ei_llama")
            true
        } catch (t: Throwable) {
            loadError = t.message ?: t.javaClass.simpleName
            false
        }
        return loaded
    }

    fun failure(): String? = loadError

    /**
     * @param nThreads      生成阶段的线程数（decode，内存带宽敏感，并不是越多越好）
     * @param nThreadsBatch 预填阶段的线程数（prefill，算力敏感；全性能核机型可以开满）
     */
    @JvmStatic
    external fun loadModel(path: String, nCtx: Int, nThreads: Int, nThreadsBatch: Int, embed: Boolean): Long

    @JvmStatic
    external fun freeModel(handle: Long)

    @JvmStatic
    external fun modelInfo(handle: Long): String

    @JvmStatic
    external fun embed(handle: Long, text: String): FloatArray?

    @JvmStatic
    external fun generate(
        handle: Long,
        prompt: String,
        maxTokens: Int,
        temp: Float,
        topP: Float,
        topK: Int,
        repeatPenalty: Float,
        minP: Float,
        sink: TokenSink?
    ): String?

    /** 上一次生成的分段耗时："prefillMs,decodeMs,promptTokens,genTokens"。 */
    @JvmStatic
    external fun lastPerf(handle: Long): String

    @JvmStatic
    external fun cancel(handle: Long)
}
